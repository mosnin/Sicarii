import { z } from "zod";
import { expected } from "./knowledge";
import { isValidZone, isInsideWindow, nextOpening } from "./outreach/send-window";
import { bounds, validate, type Spec } from "./sales/plans/spec";

const text = (n: number) =>
  z
    .string()
    .trim()
    .max(n)
    .regex(/^[^\p{Cc}\u202a-\u202e\u2066-\u2069]*$/u);
const unique = <T>(v: T[]) => v.length === new Set(v).size;
const ids = (n: number) => z.array(z.uuid()).max(n).refine(unique, "Remove duplicate selections.");
export const aiSdrConfigSchema = z
  .object({
    name: text(80).pipe(z.string().min(2)),
    state: z.enum(["DRAFT", "ARCHIVED"]),
    reviewRequired: z.literal(true),
    knowledgeRevision: expected,
    sourceIds: ids(5),
    mailboxIds: ids(32),
    timezone: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^[A-Za-z][a-zA-Z0-9_+./-]*$/)
      .refine(isValidZone, "Choose an IANA time zone."),
    startHour: z.number().int().min(0).max(23),
    endHour: z.number().int().min(1).max(24),
    sendDays: z.array(z.number().int().min(0).max(6)).min(1).max(7).refine(unique, "Choose each day once."),
    dailySendLimit: z.number().int().min(0).max(500),
    dailyDiscoveryLimit: z.number().int().min(0).max(60),
    domain: text(253).toLowerCase(),
    industry: text(100),
    country: text(2)
      .toUpperCase()
      .regex(/^([A-Z]{2})?$/),
    accounts: z.number().int().min(1).max(10),
    title: text(100),
    people: z.number().int().min(0).max(5),
    enrich: z.boolean(),
    cadence: z.enum(["once", "daily", "weekly"]),
    runs: z.number().int().min(1).max(30),
    maxCallMicros: z.number().int().min(1).max(250000),
    maxRunMicros: z.number().int().min(1).max(20000000),
  })
  .strict()
  .superRefine((q, ctx) => {
    function invalid(path: keyof typeof q, message: string) {
      ctx.addIssue({ code: "custom", message, path: [path] });
    }
    if (q.startHour >= q.endHour) invalid("endHour", "End the window after it starts.");
    if (q.maxCallMicros > q.maxRunMicros) invalid("maxRunMicros", "Allow at least one call per run.");
    if ((q.runs === 1) !== (q.cadence === "once") || (q.cadence === "weekly" && q.runs > 13))
      invalid("runs", "Use one run, 2 to 30 daily runs or 2 to 13 weekly runs.");
    if (q.domain && (q.industry || q.country || q.accounts !== 1))
      invalid("domain", "Choose one domain or an industry.");
    if (!q.people && (q.title || q.enrich))
      invalid("people", "Choose people before adding a role or enrichment.");
  });
export type AiSdrConfig = z.infer<typeof aiSdrConfigSchema>;
export function defaultAiSdrConfig(): AiSdrConfig {
  return {
    name: "Sales development",
    state: "DRAFT",
    reviewRequired: true,
    knowledgeRevision: 0,
    sourceIds: [],
    mailboxIds: [],
    timezone: "America/New_York",
    startHour: 9,
    endHour: 17,
    sendDays: [1, 2, 3, 4, 5],
    dailySendLimit: 5,
    dailyDiscoveryLimit: 10,
    domain: "",
    industry: "",
    country: "",
    accounts: 3,
    title: "",
    people: 0,
    enrich: false,
    cadence: "once",
    runs: 1,
    maxCallMicros: 1000,
    maxRunMicros: 5000,
  };
}
export function researchTerms(q: AiSdrConfig): Spec {
  return validate({
    name: q.name,
    ...(q.domain ? { domain: q.domain } : { industry: q.industry, ...(q.country && { country: q.country }) }),
    accounts: q.accounts,
    ...(q.title && { title: q.title }),
    people: q.people,
    enrich: q.enrich,
    cadence: q.cadence,
    runs: q.runs,
    maxCallMicros: q.maxCallMicros,
    maxRunMicros: q.maxRunMicros,
  });
}
export type Sender = {
  id: string;
  email: string;
  cap: number;
  used: number;
  room: number;
  issue: string | null;
};
export type Conditions = {
  knowledgeRevision: number;
  currentSources: string[];
  hasBrief: boolean;
  senders: Sender[];
  paused: boolean;
  pending: boolean;
  hasFooter: boolean;
  workspaceRoom: number;
  window: { sendWindowDays: number[]; sendWindowStart: number; sendWindowEnd: number };
  connected: boolean;
  agentAccess: boolean;
  allowance: number;
  checkedAt: string;
};
export function deliveryWindow(q: AiSdrConfig, policy: Conditions["window"], at: Date) {
  const window = {
    sendWindowDays: q.sendDays.filter((day) => policy.sendWindowDays.includes(day)),
    sendWindowStart: Math.max(q.startHour, policy.sendWindowStart),
    sendWindowEnd: Math.min(q.endHour, policy.sendWindowEnd),
  };
  const opens = nextOpening(at, q.timezone, window);
  return { ...window, open: isInsideWindow(at, q.timezone, window), next: opens?.toISOString() ?? null };
}

