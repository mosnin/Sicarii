// Shared by the application and the dedicated Cloudflare receiver. ADR 0029.
// Do not derive a label, path or attribute from a record or caller text.
import app from "../../../public/.well-known/admetos-app.json";

export const TRACE_BATCH = 128;
export const TRACE_QUEUE = 2048;
export { AUDIENCE, INGEST } from "../deployment";
export const APP = { key: "admetos.app", value: { stringValue: "scalar" } } as const;
export const SCOPE = { name: "scalar.sales" } as const;
export const RESOURCE = {
  attributes: [
    { key: "service.name", value: { stringValue: "scalar" } },
    { key: "service.namespace", value: { stringValue: "admetos" } },
  ],
} as const;
export const OPERATIONS = new Set([
  "scalar.health",
  "scalar.mcp.request",
  "scalar.session.logout",
  "scalar.oauth.consent",
  "scalar.oauth.token",
  "scalar.oauth.revoke",
  "scalar.oauth.connections",
  "scalar.oauth.disconnect",
  "scalar.events.check",
  "scalar.service.checks",
  "scalar.knowledge.read",
  "scalar.knowledge.change",
  "scalar.knowledge.verify",
  "scalar.campaign.review",
  "scalar.campaign.read",
  "scalar.campaign.create",
  "scalar.campaign.edit",
  "scalar.campaign.archive",
  "scalar.campaign.enroll",
  "scalar.campaign.remove",
  "scalar.campaign.retry",
  "scalar.campaign.write",
  "scalar.sdr.read",
  "scalar.sdr.change",
  "scalar.sdr.simulate",
  "scalar.events.glove",
  "scalar.session.login",
  "scalar.session.switch",
  "scalar.events.receive",
  "scalar.events.publish",
  "scalar.events.drain",
  "scalar.graph.sync",
  "scalar.research.reconcile",
  "scalar.research.step",
  "scalar.research.schedule",
  "scalar.sales.research_plans",
  "scalar.sales.propose_research_plan",
  "scalar.sales.pause_research_plan",
  "scalar.sales.approve_research_plan",
  "scalar.sales.close_research_plan",
  "scalar.outreach.review",
  "scalar.outreach.edit",
  "scalar.outreach.approve_batch",
  "scalar.outreach.decide",
  "scalar.outreach.autopilot",
  "scalar.outreach.switch",
  "scalar.outreach.history",
  "scalar.outreach.recovery",
  "scalar.outreach.policy",
  "scalar.outreach.drafting",
  "scalar.outreach.inbox",
  "scalar.outreach.replies",
  "scalar.outreach.drain",
  "scalar.outreach.reply",
  "scalar.fleet.sweep",
  "scalar.agent.turn",
  "scalar.sales.report_options",
  "scalar.sales.activity",
  "scalar.sales.analytics",
  "scalar.sales.campaign_outcomes",
  "scalar.crm.workbook_plan",
  "scalar.crm.workbook_queue",
  "scalar.crm.workbook_list",
  "scalar.crm.workbook_versions",
  "scalar.crm.workbook_runs",
  "scalar.crm.workbook_preview",
  "scalar.crm.workbook_save",
  "scalar.crm.workbook_archive",
  "scalar.crm.workbook_capture",
  "scalar.crm.workbook_apply",
  "scalar.crm.fields",
  "scalar.crm.definition",
  "scalar.crm.values",
  "scalar.crm.history",
  "scalar.crm.query",
  "scalar.crm.views",
  "scalar.crm.create_field",
  "scalar.crm.revise_field",
  "scalar.crm.archive_field",
  "scalar.crm.set",
  "scalar.crm.save_view",
  "scalar.crm.remove_view",
  "scalar.crm.preview",
  "scalar.crm.import",
  "scalar.sales.read",
  "scalar.sales.operations",
  "scalar.sales.history",
  "scalar.sales.plan",
  "scalar.sales.task",
  "scalar.sales.sources",
  "scalar.sales.research",
  "scalar.sales.domains",
  "scalar.sales.mailbox_history",
  "scalar.sales.registration",
  "scalar.sales.dns",
  "scalar.sales.withdraw_mailbox",
  "scalar.sales.reconcile_mailbox",
  "scalar.sales.matches",
  "scalar.sales.create",
  "scalar.sales.batch",
  "scalar.sales.claim",
  "scalar.sales.finish",
  "scalar.sales.report",
  "scalar.sales.renew",
  "scalar.sales.request",
  "scalar.sales.publish",
  "scalar.sales.revoke",
  "scalar.sales.configure",
  "scalar.sales.graph",
  "scalar.sales.release",
  "scalar.sales.quote",
  "scalar.sales.buy",
  "scalar.sales.approve",
  "scalar.sales.provision",
  "scalar.sales.prospects",
  "scalar.sales.accounts",
  "scalar.sales.addresses",
  "scalar.sales.run_research",
  "scalar.sales.apply_research",
  "scalar.sales.save_company",
  "scalar.sales.limits",
  "scalar.sales.reconcile",
  "scalar.sales.accept",
  "scalar.integrations.accounts",
  "scalar.integrations.events",
  "scalar.integrations.research",
  "scalar.integrations.billing",
  "scalar.wallet.reserve",
  "scalar.wallet.capture",
  "scalar.wallet.release",
  "scalar.wallet.sweep",
  "scalar.wallet.read",
  "scalar.wallet.transfer",
  "scalar.wallet.reconcile",
  "scalar.wallet.fund",
  "scalar.integrations.glove",
  "scalar.integrations.treg",
  "scalar.integrations.mail",
  "scalar.integrations.registrar",
  ...app.mcp.tools.flatMap(({ name }) => ["scalar.mcp." + name, "scalar.agent." + name]),
]);
export const ERRORS = [
  "denied",
  "missing",
  "invalid",
  "conflict",
  "throttled",
  "unavailable",
  "deadline",
  "exception",
  "tool_error",
] as const;
export type TraceError = (typeof ERRORS)[number];

// Aggregate counters are valid only on the queue drain spans. Keep this
// ordered list stable: doubles 5 through 9 in Analytics Engine.
export const MAIL_RUNS = [
  "scalar.outreach.recovery",
  "scalar.outreach.history",
  "scalar.outreach.policy",
  "scalar.outreach.drain",
  "scalar.outreach.drafting",
  "scalar.outreach.replies",
  "scalar.outreach.inbox",
] as const;
export type MailRun = (typeof MAIL_RUNS)[number];
export const MAIL_KEYS = [
  "scalar.queue.checked",
  "scalar.queue.completed",
  "scalar.queue.flagged",
  "scalar.queue.errors",
  "scalar.queue.interrupted",
] as const;
export type MailCounter = (typeof MAIL_KEYS)[number];
export function validCounters(values: readonly number[]) {
  return (
    values.length === MAIL_KEYS.length &&
    values.every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 9999999) &&
    values[1] + values[2] <= values[0] &&
    values[4] <= 1
  );
}

export type Span = {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: 1 | 2 | 3 | 4 | 5;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: (
    | typeof APP
    | { key: "http.response.status_code"; value: { intValue: string } }
    | { key: "error.type"; value: { stringValue: TraceError } }
    | { key: MailCounter; value: { intValue: string } }
  )[];
  status: { code: 1 | 2 };
};

export function packet(spans: readonly Span[]) {
  return { resourceSpans: [{ resource: RESOURCE, scopeSpans: [{ scope: SCOPE, spans }] }] };
}
