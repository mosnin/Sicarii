import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { createField } from "@/lib/sales/records/fields";
import { setFields } from "@/lib/sales/records/values";
import { records } from "@/lib/sales/records/query";
import { preview, importFields } from "@/lib/sales/records/import";

const enabled =
  process.env.SCALAR_MEASURE_RECORDS === "1" &&
  process.env.SCALAR_LOCAL_FIXTURE === "1" &&
  process.env.POSTGRES_PRISMA_URL === "postgresql://scalar@127.0.0.1:55497/scalar_test";
const now = () => performance.now();
const summarize = (times: number[]) => {
  const sorted = [...times].sort((a, b) => a - b);
  const at = (p: number) => Math.round(10 * sorted[Math.ceil(sorted.length * p) - 1]) / 10;
  return { n: times.length, median: at(0.5), p95: at(0.95), max: at(1) };
};
it.skipIf(!enabled)(
  "measures customer-scale CRM pages and competing decisions on a private PostgreSQL fixture",
  async () => {
    const userId = randomUUID(),
      other = randomUUID();
    const c = { userId, actor: "human:" + userId };
    const prefix = userId.slice(0, 24);
    const id = (i: number) => prefix + String(i).padStart(12, "0");
    const cardinality = 100000;
    await prisma.user.createMany({
      data: [userId, other].map((id) => ({ id, clerkId: id, email: id + "@example.invalid" })),
    });
    try {
      await prisma.admetosWorkspace.create({
        data: { issuer: "https://accounts.example.test", orgId: "org_" + userId, workspaceId: userId },
      });
      await prisma.teamMember.create({ data: { workspaceId: userId, userId, role: "admin" } });
      const fieldId = (
        await createField(c, {
          schemaVersion: 1,
          requestKey: randomUUID(),
          recordKind: "contact",
          valueType: "NUMBER",
          key: "volume",
          label: "Volume",
          description: null,
          options: [],
        })
      ).id!;
      await prisma.$executeRaw`
    INSERT INTO contacts (id,"userId",name,email,company,tags,"updatedAt")
    SELECT ${prefix}||lpad(i::text,12,'0'),CASE WHEN i>${cardinality} THEN ${other} ELSE ${userId} END,
      'Buyer '||(i%800), 'b'||i||'@example.invalid','Firm '||(i%5000), ARRAY['tier'||i%8], now()
    FROM generate_series(1,${cardinality + 2000}::int) i`;
      await prisma.$executeRaw`
    INSERT INTO scalar_crm_values ("fieldId","recordId","recordKind","userId","contactId",revision,"definitionRevision",number,value,"updatedAt")
    SELECT ${fieldId},id,'contact',"userId",id,1,1,n,n::text,now()
    FROM (SELECT id,"userId",right(id,12)::int%2000 AS n FROM contacts WHERE "userId"=${userId}) AS x`;
      await prisma.$executeRaw`
    INSERT INTO scalar_crm_changes ("fieldId","recordId",revision,"definitionRevision",value,"actorId",source,batch)
    SELECT "fieldId","recordId",revision,"definitionRevision",value,'human/fixture','manual','initial' FROM scalar_crm_values WHERE "userId"=${userId}`;
      await prisma.$executeRaw`ANALYZE contacts`;
      await prisma.$executeRaw`ANALYZE scalar_crm_values`;
      const column = { kind: "custom", fieldId, definitionRevision: 1 };
      const base = { schemaVersion: 2, kind: "contact" };
      const sample: Record<string, object> = {
        stable: base,
        label: { ...base, search: "Buyer 7", tags: ["tier4"] },
        filtered: {
          ...base,
          filters: [{ field: column, op: "gte", value: "1990" }],
          sort: { field: column, direction: "desc" },
        },
        dense: { ...base, sort: { field: column, direction: "desc" } },
      };
      const results: Record<string, ReturnType<typeof summarize>> = {};
      const firstPage: number[] = [],
        laterPage: number[] = [];
      for (const [key, query] of Object.entries(sample)) {
        const times: number[] = [];
        for (let repeat = 0; repeat < 3; repeat++) {
          let cursor: string | undefined;
          const seen = new Set<string>();
          for (let step = 0; step < 8; step++) {
            const start = now();
            const page = await records(c, { query, columns: ["name", "company", column], cursor, take: 50 });
            const elapsed = now() - start;
            times.push(elapsed);
            if (key === "dense") (step === 0 ? firstPage : laterPage).push(elapsed);
            expect(page.rows).toHaveLength(50);
            for (const [n, row] of page.rows.entries()) {
              const i = Number(row.id.slice(24));
              expect(i).toBeLessThanOrEqual(cardinality);
              expect(seen.has(row.id)).toBe(false);
              seen.add(row.id);
              if (key === "stable") expect(i).toBe(50 * step + n + 1);
              if (key === "filtered" || key === "dense") {
                expect(i).toBe(n * 2000 + 1999 - step);
                expect(row.cells[2]).toEqual([String(1999 - step), 1, 1]);
              }
              if (key === "label") expect(i % 8 === 4 && String(i % 800).startsWith("7")).toBe(true);
            }
            if (step < 7)
              expect(page.next, key + " should have more than " + (step + 1) + " pages").toBeDefined();
            cursor = page.next;
          }
        }
        results[key] = summarize(times);
      }
      const proposal = {
        kind: "contact",
        csv:
          "id,volume\n" +
          Array.from({ length: 200 }, (_, i) => id(i + 1) + "," + String(10000 + i)).join("\n"),
        mapping: {
          schemaVersion: 1,
          recordIdColumn: "id",
          columns: [{ ...{ fieldId, definitionRevision: 1 }, sourceColumn: "volume", blank: "SKIP" }],
        },
      };
      const first = now();
      const plan = await preview(c, proposal);
      const ready = now();
      expect(plan.counts.set).toBe(200);
      expect(
        (await importFields(c, { ...proposal, requestKey: randomUUID(), previewDigest: plan.previewDigest }))
          .updated,
      ).toBe(200);
      const wrote = now();
      const jobs = Array.from({ length: 32 }, (_, i) =>
        setFields(c, {
          schemaVersion: 1,
          requestKey: randomUUID(),
          changes: [
            {
              field: { fieldId, definitionRevision: 1 },
              record: { kind: "contact", id: id(1) },
              expectedValueRevision: 2,
              operation: { kind: "SET", value: { type: "NUMBER", value: String(i) } },
            },
          ],
        }),
      );
      const replies = await Promise.allSettled(jobs);
      const finished = now();
      const denied = replies.filter((r) => r.status === "rejected" && r.reason.status === 409).length;
      expect(denied).toBe(31);
      expect(replies.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(await prisma.salesCrmValueChange.count({ where: { fieldId, recordId: id(1) } })).toBe(3);
      console.log(
        "SCALAR RECORDS",
        JSON.stringify({
          cardinality,
          results,
          firstPage: firstPage.map((n) => Math.round(n)),
          later: summarize(laterPage),
          preview: Math.round(ready - first),
          apply: Math.round(wrote - ready),
          race: Math.round(finished - wrote),
          denied,
        }),
      );
    } finally {
      await prisma.user.deleteMany({ where: { id: { in: [userId, other] } } });
    }
  },
  180000,
);
