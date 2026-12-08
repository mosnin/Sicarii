// Types for index.js, the vendored Admetos conformance kit (see the header of
// index.js for its source and commit). Written by hand from the kit's
// src/index.ts, src/bus.ts, src/check.ts, src/issuer.ts and src/outbound.ts at that commit;
// manifests and envelopes are `unknown` or loose records here because the
// kit's zod contracts are bundled into index.js rather than exported.
// tests/admetos-conformance.test.ts checks the runtime exports against this list.

export type MemberRole = "owner" | "admin" | "member";

/** Who a token authenticated the caller as: a person, an agent, or nobody (refused). */
export type Principal = "person" | "agent" | null;

/** Which events sent during `react` and `publish` are the work under test. `trigger` is undefined for `publish`. */
export type Attribution = (event: Envelope, trigger: Envelope | undefined) => boolean;

export interface OrgClaim {
  id: string;
  slug: string;
  name: string;
  role: string;
}

export interface SeededMember {
  org: string;
  userId: string;
  role: MemberRole;
  /** `${givenName} ${familyName}`, as the ID token's `name` carries it. */
  name: string;
  givenName: string;
  familyName: string;
  email: string;
}

export interface FakePlatform {
  fetch: typeof fetch;
  eventsUrl: string;
  issuer: string;
}

export interface AppUnderTest {
  manifest: unknown;
  acceptsToken?: (token: string) => Promise<boolean>;
  acceptsPersonToken?: (token: string) => Promise<boolean>;
  acceptsAgentToken?: (token: string) => Promise<boolean | Principal>;
  requiredScopes?: string[];
  requiredAgentScopes?: string[];
  receiveWebhook?: (body: string, headers: Record<string, string>) => Promise<number>;
  receiveLogout?: (logoutToken: string) => Promise<number>;
  webhookSecret?: string | ((event: Envelope) => string | undefined | Promise<string | undefined>);
  objectEvents?: () => Promise<unknown[]>;
  snapshot?: () => Promise<unknown>;
  bookkeeping?: string[];
  inboundEvent?: () => Promise<unknown>;
  undoInbound?: (event: Envelope) => Promise<void>;
  ordering?: { events(key: string): Promise<unknown[]>; state(subject: string): Promise<unknown> };
  members?: {
    seed(member: SeededMember): Promise<void>;
    role(org: string, userId: string): Promise<MemberRole | null>;
    workRecords(org: string): Promise<number>;
  };
  react?: (body: string, headers: Record<string, string>, platform: FakePlatform) => Promise<unknown>;
  publish?: (platform: FakePlatform) => Promise<unknown>;
  attribute?: Attribution;
  mcpTools?: () => Promise<unknown>;
  spendingTools?: string[];
  notApplicable?: Record<string, string>;
}

export interface CheckResult {
  id: string;
  ok: boolean;
  detail?: string;
  /** Set when the rule did not run because it does not apply: the reason. `ok` is true. */
  notApplicable?: string;
}

export interface MockIssuer {
  issuer: string;
  publicJwks: { keys: Record<string, unknown>[] };
  accessToken(opts: {
    audience: string;
    clientId?: string;
    sub?: string;
    scope?: string;
    org?: OrgClaim | null;
    act?: { sub: string };
    expiresIn?: string | number;
    issuer?: string;
    typ?: string;
  }): Promise<string>;
  logoutToken(opts: { audience: string; sid?: string; sub?: string }): Promise<string>;
  agentToken(opts: { audience: string; scope?: string; agent?: { id: string; name: string }; expiresIn?: string | number }): Promise<string>;
}

/** An event envelope as the kit reads it; only the attributes these types name. */
export type Envelope = Record<string, unknown> & { id: string; type: string; orgid: string; idempotencykey?: string; traceparent?: string };

export interface RecordedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

export interface IssuedToken {
  grantType: string;
  clientId: string;
  org: string | null;
  resource: string;
  scope: string;
  accessToken: string;
}

export interface FakeSubscription {
  id: string;
  filter: string;
  endpoint: string;
  createdAt: number;
  org: string | null;
}

