import { it, expect, describe, beforeEach, afterEach, vi } from "vitest";
import { sendOutreach } from "@/inngest/outreach-send";
import { syncOutreachInboxes } from "@/inngest/outreach-inbox";
import { writeCampaignDrafts } from "@/inngest/outreach-campaigns";
import { MAIL_KEYS, type Span } from "@/lib/admetos/span-wire";

type Step = { run: (name: string, run: () => Promise<unknown>) => Promise<unknown> };
type Job = (context: { step: Step }) => Promise<unknown>;
const harness = vi.hoisted(() => ({
  handlers: new Map<string, Job>(),
  spans: [] as Span[],
  recovery: vi.fn(),
  plan: vi.fn(),
  review: vi.fn(),
  deliver: vi.fn(),
  keys: vi.fn(),
  draft: vi.fn(),
  replies: vi.fn(),
  sync: vi.fn(),
}));

vi.mock("@/lib/inngest", () => ({
  inngest: {
    createFunction: (
      {
        id,
        singleton,
        concurrency,
        triggers,
      }: {
        id: string;
        singleton?: { mode: string };
        concurrency: { limit: number };
        triggers: { cron: string }[];
      },
      handler: Job,
    ) => {
      if (!triggers[0].cron) throw Error("Missing schedule");
      if (id === "outreach-send") {
        if (
          singleton?.mode !== "skip" ||
          concurrency.limit !== Number(process.env.SCALAR_DELIVERY_LANES || 1)
        )
          throw Error("Missing delivery controls");
      } else if (concurrency.limit !== 1) throw Error("Missing scheduled job controls");
      harness.handlers.set(id, handler);
      return id;
    },
  },
}));
vi.mock("@/lib/admetos/trace-export", () => ({
  recorder: () => ({ add: (s: Span) => harness.spans.push(s) }),
  exportAfterResponse: async () => {},
}));
vi.mock("@/lib/sales/graph", () => ({ syncGraph: vi.fn() }));
vi.mock("@/lib/outreach/secret-box", () => ({ isSecretBoxConfigured: harness.keys }));
vi.mock("@/lib/outreach/rotation", () => ({ planDelivery: harness.plan }));
vi.mock("@/lib/outreach/sender", () => ({ recoverMail: harness.recovery, deliverDue: harness.deliver }));
vi.mock("@/lib/outreach/review-due", () => ({ reviewDue: harness.review }));
vi.mock("@/lib/outreach/inbox-sync", () => ({ retryInbound: harness.replies, syncDueInboxes: harness.sync }));
vi.mock("@/lib/outreach/campaign-scheduler", () => ({ runCampaignScheduler: harness.draft }));

function runJob(id: unknown) {
  const fn = harness.handlers.get(String(id))!;
  const cached = new Map<string, unknown>();
  const step: Step = {
    async run(name, run) {
      if (!cached.has(name)) cached.set(name, JSON.parse(JSON.stringify(await run())));
      return cached.get(name);
    },
  };
  return { attempt: () => fn({ step }), cached };
}
function counters(queue: string) {
  const span = harness.spans.find((s) => s.name === "scalar.outreach." + queue);
  expect(span).toBeTruthy();
  return MAIL_KEYS.map((k) => {
    const value = span!.attributes.find((a) => a.key === k)?.value;
    return value && "intValue" in value ? Number(value.intValue) : null;
  });
}
beforeEach(() => {
  vi.stubEnv("OTEL_TRACES_SAMPLER_ARG", "1");
  vi.stubEnv("SCALAR_DELIVERY_LANES", "1");
  harness.plan.mockResolvedValue({ count: 1, active: [0] });
  harness.spans.length = 0;
  harness.recovery.mockResolvedValue({ recovered: 4, claims: { returned: 1, uncertain: 3 } });
  harness.keys.mockReturnValue(true);
  harness.review.mockResolvedValue({ autoApproved: 7, autoHeld: 3, errors: 1, interrupted: false });
  harness.deliver.mockResolvedValue({
    outcomes: { sent: 3, held: 1, failed: 2, maybe_sent: 1, waiting: 4, skipped: 2 },
    errors: 2,
    tenants: 9,
    pausedTenants: 1,
    interrupted: true,
  });
  harness.replies.mockResolvedValue({ attempts: 12, handled: 8, failed: 1, interrupted: false });
  harness.sync.mockResolvedValue({
    attempts: 3,
    read: 2,
    handled: 5,
    failed: 1,
    stored: 30,
    interrupted: true,
  });
});
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

