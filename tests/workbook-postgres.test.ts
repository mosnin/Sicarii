import { randomUUID, randomBytes } from "node:crypto";
import { vi, expect, describe, it, beforeEach, afterEach } from "vitest";
import { prisma } from "@/lib/prisma";
import { createField, editField } from "@/lib/sales/records/fields";
import { cellHistory, setFields } from "@/lib/sales/records/values";
import type { Caller } from "@/lib/sales/work";
import type { Kind, ValueType } from "@/lib/sales/records/contract";
import { bookHistory, saveBook, archiveBook, listBooks, runHistory } from "@/lib/sales/workbook/books";
import { preview, recordRun } from "@/lib/sales/workbook/evaluate";
import { getEntitySummary, getEntity } from "@/lib/crm-operations";
import { runPaid } from "@/lib/sales/research-execution";
import type { ResearchRequest } from "@/lib/admetos/research";
import { planLookups, queueLookups } from "@/lib/sales/workbook/planning";
import { executeResearch } from "@/lib/sales/research-job";
import type { Check } from "@/lib/sales/research-spec";
import { createProject, claimTasks, addTasks } from "@/lib/sales/work";
import { configureResearch, withResearchCaller } from "@/lib/sales/research-ledger";
const uid = () => randomUUID();
const token = () => uid().replaceAll("-", "");
const key = () => ({ requestKey: uid() });
const issuer = "https://accounts.example.test";
const local =
  process.env.SCALAR_LOCAL_FIXTURE === "1" &&
  /^postgresql:\/\/scalar@127\.0\.0\.1:554\d\d\/scalar_test$/.test(process.env.POSTGRES_PRISMA_URL ?? "");