export interface RecordingBus {
  fetch: typeof fetch;
  eventsUrl: string;
  requests: RecordedRequest[];
  sent: { attempt: number; status: number; event: unknown; request: number }[];
  stored: Envelope[];
  refusals: string[];
  tokens: IssuedToken[];
  subscriptions: FakeSubscription[];
  secrets: Record<string, string>;
  secretFor(event: { type: string; orgid: string }): string | undefined;
  failNext(n: number): void;
  reactionProblems(trigger: Envelope, since?: number, only?: readonly RecordingBus["sent"][number][]): string[];
}

export declare const TEST_ORG: OrgClaim;
export declare const TEST_AGENT: { id: string; name: string };
export declare const OTHER_ORG_ID: string;
export declare const SIGNATURE_WINDOW_SECONDS: number;
export declare const DELIVERY_TRACEPARENT: string;
export declare const ENVELOPE_TRACEPARENT: string;
export declare const FAKE_TOKEN_TTL_SECONDS: number;
export declare const RULE_IDS: readonly string[];
export declare const TOKEN_RULES: readonly ["token.valid-accepted", "token.expired-refused", "token.wrong-audience-refused", "token.wrong-issuer-refused", "token.missing-org-refused", "token.id-token-refused", "token.unsigned-refused", "token.missing-scope-refused", "token.agent-refused-for-people", "mcp.gateway-token-refused"];
export declare const AGENT_TOKEN_RULES: readonly ["token.agent-valid-accepted", "token.agent-missing-scope-refused", "token.agent-person-token-refused"];
export declare const SIGNATURE_RULES: readonly ["webhook.signed-accepted", "webhook.unsigned-refused", "webhook.tampered-refused", "webhook.stale-refused", "webhook.bad-signature-refused", "webhook.replay-outside-window-refused"];
export declare const LIFECYCLE_RULES: readonly ["lifecycle.member-removed-ends-access", "lifecycle.role-change-never-widens", "lifecycle.person-erased-replaces-names", "lifecycle.cross-org-ignored"];
export declare const REACTION_RULES: readonly ["events.idempotency-key-stable", "events.cause-carried", "events.hop-not-lowered", "trace.outbound-traceparent", "trace.inbound-continued"];
export declare const POLICY_RULES: readonly ["policy.tools-declared", "policy.irreversible-declared", "policy.spend-declared"];
/** The named rule groups: `notApplicable` takes a group's name in place of its rules, with one reason for all of them. */
export declare const RULE_GROUPS: {
  readonly TOKEN_RULES: typeof TOKEN_RULES;
  readonly AGENT_TOKEN_RULES: typeof AGENT_TOKEN_RULES;
  readonly SIGNATURE_RULES: typeof SIGNATURE_RULES;
  readonly LIFECYCLE_RULES: typeof LIFECYCLE_RULES;
  readonly REACTION_RULES: typeof REACTION_RULES;
  readonly POLICY_RULES: typeof POLICY_RULES;
};
export type RuleGroup = keyof typeof RULE_GROUPS;
/** `notApplicable` as one reason per rule, in suite order, groups expanded. Throws on a key naming no rule or group, and on manifest.valid. */
export declare function expandNotApplicable(listed: Record<string, string>): Record<string, string>;

export declare const byCausation: Attribution;
export declare function bySubject(subjects: readonly string[] | ((trigger: Envelope | undefined) => readonly string[])): Attribution;

export declare function mockIssuer(issuer?: string): Promise<MockIssuer>;
export declare function recordingBus(opts: { app: string; eventsUrl?: string; issuer?: string; scopes?: string[] }): RecordingBus;
export declare function grantedScopes(manifest: unknown): { person: string[]; agent: string[] };
export declare function untracedRequests(requests: readonly RecordedRequest[]): string[];
export declare function objectEventProblems(manifest: unknown, input: unknown): string[];
export declare function runConformance(app: AppUnderTest, opts?: { issuer?: MockIssuer }): Promise<{ ok: boolean; results: CheckResult[] }>;
export declare function formatResults(results: readonly CheckResult[]): string;
