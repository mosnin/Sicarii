import { randomUUID } from "node:crypto";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { loadWorkspaceAnalytics, workspaceAnalytics } from "@/lib/analytics";
import { reportSnapshot } from "@/lib/analytics/snapshot";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { campaignOutcomes } from "@/lib/sales/outcomes/report";
import { syncMailbox, storeMessage } from "@/lib/outreach/inbox-sync";
import { canStartOutreach, waitingForReplies } from "@/lib/outreach/inbox-readiness";
import { gmailProvider } from "@/lib/outreach/providers/gmail";
import { computePulse } from "@/lib/pulse";
import { getNumbers } from "@/lib/channels/numbers";
import { assembleUsage } from "@/lib/channels/usage";

const uuid = () => randomUUID() as string;
const day = 86_400_000;
const at = new Date(Date.now() - 45 * day);
at.setUTCHours(14, 0, 0, 0);
const date = (n: number) => new Date(+at + day * n);
const iso = (n: number) => date(n).toISOString().slice(0, 10);
const local =
  process.env.SCALAR_LOCAL_FIXTURE === "1" &&
  /^postgresql:\/\/scalar@127\.0\.0\.1:554\d\d\/scalar_test$/.test(process.env.POSTGRES_PRISMA_URL ?? "");

describe.skipIf(!local)("Campaign outcomes on isolated PostgreSQL", () => {
  let userId: string, other: string, mailboxId: string, another: string, campaignId: string, foreign: string;
  const scope = () => ({ userId, actor: "human:" + userId });
  const query = () => ({ from: iso(-1), through: iso(1), campaignId, horizonDays: 7, detail: true });
  const read = (q: Record<string, unknown> = {}) => campaignOutcomes(scope(), { ...query(), ...q });
  beforeEach(async () => {
    const issuer = "https://accounts.example.test";
    vi.stubEnv("ADMETOS_ISSUER", issuer);
    [userId, other, mailboxId, another, campaignId, foreign] = Array.from({ length: 6 }, uuid);
    await prisma.user.createMany({
      data: [userId, other].map((id) => ({ id, clerkId: "outcomes-" + id, email: id + "@example.test" })),
    });
    await prisma.admetosWorkspace.createMany({
      data: [userId, other].map((workspaceId) => ({
        workspaceId,
        issuer,
        orgId: "org_" + uuid().replaceAll("-", ""),
      })),
    });
    await prisma.teamMember.createMany({
      data: [userId, other].map((id) => ({ workspaceId: id, userId: id, role: "admin" })),
    });
    await prisma.mailbox.createMany({
      data: [mailboxId, another].map((id) => ({
        userId,
        id,
        provider: "GMAIL" as const,
        email: id + "@sender.test",
        credentials: "test",
        lastSyncedAt: new Date(),
      })),
    });
    await prisma.salesInboxWindow.create({ data: { mailboxId, since: date(-2), through: date(20) } });
    await prisma.campaign.createMany({
      data: [
        { id: campaignId, userId, name: "Campaign" },
        { id: foreign, userId: other, name: "Unrelated" },
      ],
    });
  });
  afterEach(async () => {
    await prisma.user.deleteMany({ where: { id: { in: [userId, other] } } });
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  async function send(extra: Partial<Prisma.OutboundEmailUncheckedCreateInput> = {}) {
    const id = uuid(),
      contactId = uuid(),
      enrollmentId = uuid();
    const toAddr = extra.toAddr ?? id + "@buyer.test";
    await prisma.contact.create({ data: { id: contactId, userId, email: toAddr } });
    await prisma.campaignEnrollment.create({ data: { id: enrollmentId, userId, contactId, campaignId } });
    return prisma.outboundEmail.create({
      data: {
        id,
        userId,
        contactId,
        enrollmentId,
        campaignId,
        mailboxId,
        step: 0,
        kind: "COLD",
        status: "SENT",
        sentAt: at,
        toAddr,
        subject: "Private subject",
        body: "Private body",
        providerMessageId: "<" + id + "@sender.test>",
        threadId: uuid(),
        ...extra,
      },
    });
  }
  async function reply(
    o: Awaited<ReturnType<typeof send>>,
    extra: Partial<Prisma.MailMessageUncheckedCreateInput> = {},
  ) {
    await prisma.mailMessage.create({
      data: {
        mailboxId: o.mailboxId ?? mailboxId,
        userId,
        contactId: o.contactId,
        fromAddr: o.toAddr.toLowerCase(),
        direction: "INBOUND",
        providerMessageId: "<" + uuid() + "@buyer.test>",
        receivedAt: date(2),
        handledAt: date(3),
        threadId: o.threadId,
        inReplyTo: o.providerMessageId,
        intent: "interested",
        ...extra,
      },
    });
  }
  const scenario = { planned: 50, goal: 8, comparable: true };

  it("separates activity, contact, week boundaries and honest delay from exact attribution", async () => {
    const a = await send();
    await reply(a, { intent: "question", receivedAt: date(0.25) });
    await reply(a);
    await reply(a, { intent: "accepted_offer" });
    const b = await send();
    await reply(b, { intent: "unsubscribe", optOutRule: "explicit" });
    const c = await send();
    await reply(c, { intent: "ooo" });
    await reply(c, { intent: "auto_reply" });
    await reply(c, { receivedAt: date(7) });
    const d = await send();
    await reply(d, { intent: "bounce", fromAddr: "daemon@sender.test", contactId: null });
    await reply(d, { direction: "OUTBOUND" });
    await reply(d, { receivedAt: date(-0.25) });
    await reply(d, { receivedAt: date(80) });
    await reply(d, { mailboxId: another });
    await reply(d, { userId: other });
    await reply(d, { inReplyTo: "<unrelated@buyer.test>" });
    await send({ sentAt: date(40) });
    await send({ sentAt: date(41) });
    await send({ sentAt: date(-3) });
    for (const kind of ["MANUAL", "LEAD_ANSWER", "FOLLOW_UP", "BREAKUP", "REPLY"] as const)
      await send({ kind });
    await send({ step: 1 });
    await send({ status: "MAYBE_SENT" });
    await send({ status: "FAILED" });
    await send({ toAddr: mailboxId + "@sender.test" });
    await send({ enrollmentId: null });
    await send({ sentAt: date(0.5), contactId: b.contactId, enrollmentId: b.enrollmentId });
    const report = await read({ through: iso(40), scenario });
    expect(report).toMatchObject({
      state: "observed",
      observed: 5,
      mature: 4,
      pending: 1,
      replies: 2,
      wins: 2,
      unknown: 0,
      interested: 1,
      optOut: 1,
      evidence: {
        accepted: 8,
        repeats: 1,
        excluded: 2,
        bounces: 1,
        automated: 1,
        delayed: 1,
        underDay: 1,
        underWeek: 2,
        incomplete: 0,
      },
      statistics: { observed: [0.5, 0.5] },
    });
    expect(report.statistics?.forecast?.minimum.mean).toEqual(25);
    expect(report.weeks?.reduce((n, w) => n + w.observed, 0)).toEqual(5);
    expect(JSON.stringify(report)).not.toMatch(/buyer.test|sender.test|Private/);
    expect(await read({ endpoint: "interested" })).toMatchObject({ wins: 1, unknown: 0 });
    expect(await read({ endpoint: "optOut" })).toMatchObject({ wins: 1, unknown: 0 });
    expect(await read({ unit: "company" })).toMatchObject({ observed: 1, evidence: { sameCompany: 3 } });
    expect(await read({ detail: false })).not.toHaveProperty("evidence");
  });

  it("never credits a shared ID, guess from a thread, unfinished classification, untrusted sender or gap", async () => {
    const a = await send();
    await reply(a);
    const duplicate = await send({
      providerMessageId: a.providerMessageId,
      campaignId: null,
      kind: "MANUAL",
    });
    await send({ providerMessageId: "provider-only" });
    await send({ providerMessageId: null });
    await send({ providerMessageId: "<bad..part@sender.test>" });
    await send({ mailboxId: another });
    await send({ mailboxId: null });
    await reply(await send(), { inReplyTo: null });
    await reply(await send(), { inReplyTo: "malformed", threadId: null });
    await reply(await send(), { intent: null, handledAt: null });
    await reply(await send(), { intent: "other" });
    await reply(await send(), { senderDomainVerified: false });
    await reply(await send(), { fromAddr: "wrong@buyer.test" });
    await reply(await send(), { contactId: duplicate.contactId });
    const missing = await read({ scenario });
    expect(missing).toMatchObject({
      state: "unknown",
      unknown: 13,
      mature: 13,
      wins: 0,
      statistics: null,
      evidence: { broken: 4, ambiguous: 1, incomplete: 2, unlinked: 2, threadOnly: 1, uncertain: 5 },
    });
    await send();
    const confirmed = await send();
    await reply(confirmed);
    await reply(confirmed, { inReplyTo: null });
    expect(await read({ scenario })).toMatchObject({
      state: "partial",
      wins: 1,
      mature: 15,
      unknown: 13,
      statistics: { observed: [1 / 15, 14 / 15], forecast: { minimum: {}, maximum: {} } },
    });
    await prisma.salesInboxWindow.deleteMany({ where: { mailboxId } });
    expect(await read({ scenario })).toMatchObject({
      state: "historical",
      wins: 1,
      unknown: 14,
      statistics: null,
    });
  });

  it("requires an exact, single message ID with well formed domain labels", async () => {
    for (const key of [
      "<ok@sender.-test>",
      "<ok@sender-.test>",
      "<ok@s..test>",
      "<ok@-test>",
      "<ok@a> <ok@b>",
    ])
      await reply(await send({ providerMessageId: key }));
    await reply(await send({ providerMessageId: "<valid.Part+alias@inbox-2.sender.test>" }));
    await reply(await send(), { inReplyTo: "<valid@sender.-test>" });
    expect(await read()).toMatchObject({
      state: "partial",
      observed: 7,
      mature: 7,
      wins: 1,
      unknown: 6,
      evidence: { broken: 5, unlinked: 6 },
    });
  });

  it("rejects a revoked principal, wrong project, future window, forged count and unacknowledged forecast", async () => {
    expect(await read()).toMatchObject({ state: "empty", statistics: null });
    const denied = (q: Record<string, unknown>, status = 400) =>
      expect(read(q)).rejects.toMatchObject({ status });
    await denied({ campaignId: foreign }, 404);
    await denied({ mailboxId: uuid() }, 404);
    for (const bad of [
      { from: "2026-02-30" },
      { through: iso(50) },
      { through: iso(-2) },
      { from: iso(-400) },
      { horizonDays: 0 },
      { horizonDays: 91 },
      { wins: 22 },
      { userId: other },
      { scenario: { planned: 10, goal: 1 } },
      { scenario: { ...scenario, planned: 50001 } },
      { scenario: { ...scenario, goal: 100 } },
    ])
      await denied(bad);
    const key = await prisma.apiKey.create({
      data: {
        userId,
        name: "Observer",
        accessProfile: "observer",
        hashedKey: uuid(),
        prefix: "test",
        last4: "fake",
        expiresAt: date(60),
      },
    });
    const actor = "mcp:" + key.id;
    expect(await campaignOutcomes({ userId, actor }, query())).toMatchObject({ state: "empty" });
    await prisma.apiKey.update({
      where: { id: key.id },
      data: { accessProfile: "worker", projectId: uuid() },
    });
    await expect(campaignOutcomes({ userId, actor }, query())).rejects.toMatchObject({ status: 403 });
    await prisma.admetosWorkspace.update({ where: { workspaceId: userId }, data: { endedAt: new Date() } });
    await denied({}, 403);
  });

  it("acknowledges whole pages only, fences concurrent readers and preserves older observation spans", async () => {
    const get = () => prisma.mailbox.findUniqueOrThrow({ where: { id: mailboxId } });
    const initial = await prisma.mailbox.update({
      where: { id: mailboxId },
      data: { syncCursor: "1", syncSince: date(-2), lastSyncedAt: date(20) },
    });
    const poll = vi
      .spyOn(gmailProvider, "fetchSince")
      .mockRejectedValue(new Error("Unexpected poll"))
      .mockResolvedValueOnce({ messages: [], cursor: "2", more: true })
      .mockResolvedValueOnce({ messages: [], cursor: "3", through: date(25) })
      .mockResolvedValueOnce({ messages: [], cursor: "4", reset: true });
    await Promise.all([syncMailbox(initial), syncMailbox(initial)]);
    expect(poll).toHaveBeenCalledTimes(1);
    const half = await get();
    expect(half).toMatchObject({ syncCursor: "2", lastSyncedAt: date(20), syncSince: date(-2) });
    expect(half.syncPendingSince).toBeTruthy();
    expect(canStartOutreach(half, date(20))).toBe(false);
    expect(await waitingForReplies(prisma, userId)).toBe(true);
    await syncMailbox(half);
    const complete = await get();
    expect(complete).toMatchObject({ syncCursor: "3", syncPendingSince: null, lastSyncedAt: date(25) });
    expect(await waitingForReplies(prisma, userId)).toBe(false);
    expect(canStartOutreach(complete, date(25))).toBe(true);
    expect(canStartOutreach(complete, date(26))).toBe(false);
    await syncMailbox(initial);
    expect(poll).toHaveBeenCalledTimes(2);
    await syncMailbox(complete);
    const changed = await get();
    expect(changed.syncCursor).toBe("4");
    expect(+changed.syncSince!).toBeGreaterThan(+date(25));
    const previous = await prisma.salesInboxWindow.findMany({ where: { mailboxId } });
    expect(previous).toEqual([{ mailboxId, since: date(-2), through: date(25) }]);
  });

  it("does not pick a person for a shared address and blocks sending until an inbound message is classified", async () => {
    const addr = "team@buyer.test";
    await prisma.contact.createMany({
      data: [
        { userId, email: addr },
        { userId, email: addr.toUpperCase() },
      ],
    });
    const message = {
      providerMessageId: "<team@host.test>",
      from: addr,
      subject: "Test",
      text: "Test",
      direction: "INBOUND" as const,
      receivedAt: at,
      headers: {},
    };
    const box = { userId, id: mailboxId };
    const first = await storeMessage(box, message);
    expect(await storeMessage(box, message)).toBeNull();
    const saved = await prisma.mailMessage.findUniqueOrThrow({ where: { id: first!.id } });
    expect(saved.contactId).toBeNull();
    expect(await waitingForReplies(prisma, userId)).toBe(true);
    expect(await waitingForReplies(prisma, other)).toBe(false);
    await prisma.mailMessage.update({
      where: { id: saved.id },
      data: { intent: "unsubscribe", handledAt: new Date() },
    });
    expect(await waitingForReplies(prisma, userId)).toBe(false);
  });

  it("sums paid product actions exactly once, including shared Billing and a local meter", async () => {
    const actions = [
      ["linkedin", -3],
      ["web_search", -2],
      ["email", 8],
      ["model_spend_reserve", -300],
      ["plan_change", -1000],
      ["unknown", -77],
    ] as const;
    await prisma.creditLedger.createMany({
      data: actions.map(([action, delta]) => ({ userId, action, delta, balanceAfter: 0, createdAt: at })),
    });
    await prisma.creditLedger.create({
      data: { userId: other, delta: -500, action: "phone", balanceAfter: 0, createdAt: at },
    });
    const { orgId, issuer } = await prisma.admetosWorkspace.findUniqueOrThrow({
      where: { workspaceId: userId },
    });
    const meter = {
      userId,
      surface: "work",
      action: "email",
      orgId,
      issuer,
      ref: "outcomeRef",
      units: 2,
      price: 8,
      ceiling: 16,
      state: "paid",
      expiresAt: date(1),
      createdAt: date(-1),
      updatedAt: at,
    };
    const stamp = (prefix: string) => prefix + "_" + uuid().replaceAll("-", "").slice(0, 24);
    await prisma.salesMeter.createMany({
      data: [
        { ...meter, ledgerId: stamp("led"), holdId: stamp("hld") },
        { ...meter, orgId: null, ledgerId: uuid() },
        { ...meter, orgId: "org_other", ledgerId: stamp("led"), holdId: stamp("hld") },
        { ...meter, issuer: "https://another.test", ledgerId: stamp("led"), holdId: stamp("hld") },
        { ...meter, ledgerId: uuid(), holdId: stamp("hld") },
        { ...meter, ledgerId: stamp("led"), holdId: stamp("hld"), userId: other },
        { ...meter, ledgerId: stamp("led"), holdId: stamp("hld"), state: "capturing" },
        { ...meter, ledgerId: stamp("led"), holdId: stamp("hld"), units: 40 },
        { ...meter, ledgerId: null, holdId: stamp("hld") },
        { ...meter, ledgerId: stamp("led"), holdId: stamp("hld"), action: "model_spend_reserve" },
        { ...meter, ledgerId: stamp("led"), holdId: stamp("hld"), updatedAt: date(1) },
      ],
    });
    const r = await getNumbers(scope(), {
      from: at,
      to: date(1),
      campaignId,
      mailboxId,
      timeZone: "Australia/Sydney",
    });
    expect(await computePulse(userId, date(-1))).toMatchObject({ enriched: 1 });
    expect(r.usage).toEqual({
      scope: "workspace",
      totalCredits: 21,
      byWallet: { local: 5, admetos: 16 },
      byDay: [{ day: iso(1), credits: 21, byAction: { email: 16, linkedin: 3, web_search: 2 } }],
    });
    expect(() =>
      assembleUsage([
        { day: iso(0), action: "phone", wallet: "admetos", credits: BigInt("9007199254740992") },
      ]),
    ).toThrow();
  });
  const periodParams = () => new URLSearchParams({ from: iso(0), to: iso(3), horizonDays: "7" });
  const overview = () => loadWorkspaceAnalytics(scope(), periodParams());
  it("ties every accepted message and repeat to owned evidence in a workspace overview", async () => {
    const first = await send();
    await reply(first, { intent: "question", receivedAt: date(0.1) });
    await reply(first, { intent: "interested", receivedAt: date(2) });
    const second = await send({
      kind: "FOLLOW_UP",
      step: 1,
      toAddr: first.toAddr,
      contactId: first.contactId,
      enrollmentId: first.enrollmentId,
      sentAt: date(1),
    });
    await reply(second, { intent: "unsubscribe", receivedAt: date(2) });
    await send({ providerMessageId: null });
    await send({ providerMessageId: "<conflict@sender.test>" });
    await send({ providerMessageId: "<conflict@sender.test>" });
    const thread = await send();
    await reply(thread, { inReplyTo: null, intent: "question" });
    const automated = await send();
    await reply(automated, { intent: "auto_reply" });
    const outside = await send({ sentAt: date(-1) });
    await reply(outside, { intent: "objection" });
    const report = await overview();
    const metrics = Object.fromEntries(report.metrics.map((m) => [m.id, [m.value, m.previous]]));
    expect(metrics).toMatchObject({
      sent: [7, 1],
      initial: [6, 1],
      replies: [5, 0],
      positive: [1, 0],
      optOut: [1, 0],
    });
    expect(report.cohort).toMatchObject({
      state: "partial",
      accepted: 7,
      eligible: 7,
      mature: 7,
      replies: 2,
      interested: 1,
      optOut: 1,
      unknown: 4,
      possible: { minimum: 2, maximum: 6, denominator: 7 },
      diagnostics: { threadOnly: 1, automated: 1, broken: 1, ambiguous: 2, underDay: 1 },
    });
    expect(report.days).toHaveLength(4);
    expect(report.days[1].sent).toBe(1);
    expect(JSON.stringify(report)).not.toMatch(/@buyer|@sender|Private|operator|mcp:/);
    const compact = await workspaceAnalytics(scope(), { from: iso(0), to: iso(3), horizonDays: 7 });
    expect(compact.metrics).toEqual(metrics);
    expect(compact).not.toHaveProperty("days");
    expect(compact.cohort).not.toHaveProperty("diagnostics");
    expect(JSON.stringify(compact).length).toBeLessThan(1400);
  });

  it("attributes only completed work, settled research and known paid actions", async () => {
    const { orgId } = await prisma.admetosWorkspace.findUniqueOrThrow({ where: { workspaceId: userId } });
    const project = await prisma.salesProject.create({
      data: { userId, name: "Internal", requestKey: uuid() },
    });
    for (const [i, actor] of [
      "human:" + userId,
      "mcp:admetos:agt_synthetic",
      "internal:" + userId,
      "other",
    ].entries()) {
      const recorded = new Date(+at + (i + 1) * 1000);
      await prisma.salesTask.create({
        data: {
          title: "Private",
          projectId: project.id,
          requestKey: uuid(),
          kind: "review",
          createdAt: at,
          updatedAt: recorded,
          state: "done",
          revision: 2,
          receipts: {
            create: [
              { actor: "human:previous", state: "leased", revision: 1 },
              { actor, state: "done", revision: 2 },
            ],
          },
        },
      });
    }
    const row = {
      userId,
      orgId,
      operation: "treg",
      fingerprint: uuid(),
      actorHash: uuid(),
      delegated: true,
      policyVersion: 1,
      ceilingMicros: 1000,
      state: "settled",
      costMicros: 750,
      createdAt: at,
    };
    await prisma.salesResearchRequest.createMany({
      data: [
        { ...row, keyHash: uuid() },
        { ...row, keyHash: uuid(), createdAt: date(-1), delegated: false },
        { ...row, keyHash: uuid(), state: "uncertain" },
        { ...row, keyHash: uuid(), state: "running" },
        { ...row, keyHash: uuid(), orgId: "previous" },
        { ...row, keyHash: uuid(), userId: other },
      ],
    });
    await prisma.creditLedger.createMany({
      data: [
        { userId, action: "web_search", delta: -2, balanceAfter: 0, createdAt: at },
        { userId, action: "phone", delta: -11, balanceAfter: 0, createdAt: date(-1) },
        { userId, action: "plan_change", delta: -100, balanceAfter: 0, createdAt: at },
        { userId: other, action: "phone", delta: -500, balanceAfter: 0, createdAt: at },
      ],
    });
    const result = await overview();
    expect(result.channels).toMatchObject({
      current: { member: 1, internal: 1, mcp: 1, other: 1 },
      medianSeconds: { member: 1, mcp: 2, internal: 3, other: 4 },
    });
    expect(result.spend).toEqual({
      credits: { local: 2, admetos: 0 },
      previousCredits: { local: 11, admetos: 0 },
      research: { requests: 1, micros: 750, delegatedMicros: 750, delegatedRequests: 1 },
      previousResearch: { requests: 1, micros: 750, delegatedMicros: 0, delegatedRequests: 0 },
    });
    expect(result.metrics.find((v) => v.id === "completed")).toMatchObject({ value: 4, previous: 0 });
    const report = await workspaceAnalytics(scope(), {
      from: iso(0),
      to: iso(3),
      horizonDays: 7,
      detail: true,
    });
    expect(report.spend).toEqual(result.spend);
    await prisma.salesResearchRequest.updateMany({ where: { userId }, data: { costMicros: 1001 } });
    await expect(overview()).rejects.toMatchObject({ status: 503 });
  });

  it("keeps one snapshot while records change and rechecks scope on a new read", async () => {
    const now = await reportSnapshot(scope(), "sales_analytics", async (s) => {
      const readCount = async () =>
        (
          await s.query<{ n: number }>(
            Prisma.sql`SELECT count(*)::int AS n FROM contacts WHERE "userId"=${userId}`,
          )
        )[0].n;
      expect(await readCount()).toBe(0);
      await send();
      expect(await readCount()).toBe(0);
      const settings = await s.query<{ timeout: string; isolation: string }>(
        Prisma.sql`SELECT current_setting('statement_timeout') AS timeout,current_setting('transaction_isolation') AS isolation`,
      );
      expect(settings[0].timeout).not.toBe("0");
      expect(settings[0].isolation).toBe("repeatable read");
      return s.now;
    });
    expect(+now).toBeLessThanOrEqual(Date.now() + 2000);
    expect((await overview()).cohort.accepted).toBe(1);
    const filter = { from: at, to: date(1) };
    await expect(getNumbers(scope(), { ...filter, campaignId: foreign })).rejects.toMatchObject({
      status: 404,
    });
    await prisma.teamMember.deleteMany({ where: { userId } });
    await expect(getNumbers(scope(), filter)).rejects.toMatchObject({ status: 403 });
    await expect(overview()).rejects.toMatchObject({ status: 403 });
  });

  it("keeps simultaneous campaign, inbox and time filters and avoids multiplying repeated replies", async () => {
    const o = await send();
    await reply(o, { intent: "question" });
    await reply(o);
    await send({ mailboxId: another });
    const f = { from: at, to: date(4), mailboxId, campaignId };
    const r = await getNumbers(scope(), f);
    expect(r.totals).toMatchObject({ emailed: 1, replied: 2 });
    expect(r.byCampaign).toEqual([expect.objectContaining({ id: campaignId, emailed: 1, replied: 1 })]);
    expect(r.byMailbox).toEqual([expect.objectContaining({ id: mailboxId, emailed: 1, replied: 2 })]);
    expect(r.moreCampaigns || r.moreMailboxes).toBe(false);
  });
});