describe.skipIf(!local)("Sales research workbooks on isolated PostgreSQL", () => {
  let userId: string,
    memberId: string,
    orgId: string,
    admin: Caller,
    member: Caller,
    agent: Caller,
    other: Caller;
  let target: string, entity: string, first: string, second: string;
  function definition() {
    return {
      schemaVersion: 1,
      kind: "contact",
      maxCostMicros: 0,
      columns: [
        { id: "person", label: "Person", kind: "crm", field: { kind: "core", field: "name" } },
        {
          id: "expected",
          label: "Expected value",
          kind: "formula",
          target: { fieldId: target, definitionRevision: 1 },
          expression: {
            op: "multiply",
            args: [
              { op: "ref", column: "amount" },
              { op: "literal", type: "NUMBER", value: "0.25" },
            ],
          },
        },
        { id: "amount", label: "Amount", kind: "input", valueType: "NUMBER" },
      ],
    };
  }
  async function field(kind: Kind, keyName: string, valueType: ValueType) {
    return (
      await createField(admin, {
        schemaVersion: 1,
        ...key(),
        key: keyName,
        label: keyName,
        recordKind: kind,
        valueType,
        options: [],
        description: null,
      })
    ).id!;
  }
  const save = (name = "Renewals") => ({ ...key(), definition: definition(), name, visibility: "WORKSPACE" });
  async function book() {
    const { id, revision } = await saveBook(admin, save());
    return { id: id!, revision: revision! };
  }
  function row(id: string, value = "104.04") {
    return { id, inputs: [{ column: "amount", type: "NUMBER", value }] };
  }
  async function initial() {
    const workbook = await book();
    const q = { workbook, rows: [row(first), row(second, "9007199254740993.01")] };
    const r = await preview(admin, q);
    return { q, r, payload: { ...key(), ...q, review: r.review, confirmed: true } };
  }
  async function bill(tool: string, args: Record<string, string>, output: unknown, actor = admin) {
    return withResearchCaller(actor, () =>
      runPaid(
        userId,
        orgId,
        { method: "POST", path: "/v1/catalog/call", body: { tool, arguments: args, maxCostMicros: 1000 } },
        uid(),
        async () => ({
          ok: true,
          value: {
            result: { tool, output: { output, raw: { private: "unfiltered" } } },
            receipt: { id: "rsr_" + token(), costMicros: 810 },
          },
        }),
      ),
    );
  }
  beforeEach(async () => {
    vi.stubEnv("ADMETOS_ISSUER", issuer);
    vi.stubEnv("SCALAR_RESEARCH_CACHE_KEY", randomBytes(32).toString("base64"));
    userId = uid();
    memberId = uid();
    orgId = "org_" + token();
    other = { userId: uid(), actor: "" };
    other.actor = "human:" + other.userId;
    admin = { userId, actor: "human:" + userId };
    agent = { userId, actor: "mcp:admetos:agt_" + token() };
    member = { userId, actor: "human:" + memberId };
    await prisma.user.createMany({
      data: [userId, memberId, other.userId].map((id) => ({
        id,
        clerkId: "wb-" + id,
        email: id + "@example.test",
      })),
    });
    await prisma.admetosWorkspace.createMany({
      data: [
        { workspaceId: userId, issuer, orgId },
        { workspaceId: other.userId, issuer, orgId: "org_" + token() },
      ],
    });
    await prisma.teamMember.createMany({
      data: [
        { workspaceId: userId, userId, role: "admin" },
        { workspaceId: userId, userId: memberId, role: "member" },
        { workspaceId: other.userId, userId: other.userId, role: "admin" },
      ],
    });
    entity = uid();
    first = uid();
    second = uid();
    await prisma.entity.create({
      data: { id: entity, userId, domain: "acme.test", name: "Acme", industry: "Robotics" },
    });
    await prisma.contact.createMany({
      data: [
        { id: first, userId, entityId: entity, name: "Alex Green", company: "Acme", email: "alex@acme.test" },
        { id: second, userId, name: "Alex Green", company: "Blue", email: "alex@blue.test" },
      ],
    });
    target = await field("contact", "expected_value", "NUMBER");
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await prisma.suppression.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: { in: [userId, other.userId, memberId] } } });
  });
  it("evaluates unrounded rows with forward references and compact columns, then applies exactly once", async () => {
    const { q, r, payload } = await initial();
    expect(r.summary).toMatchObject({ changes: 2, blocked: 0, rows: 2, costMicros: 0 });
    expect(r.rows.map((x) => x.values[1])).toEqual(["26.01", "2251799813685248.2525"]);
    const compact = await preview(admin, { ...q, columns: ["expected"] });
    expect(compact.rows[0].values).toEqual(["26.01"]);
    expect(compact.review).toEqual(r.review);
    expect(await prisma.salesCrmValue.count({ where: { userId } })).toBe(0);
    const answers = await Promise.all(Array.from({ length: 8 }, () => recordRun(admin, payload, true)));
    expect(answers.filter((x) => x.replay)).toHaveLength(7);
    expect(answers[0].updated).toBe(2);
    expect(new Set(answers.map((x) => x.id)).size).toBe(1);
    await expect(recordRun(admin, { ...payload, rows: [row(first)] }, true)).rejects.toMatchObject({
      status: 409,
    });
    const history = await cellHistory(member, { record: { id: first, kind: "contact" }, fieldId: target });
    expect(history.items[0]).toMatchObject({ source: "workbook", value: "26.01", batch: answers[0].batch });
    const audit = await runHistory(admin, { id: q.workbook.id, runId: answers[0].id });
    expect(audit.items[0]).toMatchObject({ revision: 1, action: "APPLY", summary: { changes: 2 } });
    expect(JSON.stringify(audit)).not.toMatch(/Alex|26\.01|90071992547|acme/);
    expect((await preview(admin, q)).summary).toMatchObject({ changes: 0, unchanged: 2 });
  });
  it("detects changed inputs, other actors, edited records or field values before applying", async () => {
    const { q, payload } = await initial();
    for (const rows of [[row(first, "200"), row(second)], q.rows.toReversed()])
      await expect(recordRun(admin, { ...payload, rows }, true)).rejects.toMatchObject({ status: 409 });
    await expect(recordRun(member, payload, true)).rejects.toMatchObject({ status: 403 });
    await expect(recordRun(agent, payload, true)).rejects.toMatchObject({ status: 403 });
    await prisma.contact.update({ where: { id: second }, data: { name: "Alex Greene" } });
    await expect(recordRun(admin, payload, true)).rejects.toMatchObject({ status: 409 });
    const r = await preview(admin, q);
    await setFields(member, {
      ...key(),
      schemaVersion: 1,
      changes: [
        {
          record: { kind: "contact", id: first },
          field: { fieldId: target, definitionRevision: 1 },
          expectedValueRevision: 0,
          operation: { kind: "SET", value: { type: "NUMBER", value: "99" } },
        },
      ],
    });
    await expect(recordRun(admin, { ...payload, review: r.review }, true)).rejects.toMatchObject({
      status: 409,
    });
    expect(await prisma.salesCrmValue.count({ where: { userId } })).toBe(1);
    expect(await prisma.salesWorkbookRun.count({ where: { userId } })).toBe(0);
  });
  it("freezes review against field revision, rejected rows and private ownership", async () => {
    const d = definition();
    await expect(preview(other, { definition: d, rows: [row(first)] })).rejects.toMatchObject({
      status: 404,
    });
    await expect(preview(admin, { definition: d, rows: [row(first), row(first)] })).rejects.toThrow(/once/);
    const b = await book();
    const q = { workbook: b, rows: [row(first, "3e80"), row(second)] };
    const r = await preview(admin, q);
    expect(r).toMatchObject({ canApply: false, summary: { blocked: 1, skipped: 1 } });
    await expect(
      recordRun(admin, { ...key(), ...q, confirmed: true, review: r.review }, true),
    ).rejects.toMatchObject({ status: 409 });
    await editField(
      admin,
      {
        ...key(),
        schemaVersion: 1,
        fieldId: target,
        definitionRevision: 1,
        label: "First",
        description: null,
        options: [],
      },
      "revise",
    );
    await expect(preview(admin, q)).rejects.toMatchObject({ status: 409 });
  });
  it("versions, copies and archives without revealing private definitions", async () => {
    const q = { ...save(), visibility: "PRIVATE" };
    const b = await saveBook(member, q);
    const existing = { id: b.id, revision: 1 };
    expect((await listBooks(admin, { kind: "contact" })).items).toHaveLength(0);
    await expect(listBooks(admin, { kind: "contact", id: b.id })).rejects.toMatchObject({ status: 404 });
    await expect(saveBook(member, { ...save(), existing })).rejects.toMatchObject({ status: 403 });
    const update = { ...q, ...key(), existing, name: "Enterprise" };
    const results = await Promise.allSettled([
      saveBook(member, update),
      saveBook(member, { ...update, ...key(), name: "Small" }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const log = await bookHistory(member, { id: b.id, take: 1 });
    expect(log.next).toBe(2);
    expect((await bookHistory(member, { id: b.id, before: log.next })).items[0].name).toBe("Renewals");
    expect((await listBooks(member, { kind: "contact", ...existing })).items[0].version?.definition).toEqual(
      q.definition,
    );
    const a = await archiveBook(member, { id: b.id, ...key(), revision: 2, archived: true });
    expect(a.revision).toBe(3);
    expect((await listBooks(member, { kind: "contact" })).items).toHaveLength(0);
    await expect(
      preview(member, { workbook: { id: b.id, revision: 3 }, rows: [row(first)] }),
    ).rejects.toMatchObject({ status: 409 });
    expect((await archiveBook(member, { id: b.id, ...key(), revision: 3, archived: false })).revision).toBe(
      4,
    );
  });
  it("lets agents save a calculation log without committing CRM changes, enforces revocation on replay", async () => {
    const workbook = await book();
    const q = { workbook, rows: [row(first)] };
    const r = await preview(agent, q);
    const payload = { ...q, ...key(), review: r.review };
    await expect(recordRun(member, payload)).rejects.toMatchObject({ status: 409 });
    const saved = await recordRun(agent, payload);
    expect(saved.updated).toBe(0);
    expect(await prisma.salesCrmValue.count({ where: { userId } })).toBe(0);
    expect(await prisma.salesWorkbookRow.count({ where: { userId } })).toBe(1);
    await prisma.contact.delete({ where: { id: first } });
    expect(await prisma.salesWorkbookRow.count({ where: { userId } })).toBe(0);
    expect((await runHistory(agent, { id: workbook.id })).items).toHaveLength(1);
    await prisma.admetosWorkspace.update({ where: { workspaceId: userId }, data: { endedAt: new Date() } });
    await expect(recordRun(agent, payload)).rejects.toMatchObject({ status: 403 });
  });
  it("returns no contacts in a summary even for a populated account", async () => {
    const summary = await getEntitySummary(userId, entity);
    expect(Object.keys(summary).sort()).toEqual(["id", "status", "updatedAt"]);
    expect((await getEntity(userId, entity)).contacts.map((c) => c.id)).toEqual([first]);
    await expect(getEntitySummary(other.userId, entity)).rejects.toMatchObject({ status: 404 });
  });

  const lookup = (attribute: string, targetId?: string) => ({
    id: "evidence",
    label: "Evidence",
    kind: "enrichment",
    attribute,
    freshForMinutes: 60,
    ...(targetId && { target: { fieldId: targetId, definitionRevision: 1 } }),
  });
  async function shared(attribute = "jobTitle", maxCostMicros = 1500, kind: Kind = "contact", actor = agent) {
    const d = { ...definition(), kind, maxCostMicros, columns: [lookup(attribute)] };
    const b = await saveBook(admin, { ...save(), definition: d });
    const workbook = { id: b.id!, revision: b.revision! };
    const project = await createProject(admin, { name: "Exact accounts", key: uid(), slots: 10 });
    const q = {
      workbook,
      projectId: project.id,
      maxCallMicros: 1000,
      rows: [{ id: kind === "contact" ? first : entity }],
    };
    const plan = await planLookups(actor, q);
    return { q, plan, d, request: { ...q, ...key(), review: plan.review, confirmed: true } };
  }
  async function lease(projectId: string, actor = agent) {
    const task = (await claimTasks(actor, { projectId, count: 1, checks: "only" })).tasks[0];
    return { projectId, taskId: task.id, revision: task.revision, check: task.check as Check };
  }
  const budget = () =>
    configureResearch(admin, { revision: 0, dailyMicros: 5000, agentDailyMicros: 3000, maxCallMicros: 1500 });
  const profile = (email = "alex@acme.test") => ({
    full_name: "Alex Green",
    work_email: email,
    company_domain: "acme.test",
    job_title: "Director",
  });
  function provider(
    output: unknown,
    mutate?: (r: ResearchRequest) => ResearchRequest,
    after?: () => Promise<void>,
  ) {
    const transport = vi.fn(async (r: ResearchRequest) => {
      await after?.();
      return {
        ok: true as const,
        value: {
          result: { tool: (r.body as { tool: string }).tool, output: { output } },
          receipt: { id: "rsr_" + token(), costMicros: 720 },
        },
      };
    });
    const catalogDescribe = vi.fn(async (_: string, id: string) => ({
      id,
      kind: "routed",
      method: "POST",
      costMicros: 800,
      callable: true,
    }));
    const catalogCall = vi.fn(
      async (_: string, q: { tool: string; arguments?: Record<string, unknown>; maxCostMicros?: number }) => {
        const r: ResearchRequest = {
          method: "POST",
          path: "/v1/catalog/call",
          body: { ...q, agentId: agent.actor.slice("mcp:admetos:".length) },
        };
        return runPaid(userId, orgId, mutate ? mutate(r) : r, undefined, transport);
      },
    );
    return { transport, catalogDescribe, catalogCall };
  }
  it("estimates agent capacity without authorizing spend and rejects a tightened per-call ceiling", async () => {
    const { q, plan } = await shared("jobTitle", 4000);
    expect(plan.capacity).toMatchObject({ perCallAllowed: true, fits: 0, waiting: 1 });
    const pair = { ...q, rows: [{ id: first }, { id: second }] };
    const ceiling = { dailyMicros: 2500, agentDailyMicros: 1500 };
    await configureResearch(admin, { revision: 0, ...ceiling, maxCallMicros: 1100 });
    const priced = await planLookups(agent, pair);
    expect(priced.canQueue).toBe(true);
    expect(priced.capacity).toEqual({ perCallAllowed: true, fits: 1, waiting: 1, maxCallMicros: 1100 });
    expect(JSON.stringify(priced)).not.toMatch(/agentDailyMicros|agentRemaining|dailyMicros/);
    await configureResearch(admin, { revision: 1, ...ceiling, maxCallMicros: 999 });
    const changed = await planLookups(agent, pair);
    expect(changed).toMatchObject({
      canQueue: false,
      capacity: { perCallAllowed: false, fits: 0, waiting: 2 },
    });
    await expect(
      queueLookups(agent, { ...pair, ...key(), review: priced.review, confirmed: true }),
    ).rejects.toMatchObject({ status: 409 });
    expect(await prisma.salesTask.count({ where: { projectId: q.projectId } })).toBe(0);
    expect(await prisma.salesResearchRequest.count({ where: { userId } })).toBe(0);
  });
  it("serializes shared capacity across projects even for different actors and immutable batches", async () => {
    const { q, plan, request } = await shared();
    expect(plan).toMatchObject({
      canQueue: true,
      items: [{ source: "treg.people.enrich", domain: "acme.test" }],
      summary: { lookups: 1, reviews: 1, maximumMicros: 1000, remainingMicros: 1500, costMicros: 0 },
    });
    const large = await planLookups(agent, { ...q, rows: [...q.rows, { id: second }] });
    expect(large).toMatchObject({ canQueue: false, summary: { lookups: 2, maximumMicros: 2000 } });
    await expect(
      queueLookups(agent, { ...request, rows: [...q.rows, { id: second }], review: large.review }),
    ).rejects.toMatchObject({ status: 409 });
    const alt = await createProject(admin, { key: uid(), name: "Other", slots: 1 });
    const q2 = { ...q, projectId: alt.id, rows: [{ id: second }], includeReview: false };
    const p2 = await planLookups(admin, q2);
    expect(p2.summary.reviews).toBe(0);
    const secondRequest = { ...q2, review: p2.review, ...key(), confirmed: true };
    const attempts = await Promise.allSettled([
      queueLookups(agent, request),
      queueLookups(admin, secondRequest),
    ]);
    expect(attempts.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const work = await prisma.salesTask.findMany({ where: { project: { userId } } });
    expect(work.filter((x) => x.kind === "research")).toHaveLength(1);
    expect(JSON.stringify(work)).not.toMatch(/alex|Green|@/i);
    const book = await prisma.salesWorkbook.findUniqueOrThrow({ where: { id: q.workbook.id } });
    expect(book.queuedMicros).toBe(1000);
    expect(await prisma.salesResearchRequest.count({ where: { userId } })).toBe(0);
    expect(await prisma.salesWorkbookRow.count({ where: { userId } })).toBe(1);
    const winner = attempts[0].status === "fulfilled";
    const replay = winner ? await queueLookups(agent, request) : await queueLookups(admin, secondRequest);
    expect(replay).toMatchObject({ queued: 1, replay: true, maximumMicros: 1000 });
    const refreshed = await planLookups(admin, winner ? q : q2);
    expect(refreshed).toMatchObject({
      canQueue: false,
      items: [{ reason: "assigned", state: "ready" }],
      summary: { remainingMicros: 500 },
    });
    await expect(queueLookups(member, request)).rejects.toMatchObject({ status: 403 });
    await expect(planLookups(other, q)).rejects.toMatchObject({ status: 404 });
    await expect(planLookups(member, q)).rejects.toMatchObject({ status: 403 });
  });
  it("will not create chargeable workbook leases from manual work or skipped prerequisites", async () => {
    const { q, d, request } = await shared();
    await expect(
      addTasks(admin, {
        projectId: q.projectId,
        tasks: [
          {
            kind: "research",
            key: "fake",
            title: "Fake",
            check: { mode: "workbookEmail", domain: "acme.test", maxCostMicros: 500 },
          },
        ],
      }),
    ).rejects.toThrow(/planner/);
    const secret = await saveBook(agent, { ...save(), visibility: "PRIVATE", definition: d });
    await expect(
      planLookups(agent, { ...q, workbook: { id: secret.id, revision: 1 } }),
    ).rejects.toMatchObject({ status: 403 });
    const otherBook = await saveBook(admin, {
      ...save(),
      definition: {
        ...d,
        columns: [
          { id: "reason", label: "Reason", kind: "input", valueType: "TEXT" },
          { ...lookup("jobTitle"), dependsOn: ["reason"] },
        ],
      },
    });
    const rows = await planLookups(agent, { ...q, workbook: { id: otherBook.id, revision: 1 } });
    expect(rows).toMatchObject({ canQueue: false, items: [{ reason: "no_request" }] });
    await prisma.contact.update({ where: { id: first }, data: { email: null } });
    await expect(queueLookups(agent, request)).rejects.toMatchObject({ status: 409 });
    expect((await planLookups(agent, q)).items[0].reason).toBe("address_required");
    await prisma.contact.update({ where: { id: first }, data: { email: "alex@other.test" } });
    expect((await planLookups(agent, q)).items[0].reason).toBe("identity");
  });
  it("charges once through the Admetos ledger, unlocks a reviewer and verifies the receipt in the workbook", async () => {
    const { q, request } = await shared();
    const batch = await queueLookups(agent, request);
    const job = await lease(q.projectId);
    const port = provider(profile());
    await expect(executeResearch(agent, job, port)).rejects.toMatchObject({ status: 403 });
    expect(port.transport).not.toHaveBeenCalled();
    await budget();
    await Promise.allSettled(Array.from({ length: 6 }, () => executeResearch(agent, job, port)));
    const answer = await executeResearch(agent, job, port);
    expect(answer).toMatchObject({ state: "done", costMicros: 720, replayed: true });
    expect(port.transport).toHaveBeenCalledTimes(1);
    expect(port.transport.mock.calls[0][0]).toMatchObject({
      body: {
        tool: "treg.people.enrich",
        arguments: { full_name: "Alex Green", domain: "acme.test" },
        maxCostMicros: 1000,
      },
    });
    const p = await planLookups(agent, { ...q, rows: [{ id: first, operationId: answer.operationId }] });
    expect(p.summary.lookups).toBe(0);
    const r = await preview(admin, {
      workbook: q.workbook,
      rows: [{ id: first, operationId: answer.operationId }],
    });
    expect(r.rows[0]).toMatchObject({ values: ["Director"], receipt: { costMicros: 720 } });
    const history = await runHistory(admin, { id: q.workbook.id, runId: batch.id });
    expect(history.items[0]).toMatchObject({
      action: "QUEUE",
      rows: [{ taskId: job.taskId, task: { state: "done" } }],
    });
    expect(JSON.stringify(history)).not.toMatch(/Alex|@acme|Director|agt_/i);
    const run = { id: q.workbook.id, runId: batch.id };
    for (const reader of [admin, agent]) {
      expect((await runHistory(reader, run)).items[0].rows?.[0].receipt?.operationId).toBe(
        answer.operationId,
      );
    }
    expect(JSON.stringify(await runHistory(member, run))).not.toContain(answer.operationId);
    await expect(runHistory(other, run)).rejects.toMatchObject({ status: 404 });
    expect(
      await prisma.salesTask.findFirst({ where: { projectId: q.projectId, kind: "review" } }),
    ).toMatchObject({ state: "ready" });
    expect(await prisma.salesCrmValue.count({ where: { userId } })).toBe(0);
  });
  it("checks wire arguments and stale or suppressed identities again at authorization and after I/O", async () => {
    await budget();
    const { q, request } = await shared();
    await queueLookups(agent, request);
    const job = await lease(q.projectId);
    for (const patch of [
      { arguments: { domain: "acme.test", full_name: "Another Person" } },
      { agentId: undefined },
      { maxCostMicros: 900 },
      { tool: "treg.people.search" },
    ]) {
      const wrong = provider(profile(), (r) => ({
        ...r,
        body: { ...(r.body as Record<string, unknown>), ...patch },
      }));
      await expect(executeResearch(agent, job, wrong)).rejects.toMatchObject({ status: 409 });
      expect(wrong.transport).not.toHaveBeenCalled();
    }
    const blocked = await prisma.suppression.create({
      data: { userId, kind: "EMAIL", value: "alex@acme.test", reason: "MANUAL" },
    });
    const port = provider(profile());
    await expect(executeResearch(agent, job, port)).rejects.toMatchObject({ status: 409 });
    expect(port.transport).not.toHaveBeenCalled();
    await prisma.suppression.delete({ where: { id: blocked.id } });
    const stale = provider(profile(), undefined, async () => {
      await prisma.contact.update({ where: { id: first }, data: { name: "New Name" } });
    });
    const result = await executeResearch(agent, job, stale);
    expect(result).toMatchObject({ state: "held", costMicros: 720, unlocked: 0 });
    expect(
      await prisma.salesTask.findFirst({ where: { projectId: q.projectId, kind: "review" } }),
    ).toMatchObject({ state: "waiting" });
  });
  it("requires the same work address and holds a settled response for a same-name stranger", async () => {
    await budget();
    const { q, request } = await shared();
    await queueLookups(agent, request);
    const r = await executeResearch(
      agent,
      await lease(q.projectId),
      provider(profile("different@acme.test")),
    );
    expect(r).toMatchObject({ state: "held", unlocked: 0 });
    const v = await preview(admin, {
      workbook: q.workbook,
      rows: [{ id: first, operationId: r.operationId }],
    });
    expect(v.rows[0].issues?.[0]).toMatchObject({ issue: "identity" });
  });
  it("runs a verified address lookup only for a linked employer and a unique name", async () => {
    await prisma.contact.update({ where: { id: first }, data: { email: null } });
    await budget();
    const { q, request } = await shared("workEmail");
    const collision = await prisma.contact.create({ data: { userId, entityId: entity, name: "Alex Green" } });
    expect((await planLookups(agent, q)).items[0].reason).toBe("ambiguous");
    await expect(queueLookups(agent, request)).rejects.toMatchObject({ status: 409 });
    await prisma.contact.delete({ where: { id: collision.id } });
    await queueLookups(agent, request);
    const job = await lease(q.projectId);
    const port = provider({
      email: "sales@acme.test",
      full_name: "Alex Green",
      verified: true,
      confidence: 0.92,
      domain: "acme.test",
    });
    const r = await executeResearch(agent, job, port);
    expect(port.transport.mock.calls[0][0]).toMatchObject({ body: { tool: "treg.people.email.find" } });
    expect(r.state).toBe("done");
    expect(
      (await preview(agent, { workbook: q.workbook, rows: [{ id: first, operationId: r.operationId }] }))
        .rows[0].values,
    ).toEqual(["sales@acme.test"]);
  });
  it("rechecks the company and prevents a revised workbook or a deleted CRM row spending", async () => {
    await budget();
    const firstPlan = await shared("industry", 1500, "company");
    await queueLookups(agent, firstPlan.request);
    const port = provider({ domain: "acme.test", name: "Acme", industry: "Robotics" });
    expect((await executeResearch(agent, await lease(firstPlan.q.projectId), port)).state).toBe("done");
    expect((await planLookups(agent, firstPlan.q)).items[0]).toMatchObject({ reason: "current" });
    await prisma.salesResearchRequest.updateMany({ where: { userId }, data: { purgeAt: new Date(0) } });
    for (const action of ["revise", "delete"]) {
      const { q, d, request } = await shared("industry", 1500, "company");
      await queueLookups(agent, request);
      const job = await lease(q.projectId);
      if (action === "revise") await saveBook(admin, { ...save(), definition: d, existing: q.workbook });
      else await prisma.entity.delete({ where: { id: entity } });
      await expect(executeResearch(agent, job, port)).rejects.toThrow();
    }
    expect(port.transport).toHaveBeenCalledTimes(1);
  });
  const people = () =>
    bill(
      "treg.people.enrich",
      { domain: "acme.test", full_name: "Alex Green" },
      {
        people: [
          {
            full_name: "Alex Green",
            work_email: "alex@acme.test",
            company_domain: "acme.test",
            job_title: "Director",
          },
        ],
      },
    );
  it("reuses only authorized matching receipts and requires an exact explicit pin to commit", async () => {
    const { q } = await shared("jobTitle", 1800, "contact", admin);
    const { operationId } = await people();
    const p = { workbook: q.workbook, rows: [{ id: first }, { id: second }] };
    const result = await preview(admin, { ...p, reuse: true });
    expect(result.rows[0]).toMatchObject({ values: ["Director"], receipt: { operationId } });
    expect(result.rows[1]).toMatchObject({ values: [null], issues: [{ issue: "no_receipt" }] });
    expect((await preview(agent, { ...p, reuse: true })).summary.verified).toBe(0);
    await expect(preview(member, { ...p, reuse: true })).rejects.toMatchObject({ status: 403 });
    const fresh = await planLookups(admin, { ...q, rows: p.rows });
    expect(fresh).toMatchObject({
      items: [{ reason: "current", operationId }, { reason: "eligible" }],
      summary: { lookups: 1 },
    });
    const act = { ...key(), ...p, review: result.review };
    await expect(recordRun(admin, act)).rejects.toMatchObject({ status: 409 });
    await people();
    expect((await preview(admin, { ...p, reuse: true })).rows[0].receipt?.operationId).not.toBe(operationId);
    const saved = await recordRun(admin, { ...act, rows: [{ id: first, operationId }, { id: second }] });
    expect(
      (await runHistory(admin, { id: q.workbook.id, runId: saved.id })).items[0].rows?.[0].trail.operationId,
    ).toBe(operationId);
    expect(await prisma.salesResearchRequest.count({ where: { userId } })).toBe(2);
  });
  it("never attaches a same-name result, even when the name and a different employer are both known", async () => {
    const { operationId } = await people();
    const title = await field("contact", "role_text", "TEXT");
    const d = { ...definition(), columns: [lookup("jobTitle", title)] };
    const b = await saveBook(admin, { ...save(), definition: d });
    const workbook = { id: b.id, revision: 1 };
    const data = {
      workbook,
      rows: [
        { id: first, operationId },
        { id: second, operationId },
      ],
    };
    const r = await preview(admin, data);
    expect(r.summary).toMatchObject({ verified: 1, changes: 1, blocked: 1, costMicros: 0 });
    expect(r.rows[0]).toMatchObject({ values: ["Director"], receipt: { operationId, costMicros: 810 } });
    expect(r.rows[1]).toMatchObject({ values: [null], issues: [{ issue: "identity" }] });
    expect(r.canApply).toBe(false);
    await expect(
      recordRun(admin, { ...data, ...key(), review: r.review, confirmed: true }, true),
    ).rejects.toMatchObject({ status: 409 });
    await expect(preview(member, data)).rejects.toMatchObject({ status: 403 });
    expect((await preview(agent, data)).rows[0]).toMatchObject({
      values: [null],
      issues: [{ issue: "unavailable" }],
    });
    const q = { workbook, rows: [{ id: first, operationId }] };
    const clean = await preview(admin, q);
    const result = await recordRun(admin, { ...q, ...key(), review: clean.review, confirmed: true }, true);
    const cell = await prisma.salesCrmValue.findFirstOrThrow({ where: { userId } });
    expect(cell).toMatchObject({ value: "Director", recordId: first });
    expect((await runHistory(admin, { id: b.id, runId: result.id })).items[0]).toMatchObject({
      rows: [{ recordId: first, trail: { operationId } }],
    });
    for (const caller of [agent, member]) {
      const sharedHistory = await runHistory(caller, { id: b.id, runId: result.id });
      expect(JSON.stringify(sharedHistory)).not.toContain(operationId);
    }
    expect(await prisma.salesResearchRequest.count({ where: { userId } })).toBe(1);
  });
  it("fails a pending apply after suppression, ambiguity, changed domain, withdrawn receipt or expiry", async () => {
    const { operationId } = await people();
    const f = await field("contact", "treg_title", "TEXT");
    const b = await saveBook(admin, {
      ...save(),
      definition: { ...definition(), columns: [lookup("jobTitle", f)] },
    });
    const q = { workbook: { id: b.id, revision: 1 }, rows: [{ id: first, operationId }] };
    const r = await preview(admin, q);
    const apply = () => recordRun(admin, { ...q, ...key(), review: r.review, confirmed: true }, true);
    expect(r.canApply).toBe(true);
    const denial = await prisma.suppression.create({
      data: { userId, kind: "EMAIL", value: "alex@acme.test", reason: "opt_out" },
    });
    expect((await preview(admin, q)).rows[0].issues?.[0].issue).toBe("suppressed");
    await expect(apply()).rejects.toMatchObject({ status: 409 });
    await prisma.suppression.delete({ where: { id: denial.id } });
    const conflict = await prisma.contact.create({
      data: { userId, name: "Other Person", email: "ALEX@acme.test" },
    });
    expect((await preview(admin, q)).rows[0].issues?.[0].issue).toBe("ambiguous");
    await prisma.contact.delete({ where: { id: conflict.id } });
    await prisma.entity.update({ where: { id: entity }, data: { domain: "different.test" } });
    expect((await preview(admin, q)).rows[0].issues?.[0].issue).toBe("identity");
    await prisma.entity.update({ where: { id: entity }, data: { domain: "acme.test" } });
    await prisma.salesResearchRequest.update({ where: { id: operationId }, data: { state: "uncertain" } });
    expect((await preview(admin, q)).rows[0].issues?.[0].issue).toBe("unavailable");
    await prisma.salesResearchRequest.update({
      where: { id: operationId },
      data: { state: "settled", purgeAt: new Date(0) },
    });
    expect((await preview(admin, q)).rows[0].issues?.[0].issue).toBe("expired");
    await expect(apply()).rejects.toMatchObject({ status: 409 });
    expect(await prisma.salesCrmValue.count({ where: { userId } })).toBe(0);
  });
  it("joins exact-domain company data and rejects headcount ranges and duplicate employers", async () => {
    const company = async (employees: string) =>
      bill(
        "treg.companies.enrich",
        { domain: "acme.test" },
        { companies: [{ name: "Acme", domain: "acme.test", employees, country: "US" }] },
      );
    const whole = await company("1,234"),
      range = await company("51-200");
    const d = {
      schemaVersion: 1,
      kind: "company",
      maxCostMicros: 0,
      columns: [
        lookup("employees"),
        {
          kind: "formula",
          id: "score",
          label: "Sales potential",
          expression: {
            op: "multiply",
            args: [
              { op: "ref", column: "evidence" },
              { op: "literal", type: "NUMBER", value: "0.5" },
            ],
          },
        },
      ],
    };
    const read = (operationId: string) =>
      preview(admin, { definition: d, rows: [{ id: entity, operationId }] });
    expect((await read(whole.operationId)).rows[0].values).toEqual(["1234", "617"]);
    expect((await read(range.operationId)).rows[0]).toMatchObject({
      values: [null, null],
      issues: [{ issue: "invalid" }, { issue: "invalid" }],
    });
    await prisma.entity.create({
      data: { userId, name: "Also Acme", website: "https://www.acme.test/about" },
    });
    expect((await read(whole.operationId)).rows[0].issues?.[0].issue).toBe("ambiguous");
  });
  it("does not issue a provider request for an empty or unknown receipt", async () => {
    const q = {
      definition: { ...definition(), columns: [lookup("workEmail")] },
      rows: [{ id: first }, { id: second, operationId: uid() }],
    };
    const r = await preview(admin, q);
    expect(r.rows.map((v) => v.issues?.[0].issue)).toEqual(["no_receipt", "unavailable"]);
    expect(await prisma.salesResearchRequest.count({ where: { userId } })).toBe(0);
  });
});
