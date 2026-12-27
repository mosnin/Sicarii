import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { createField, editField, fields, fieldHistory } from "@/lib/sales/records/fields";
import { setFields, cellHistory, projectCells } from "@/lib/sales/records/values";
import { listViews, storeView, deleteView } from "@/lib/sales/records/views";
import { records } from "@/lib/sales/records/query";
import { importFields, preview } from "@/lib/sales/records/import";
import type { Caller } from "@/lib/sales/records/access";
import type { Kind, ValueType, Change, Definition, Content } from "@/lib/sales/records/contract";

const issuer = "https://accounts.example.test";
const uid = () => randomUUID();
const query: Definition = { schemaVersion: 2, kind: "contact" };
const key = () => ({ schemaVersion: 1, requestKey: uid() });
const choiceId = uid(),
  laterId = uid();
const options = [
  { id: choiceId, rank: 0, label: "Primary", archived: false },
  { id: laterId, rank: 1, label: "Later", archived: false },
];
const definition = (type: ValueType = "NUMBER", kind: Kind = "contact", name = "annual_value") => ({
  ...key(),
  valueType: type,
  recordKind: kind,
  key: name,
  label: "Annual value",
  description: null,
  options: type === "SINGLE_SELECT" ? options : [],
});
const ref = (fieldId: string, definitionRevision = 1) => ({ fieldId, definitionRevision });
const custom = (fieldId: string, rev = 1) => ({ kind: "custom" as const, ...ref(fieldId, rev) });
const change = (
  fieldId: string,
  id: string,
  value: string | boolean | null,
  rev = 0,
  type: ValueType = "NUMBER",
  kind: Kind = "contact",
  definitionRevision = 1,
): Change => ({
  field: ref(fieldId, definitionRevision),
  record: { kind, id },
  expectedValueRevision: rev,
  operation: value === null ? { kind: "CLEAR" } : { kind: "SET", value: { type, value } },
});
const write = (c: Caller, ...changes: Change[]) => setFields(c, { ...key(), changes });
const fieldInput = (v: string, id: string) => ({ fieldId: v, record: { kind: "contact", id } });

const local =
  process.env.SCALAR_LOCAL_FIXTURE === "1" &&
  /^postgresql:\/\/scalar@127\.0\.0\.1:554\d\d\/scalar_test$/.test(process.env.POSTGRES_PRISMA_URL ?? "");