describe("mail worker checkpoints and queue counters", () => {
  it("reconciles previous sends and stored replies even when mailbox credentials are unavailable", async () => {
    harness.keys.mockReturnValue(false);
    const send = runJob(sendOutreach),
      inbox = runJob(syncOutreachInboxes);
    expect(await send.attempt()).toMatchObject({ recovered: 4, skipped: expect.any(String) });
    expect(await inbox.attempt()).toMatchObject({ replies: { handled: 8 }, skipped: expect.any(String) });
    expect([...send.cached.keys()]).toEqual(["recover"]);
    expect([...inbox.cached.keys()]).toEqual(["replies"]);
    for (const fn of [harness.review, harness.deliver, harness.sync]) expect(fn).not.toHaveBeenCalled();
    expect(counters("replies")).toEqual([12, 8, 0, 1, 0]);
  });
  it("resumes at the failed step without replaying approval or recovery", async () => {
    harness.deliver.mockRejectedValueOnce(Error("provider unavailable"));
    const send = runJob(sendOutreach);
    await expect(send.attempt()).rejects.toThrow("provider unavailable");
    expect([...send.cached.keys()]).toEqual(["recover", "review", "delivery-plan"]);
    expect(counters("policy")).toEqual([10, 7, 3, 1, 0]);
    expect(harness.spans.at(-1)?.status.code).toBe(2);
    harness.spans.length = 0;
    expect(await send.attempt()).toMatchObject({
      recovered: 4,
      autoApproved: 7,
      autoHeld: 3,
      outcomes: { sent: 3 },
    });
    expect(counters("drain")).toEqual([13, 3, 4, 2, 1]);
    expect(harness.recovery).toHaveBeenCalledOnce();
    expect(harness.review).toHaveBeenCalledOnce();
    expect(harness.deliver).toHaveBeenCalledTimes(2);
    expect([...send.cached.keys()]).toEqual(["recover", "review", "delivery-plan", "deliver"]);
  });
  it("keeps mailbox counts separate from the messages they returned", async () => {
    const inbox = runJob(syncOutreachInboxes);
    expect(await inbox.attempt()).toMatchObject({ stored: 30, handled: 13, replies: { handled: 8 } });
    expect([...inbox.cached.keys()]).toEqual(["replies", "inboxes"]);
    expect(counters("inbox")).toEqual([3, 2, 0, 1, 1]);
    expect(counters("replies")).toEqual([12, 8, 0, 1, 0]);
  });
  it("refuses a changed plan during replay without touching a provider", async () => {
    const run = runJob(sendOutreach);
    harness.deliver.mockRejectedValueOnce(Error("unavailable"));
    await expect(run.attempt()).rejects.toThrow("unavailable");
    vi.stubEnv("SCALAR_DELIVERY_LANES", "8");
    await expect(run.attempt()).rejects.toThrow(/SCALAR_DELIVERY_LANES/);
    expect(harness.deliver).toHaveBeenCalledOnce();
    expect(harness.recovery).toHaveBeenCalledOnce();
  });
  it("keeps workspace IDs out of draft reports and skips unconfigured generation", async () => {
    vi.stubEnv("OPENAI_API_KEY", undefined);
    const run = runJob(writeCampaignDrafts);
    expect(await run.attempt()).toMatchObject({ skipped: expect.any(String) });
    expect(harness.draft).not.toHaveBeenCalled();
    vi.stubEnv("OPENAI_API_KEY", "synthetic");
    harness.draft.mockResolvedValue({
      scanned: 25,
      written: 15,
      completed: 4,
      stopped: 2,
      unusable: 1,
      errors: 0,
      interrupted: true,
      tenantsCapped: ["fixture-owner"],
    });
    const result = await run.attempt();
    expect(result).toMatchObject({ capped: 1 });
    expect(counters("drafting")).toEqual([25, 19, 3, 0, 1]);
    expect(JSON.stringify([result, harness.spans])).not.toContain("fixture-owner");
  });
});

describe("delivery steps with a separate registration", () => {
  it("keeps a fixed active partition set and retries only an incomplete sibling", async () => {
    vi.stubEnv("SCALAR_DELIVERY_LANES", "8");
    vi.resetModules();
    const reg = await import("@/inngest/outreach-send");
    const run = runJob(reg.sendOutreach);
    harness.plan.mockResolvedValue({ count: 8, active: [0, 3, 7] });
    const good = {
      tenants: 4,
      resumed: 2,
      pausedTenants: 1,
      errors: 0,
      interrupted: false,
      outcomes: { sent: 2, failed: 0, maybe_sent: 0, held: 1, waiting: 0, skipped: 1 },
    };
    const calls: number[] = [];
    let failed = false;
    harness.deliver.mockImplementation(async (_options, lane: { count: number; index: number }) => {
      calls.push(lane.index);
      if (lane.index === 3 && !failed) {
        failed = true;
        throw Error("temporary");
      }
      return { ...good, interrupted: lane.index === 7 };
    });
    await expect(run.attempt()).rejects.toThrow("temporary");
    await vi.waitFor(() => expect(run.cached.has("deliver-8-7")).toBe(true));
    expect(run.cached.has("deliver-8-3")).toBe(false);
    expect(await run.attempt()).toMatchObject({
      lanes: 8,
      active: 3,
      exhausted: 1,
      interrupted: true,
      tenants: 12,
      resumed: 6,
      pausedTenants: 3,
      errors: 0,
      outcomes: { sent: 6, held: 3, skipped: 3 },
    });
    expect(harness.plan).toHaveBeenCalledExactlyOnceWith(8);
    expect(calls).toEqual([0, 3, 7, 3]);
    const empty = runJob(reg.sendOutreach);
    harness.plan.mockResolvedValue({ count: 8, active: [] });
    expect(await empty.attempt()).toMatchObject({
      lanes: 8,
      active: 0,
      exhausted: 0,
      tenants: 0,
      outcomes: { sent: 0 },
    });
    expect(calls).toHaveLength(4);
    vi.stubEnv("SCALAR_DELIVERY_LANES", "1");
    vi.resetModules();
    await import("@/inngest/outreach-send");
  });
});