export function aiSdrReadiness(q: AiSdrConfig, env: Conditions) {
  let spec: Spec | undefined;
  try {
    spec = researchTerms(q);
  } catch {
    /* incomplete drafts are expected */
  }
  const records = q.accounts * (1 + q.people);
  const current =
    q.knowledgeRevision === env.knowledgeRevision &&
    q.sourceIds.every((id) => env.currentSources.includes(id));
  const mailboxes = q.mailboxIds.map((id) => env.senders.find((m) => m.id === id));
  const enabled = mailboxes.filter((b) => b && !b.issue).length;
  const window = deliveryWindow(q, env.window, new Date(env.checkedAt));
  const room =
    env.paused || env.pending || !env.hasFooter || !window.next
      ? 0
      : Math.min(
          env.workspaceRoom,
          mailboxes.reduce((n, b) => n + (b?.issue ? 0 : (b?.room ?? 0)), 0),
          q.dailySendLimit,
        );
  const checks = [
    { key: "target", label: "Complete Treg target", ok: !!spec },
    { key: "discovery", label: "Discovery limit covers one run", ok: records <= q.dailyDiscoveryLimit },
    { key: "current", label: "Current knowledge revision", ok: current },
    { key: "brief", label: "Product and buyer described", ok: env.hasBrief },
    { key: "sources", label: "Approved statement selected", ok: current && q.sourceIds.length > 0 },
    { key: "senders", label: "Selected senders ready", ok: enabled > 0 && enabled === q.mailboxIds.length },
    {
      key: "delivery",
      label: "Sending enabled, replies processed and footer provided",
      ok: !env.paused && !env.pending && env.hasFooter,
    },
    {
      key: "capacity",
      label: "Shared daily room for the target",
      ok: q.dailySendLimit > 0 && room >= q.dailySendLimit,
    },
    { key: "window", label: "Overlapping office hours", ok: !!window.next },
    {
      key: "budget",
      label: "Research connected and one call within policy",
      ok: env.connected && env.agentAccess && env.allowance >= q.maxCallMicros,
    },
  ];
  return {
    checks,
    records,
    room,
    window,
    cost: spec ? bounds(spec) : null,
    autonomousReady: false as const,
    canPropose: !!spec && current && records <= q.dailyDiscoveryLimit && q.state === "DRAFT",
    ready: checks.every((v) => v.ok) && q.state === "DRAFT",
  };
}

export const setupQuery = z
  .object({
    id: z.uuid().optional(),
    before: z.uuid().optional(),
    archived: z.boolean().optional(),
    take: z.number().int().min(1).max(20).optional(),
    senderSearch: text(100).optional(),
    sourceSearch: text(100).optional(),
    previewSources: ids(5).optional(),
    previewSenders: ids(32).optional(),
  })
  .strict();
export type SetupQuery = z.infer<typeof setupQuery>;
export const setupVersion = z.object({ id: z.uuid(), revision: expected.min(1) }).strict();
export const setupSelection = z
  .object({
    setups: z
      .array(setupVersion)
      .min(1)
      .max(64)
      .refine((rows) => unique(rows.map((v) => v.id))),
  })
  .strict();
export const setupEdit = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), key: z.uuid(), config: aiSdrConfigSchema }).strict(),
  setupVersion.extend({ action: z.literal("save"), key: z.uuid(), config: aiSdrConfigSchema }).strict(),
  setupVersion.extend({ action: z.literal("propose"), key: z.uuid() }).strict(),
  setupVersion.extend({ action: z.literal("archive"), key: z.uuid() }).strict(),
  setupVersion.extend({ action: z.literal("restore"), key: z.uuid() }).strict(),
]);
export type SetupEdit = z.infer<typeof setupEdit>;