describe.skipIf(!local)("Scoped records under PostgreSQL", () => {
  let userId: string,
    memberId: string,
    admin: Caller,
    other: Caller,
    member: Caller,
    agent: Caller,
    first: string,
    second: string,
    third: string,
    entity: string,
    outside: string,
    fieldId: string;
  beforeEach(async () => {
    userId = uid();
    memberId = uid();
    other = { userId: uid(), actor: "" };
    other.actor = "human:" + other.userId;
    admin = { userId, actor: "human:" + userId };
    member = { userId, actor: "human:" + memberId };
    agent = { userId, actor: "mcp:admetos:agt_" + uid().replaceAll("-", "") };
    await prisma.user.createMany({
      data: [userId, memberId, other.userId].map((id) => ({
        id,
        clerkId: "lab-" + id,
        email: id + "@example.test",
      })),
    });
    await prisma.admetosWorkspace.createMany({
      data: [userId, other.userId].map((id) => ({
        workspaceId: id,
        issuer,
        orgId: "org_" + uid().replaceAll("-", ""),
      })),
    });
    await prisma.teamMember.createMany({
      data: [
        { workspaceId: userId, userId, role: "admin" },
        { workspaceId: userId, userId: memberId, role: "member" },
        { workspaceId: other.userId, userId: other.userId, role: "admin" },
      ],
    });
    [first, second, third] = [uid(), uid(), uid()].sort();
    entity = uid();
    outside = uid();
    await prisma.contact.createMany({
      data: [
        {
          id: first,
          userId,
          name: "Alex Miller",
          company: "Northwind",
          email: "alex@example.test",
          tags: ["local", "warm"],
        },
        {
          id: second,
          userId,
          name: "Alex Miller",
          company: "South",
          email: "alex@other.test",
          tags: ["local"],
        },
        { id: third, userId, name: "Lee 25%", company: null, tags: ["warm"] },
        {
          id: outside,
          userId: other.userId,
          name: "Alex Miller",
          company: "Northwind",
          email: "alex@example.test",
          tags: ["local"],
        },
      ],
    });
    await prisma.entity.create({
      data: { id: entity, userId, name: "Northwind", domain: "example.test", fitScore: 82 },
    });
    fieldId = (await createField(admin, definition())).id!;
  });
  afterEach(async () => {
    await prisma.user.deleteMany({ where: { id: { in: [userId, memberId, other.userId] } } });
  });
  it("admits one concurrent creation, one value revision, one key and a new snapshot after renaming", async () => {
    const q = definition("BOOLEAN", "contact", "interested");
    const a = await Promise.all(Array.from({ length: 7 }, () => createField(admin, q)));
    expect(new Set(a.map((x) => x.id)).size).toBe(1);
    expect(a.filter((x) => !x.replay)).toHaveLength(1);
    await expect(createField(admin, { ...q, requestKey: uid() })).rejects.toMatchObject({ status: 409 });
    await expect(createField(admin, { ...q, label: "More" })).rejects.toMatchObject({ status: 409 });
    const bulk = { ...key(), changes: [change(fieldId, first, "9007199254740993.0100")] };
    const receipts = await Promise.all(Array.from({ length: 9 }, () => setFields(member, bulk)));
    expect(receipts.filter((v) => !v.replay)).toHaveLength(1);
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) => write(agent, change(fieldId, first, String(i), 1))),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected" && r.reason.status === 409)).toHaveLength(9);
    const update = { ...key(), ...ref(fieldId), label: "Current value", description: null, options: [] };
    expect(await editField(admin, update, "revise")).toMatchObject({ revision: 2 });
    await expect(write(admin, change(fieldId, first, "4", 2))).rejects.toMatchObject({ status: 409 });
    await write(admin, change(fieldId, first, null, 2, "NUMBER", "contact", 2));
    const log = await cellHistory(admin, { ...fieldInput(fieldId, first), take: 2 });
    expect(log.items).toMatchObject([
      { label: "Current value", revision: 3, value: null, source: "manual", actor: "You" },
      { label: "Annual value", revision: 2, source: "agent" },
    ]);
    const last = await cellHistory(admin, { ...fieldInput(fieldId, first), before: log.next });
    expect(last.items).toMatchObject([
      { value: "9007199254740993.01", revision: 1, label: "Annual value", definitionRevision: 1 },
    ]);
    await expect(write(admin, change(fieldId, first, "4", 0, "NUMBER", "contact", 2))).rejects.toMatchObject({
      status: 409,
    });
    expect((await fieldHistory(admin, { fieldId })).items.map((r) => r.label)).toEqual([
      "Current value",
      "Annual value",
    ]);
  });
  it("checks tenant, kind, authorization and revoked access again on replay", async () => {
    expect((await fields(other, { kind: "contact" })).items).toHaveLength(0);
    await expect(createField(member, definition("DATE"))).rejects.toMatchObject({ status: 403 });
    await expect(createField(agent, definition("DATE"))).rejects.toMatchObject({ status: 403 });
    await expect(write(other, change(fieldId, outside, "30"))).rejects.toMatchObject({ status: 404 });
    await expect(write(admin, change(fieldId, outside, "30"))).rejects.toMatchObject({ status: 404 });
    await expect(write(admin, change(fieldId, entity, "30", 0, "NUMBER", "company"))).rejects.toMatchObject({
      status: 404,
    });
    await expect(cellHistory(other, fieldInput(fieldId, first))).rejects.toMatchObject({ status: 404 });
    const q = { ...key(), changes: [change(fieldId, first, "25")] };
    await setFields(member, q);
    await prisma.teamMember.delete({
      where: { workspaceId_userId: { workspaceId: userId, userId: memberId } },
    });
    await expect(setFields(member, q)).rejects.toMatchObject({ status: 403 });
    await expect(records(member, { query })).rejects.toMatchObject({ status: 403 });
    await prisma.admetosWorkspace.update({ where: { workspaceId: userId }, data: { endedAt: new Date() } });
    await expect(fields(admin, { kind: "contact" })).rejects.toMatchObject({ status: 403 });
  });
  it("removes values and history with their target, preserves only a receipt with no text", async () => {
    const id = (await createField(admin, definition("TEXT", "company", "summary"))).id!;
    const r = await write(agent, change(id, entity, "A private detail", 0, "TEXT", "company"));
    const values = await records(member, {
      query: {
        ...query,
        kind: "company",
        filters: [{ field: { kind: "core", field: "fitScore" }, op: "gte", value: "72" }],
      },
      columns: ["name", custom(id)],
    });
    expect(values.rows).toEqual([{ id: entity, cells: ["Northwind", ["A private detail", 1, 1]] }]);
    await prisma.entity.delete({ where: { id: entity } });
    expect(await prisma.salesCrmValue.count({ where: { fieldId: id } })).toBe(0);
    expect(await prisma.salesCrmValueChange.count({ where: { fieldId: id } })).toBe(0);
    const receipt = await prisma.salesCrmRequest.findUniqueOrThrow({
      where: { userId_batch: { userId, batch: r.batch } },
    });
    expect(JSON.stringify(receipt)).not.toContain("A private detail");
    expect(JSON.stringify(receipt)).not.toContain(entity);
  });
  it("sorts numbers without rounding and pages forward with ties and blanks last", async () => {
    await write(
      member,
      change(fieldId, first, "9007199254740993.01"),
      change(fieldId, second, "9007199254740993.02"),
    );
    const def = { ...query, sort: { field: custom(fieldId), direction: "desc" } };
    const request = { query: def, columns: ["name", custom(fieldId)], take: 1 };
    const p = await records(agent, request);
    expect(p.rows[0]).toEqual({ id: second, cells: ["Alex Miller", ["9007199254740993.02", 1, 1]] });
    expect(p.next).not.toContain("900719925");
    const middle = await records(agent, { ...request, cursor: p.next });
    expect(middle.rows[0].id).toBe(first);
    const end = await records(agent, { ...request, cursor: middle.next });
    expect(end.rows).toEqual([{ id: third, cells: ["Lee 25%", [null, 0, null]] }]);
    expect(end.next).toBeUndefined();
    const filter = { field: custom(fieldId), op: "gt", value: "9007199254740993.01" };
    expect((await records(agent, { query: { ...query, filters: [filter] } })).rows.map((r) => r.id)).toEqual([
      second,
    ]);
    await expect(records(member, { ...request, cursor: p.next })).rejects.toMatchObject({ status: 409 });
    await expect(records(agent, { ...request, cursor: p.next, columns: ["name"] })).rejects.toMatchObject({
      status: 409,
    });
    await write(agent, change(fieldId, second, "9007199254740993.01", 1));
    await expect(records(agent, { ...request, cursor: p.next })).rejects.toMatchObject({ status: 409 });
    expect((await records(agent, { query: def })).rows.map((r) => r.id)).toEqual([first, second, third]);
    await write(agent, change(fieldId, first, null, 1), change(fieldId, second, null, 2));
    const empty = await records(agent, request);
    const next = await records(agent, { ...request, cursor: empty.next });
    expect(next.rows[0].id).toBe(second);
  });
  it("matches a scaled integer sort oracle across ties, filters, clear operations and sparse values", async () => {
    // One tick is 0.000000000001. Adjacent large ticks share a JS Number.
    const amounts = [
      "-99999999999999999999.999999999999",
      "-2",
      "-0.000000000001",
      "0",
      "0.000000000001",
      "95.5",
      "9007199254740993.000000000001",
      "9007199254740993.000000000002",
      "99999999999999999999.999999999999",
    ];
    function ticks(s: string) {
      const [whole, part = ""] = s.replace(/^-/, "").split(".");
      return BigInt(s.startsWith("-") ? -1 : 1) * BigInt(whole + part.padEnd(12, "0"));
    }
    let num = 59890;
    function draw(n: number) {
      num = (Math.imul(num, 1664525) + 1013904223) >>> 0;
      return Math.floor((n * num) / 4294967296);
    }
    const batch = Array.from({ length: 947 }, (_, i) => {
      const value = amounts[draw(12)] ?? null;
      const cleared = value !== null && i % 11 === 0;
      const id = "71a72564-b66c-40c9-8e49-" + String((i * 331) % 947).padStart(12, "0");
      return { id, value, cleared, n: value !== null && !cleared ? ticks(value) : null };
    });
    // Keep deterministic tie groups across runs and unique keys across suites.
    const prefix = uid().slice(0, 24);
    for (const r of batch) r.id = prefix + r.id.slice(-12);
    await prisma.contact.createMany({ data: batch.map(({ id }) => ({ userId, id, tags: ["fixture"] })) });
    const set = batch.flatMap((r) => (r.value === null ? [] : [change(fieldId, r.id, r.value)]));
    const clear = batch.filter((r) => r.cleared).map((r) => change(fieldId, r.id, null, 1));
    for (const changes of [set, clear])
      for (let i = 0; i < changes.length; i += 50) await write(member, ...changes.slice(i, i + 50));
    const field = custom(fieldId);
    for (const direction of ["asc", "desc"] as const) {
      for (const filtered of [false, true]) {
        const expected = batch
          .filter((r) => !filtered || r.n === null || r.n <= BigInt(0))
          .sort((a, b) => {
            if (a.n === b.n) return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
            if (a.n === null) return 1;
            if (b.n === null) return -1;
            return (a.n < b.n ? -1 : 1) * (direction === "asc" ? 1 : -1);
          });
        const q = {
          ...query,
          sort: { field, direction },
          tags: ["fixture"],
          ...(filtered && {
            filters: [
              { field, op: "lte", value: "0" },
              { field, op: "empty" },
            ],
            logic: "any",
          }),
        };
        const observed = [];
        let cursor: string | undefined;
        do {
          const page = await records(agent, { query: q, columns: [field], cursor, take: 1 + draw(98) });
          expect(page.rows.length).toBeGreaterThan(0);
          observed.push(...page.rows);
          expect(observed.length).toBeLessThanOrEqual(expected.length);
          cursor = page.next;
        } while (cursor);
        expect(observed).toEqual(
          expected.map((r) => ({
            id: r.id,
            cells: [
              [
                r.cleared ? null : r.value,
                r.cleared ? 2 : r.value === null ? 0 : 1,
                r.value === null ? null : 1,
              ],
            ],
          })),
        );
      }
    }
  });
  it("handles tags, literal wildcard characters, search, typed dates and a mix of conditions", async () => {
    const date = (await createField(admin, definition("DATETIME", "contact", "next_check"))).id!;
    await write(agent, change(date, second, "2026-05-06T12:15+10:00", 0, "DATETIME"));
    const base = [
      { field: custom(date), op: "lt", value: "2026-05-06T02:30Z" },
      { field: { kind: "core", field: "name" }, op: "contains", value: "%" },
    ];
    const ask = async (extra: Record<string, unknown>) =>
      (await records(member, { query: { ...query, ...extra } })).rows.map((r) => r.id);
    expect(await ask({ search: "%" })).toEqual([third]);
    expect(await ask({ search: "Alex", tags: ["local", "warm"] })).toEqual([first]);
    expect(await ask({ filters: base })).toEqual([]);
    expect(await ask({ filters: base, logic: "any" })).toEqual([second, third]);
    expect(await ask({ filters: base, logic: "any", tags: ["local"] })).toEqual([second]);
    expect(await ask({ filters: [{ field: custom(date), op: "empty" }] })).toEqual([first, third]);
    expect(
      await ask({ filters: [{ field: { kind: "core", field: "name" }, op: "starts", value: "aLeX" }] }),
    ).toEqual([first, second]);
  });
  it("never silently reinterprets selections in a saved view after a revision", async () => {
    const sel = (await createField(admin, definition("SINGLE_SELECT", "contact", "readiness"))).id!;
    await write(
      member,
      change(sel, first, laterId, 0, "SINGLE_SELECT"),
      change(sel, second, choiceId, 0, "SINGLE_SELECT"),
    );
    const content: Content = {
      schemaVersion: 2,
      name: "Review queue",
      visibility: "PRIVATE",
      definition: { ...query, sort: { field: custom(sel), direction: "asc" } },
      presentation: { schemaVersion: 2, columns: ["name", custom(sel)], density: "compact" },
    };
    const saved = await storeView(member, { ...content, requestKey: uid() });
    const view = { id: saved.id!, revision: 1 };
    expect((await records(member, { view })).rows.map((r) => r.id)).toEqual([second, first, third]);
    expect((await listViews(admin, { kind: "contact" })).items).toEqual([]);
    await expect(records(admin, { view })).rejects.toMatchObject({ status: 404 });
    await expect(
      storeView(member, { ...content, visibility: "WORKSPACE", requestKey: uid() }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      storeView(agent, { ...content, visibility: "WORKSPACE", requestKey: uid() }),
    ).rejects.toMatchObject({ status: 403 });
    const group = await storeView(admin, { ...content, visibility: "WORKSPACE", requestKey: uid() });
    const shared = { id: group.id!, revision: 1 };
    expect((await records(agent, { view: shared })).rows).toHaveLength(3);
    await expect(deleteView(member, { ...shared, requestKey: uid() })).rejects.toMatchObject({ status: 403 });
    await expect(storeView(agent, { ...content, existing: shared, requestKey: uid() })).rejects.toMatchObject(
      { status: 403 },
    );
    await editField(
      admin,
      {
        ...key(),
        ...ref(sel),
        label: "Next status",
        description: null,
        options: [{ ...options[0], archived: true }, options[1]],
      },
      "revise",
    );
    await expect(records(member, { view })).rejects.toMatchObject({ status: 409 });
    expect((await listViews(agent, { kind: "contact" })).items).toMatchObject([
      { id: shared.id, mine: false, stale: true },
    ]);
    const projected = await projectCells(member, {
      records: [
        { kind: "contact", id: second },
        { kind: "contact", id: third },
      ],
      fields: [ref(sel, 2)],
    });
    expect(projected.records[0].values[0]).toMatchObject({
      value: { type: "SINGLE_SELECT", value: choiceId },
      deprecatedOption: true,
      definitionRevision: 1,
      currentDefinitionRevision: 2,
      provenance: { actor: "You", source: "manual" },
    });
    expect(projected.definitions).toMatchObject([{ label: "Annual value", revision: 1 }]);
    expect(projected.records[1].values[0]).toMatchObject({
      value: null,
      revision: 0,
      provenance: null,
      definitionRevision: null,
    });
    const refreshed = await records(member, { query, columns: [custom(sel, 2)] });
    expect(refreshed.rows[1].cells).toEqual([[choiceId, 1, 1]]);
    await expect(
      write(admin, change(sel, third, choiceId, 0, "SINGLE_SELECT", "contact", 2)),
    ).rejects.toMatchObject({ status: 400 });
    await editField(admin, { ...key(), ...ref(sel, 2), archived: true }, "archive");
    await expect(records(member, { query, columns: [custom(sel, 3)] })).rejects.toMatchObject({
      status: 409,
    });
    expect((await fields(agent, { kind: "contact" })).items).toHaveLength(1);
    expect((await fields(agent, { kind: "contact", archived: true })).items).toHaveLength(2);
    expect((await cellHistory(member, fieldInput(sel, second))).items[0].option).toBe("Primary");
    await editField(admin, { ...key(), ...ref(sel, 3), archived: false }, "archive");
    const edit = await storeView(member, {
      ...content,
      requestKey: uid(),
      existing: view,
      definition: query,
      presentation: { ...content.presentation, columns: [custom(sel, 4)] },
    });
    expect(edit.revision).toBe(2);
    await expect(records(member, { view })).rejects.toMatchObject({ status: 409 });
    await deleteView(member, { id: view.id, revision: 2, requestKey: uid() });
    expect((await listViews(member, { kind: "contact" })).items).toHaveLength(1);
  });
  it("rejects conflicting batches without partial edits, explicit duplicate cells or duplicate IDs", async () => {
    await write(member, change(fieldId, first, "17"));
    await expect(
      write(agent, change(fieldId, second, "6"), change(fieldId, first, "4")),
    ).rejects.toMatchObject({ status: 409 });
    expect((await cellHistory(member, fieldInput(fieldId, second))).items).toHaveLength(0);
    expect(() => write(agent, change(fieldId, first, "2", 1), change(fieldId, first, "3", 1))).toThrow();
  });

  const file = (csv: string) => ({
    kind: "contact",
    csv,
    mapping: {
      schemaVersion: 1,
      recordIdColumn: "id",
      columns: [
        {
          ...ref(fieldId),
          sourceColumn: "value",
          blank: "SKIP",
          clearMarker: "REMOVE",
          expectedRevisionColumn: "rev",
        },
      ],
    },
  });
  it("rechecks all revisions against the exact CSV, then imports one atomic batch", async () => {
    await write(member, change(fieldId, first, "8"), change(fieldId, third, "14"));
    const original = file(`id,value,rev\n${first},12,1\n${second},,0\n${third},REMOVE,1`);
    await expect(preview(agent, original)).rejects.toMatchObject({ status: 403 });
    await expect(preview(member, original)).rejects.toMatchObject({ status: 403 });
    const plan = await preview(admin, original);
    expect(plan.counts).toEqual({ set: 1, clear: 1, skipped: 1, unchanged: 0, invalid: 0, stale: 0 });
    expect(plan.details[0]).toMatchObject({ old: "8", next: "12", identity: "alex@example.test" });
    expect((await cellHistory(member, fieldInput(fieldId, first))).items).toHaveLength(1);
    const submit = { ...original, requestKey: uid(), previewDigest: plan.previewDigest };
    await expect(
      importFields(admin, { ...submit, csv: submit.csv.replace("12,1", "21,1") }),
    ).rejects.toMatchObject({ status: 409 });
    await write(agent, change(fieldId, third, "13", 1));
    await expect(importFields(admin, submit)).rejects.toMatchObject({ status: 409 });
    expect((await cellHistory(member, fieldInput(fieldId, first))).items[0].value).toBe("8");
    const stale = await preview(admin, original);
    expect(stale.previewDigest).toBeNull();
    expect(stale.counts.stale).toBe(1);
    const fresh = file(original.csv.replace("REMOVE,1", "REMOVE,2"));
    const plan2 = await preview(admin, fresh);
    const next = { ...fresh, requestKey: uid(), previewDigest: plan2.previewDigest };
    const result = await Promise.all(Array.from({ length: 5 }, () => importFields(admin, next)));
    expect(result.filter((r) => !r.replay)).toHaveLength(1);
    expect(result[0]).toMatchObject({ updated: 2, skipped: 1, unchanged: 0 });
    expect((await cellHistory(member, fieldInput(fieldId, third))).items[0]).toMatchObject({
      value: null,
      source: "csv",
      revision: 3,
      batch: result[0].batch,
    });
    expect((await cellHistory(member, fieldInput(fieldId, first))).items[0]).toMatchObject({
      value: "12",
      source: "csv",
      revision: 2,
      batch: result[0].batch,
    });
    expect((await cellHistory(member, fieldInput(fieldId, second))).items).toHaveLength(0);
  });
  it("rejects ambiguous records, unsupported values and a contact changed while reviewing", async () => {
    const invalid = file(`id,value,rev\n${first},999.09,0\n${second},NaN,0\n${outside},900,0`);
    const report = await preview(admin, invalid);
    expect(report.counts.invalid).toBe(2);
    expect(report.previewDigest).toBeNull();
    expect(report.details[2]).toMatchObject({ name: "", identity: "", status: "invalid" });
    await expect(preview(admin, file(`id,value,rev\n${first},2,0\n${first},3,0`))).rejects.toMatchObject({
      status: 400,
    });
    await expect(preview(admin, file("id,value,rev\nAlex Miller,2,0"))).rejects.toMatchObject({
      status: 400,
    });
    const input = file(`id,value,rev\n${first},2,0`);
    const plan = await preview(admin, input);
    await prisma.contact.update({ where: { id: first }, data: { company: "Another company" } });
    await expect(
      importFields(admin, { ...input, requestKey: uid(), previewDigest: plan.previewDigest }),
    ).rejects.toMatchObject({ status: 409 });
  });
});
