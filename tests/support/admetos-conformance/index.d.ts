// Types for index.js, the vendored Admetos conformance kit (see the header of
// index.js for its source and commit). Written by hand from the kit's
// src/index.ts, src/bus.ts, src/check.ts and src/issuer.ts at that commit;
// manifests and envelopes are `unknown` or loose records here because the
// kit's zod contracts are bundled into index.js rather than exported.
// tests/admetos-conformance.test.ts checks the runtime exports against this list.

export type MemberRole = "owner" | "admin" | "member";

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
  acceptsAgentToken?: (token: string) => Promise<boolean>;
  requiredScopes?: string[];
  requiredAgentScopes?: string[];
  receiveWebhook?: (body: string, headers: Record<string, string>) => Promise<number>;
  receiveLogout?: (logoutToken: string) => Promise<number>;
  webhookSecret?: string;
  objectEvents?: () => Promise<unknown[]>;
  snapshot?: () => Promise<unknown>;
  bookkeeping?: string[];
  inboundEvent?: () => Promise<unknown>;
  ordering?: { events(key: string): Promise<unknown[]>; state(subject: string): Promise<unknown> };
  members?: {
    seed(member: SeededMember): Promise<void>;
    role(org: string, userId: string): Promise<MemberRole | null>;
    workRecords(org: string): Promise<number>;
  };
  react?: (body: string, headers: Record<string, string>, platform: FakePlatform) => Promise<unknown>;
  publish?: (platform: FakePlatform) => Promise<unknown>;
  mcpTools?: () => Promise<unknown>;
  spendingTools?: string[];
}

export interface CheckResult {
  id: string;
  ok: boolean;
  detail?: string;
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
}

export interface RecordingBus {
  fetch: typeof fetch;
  eventsUrl: string;
  requests: RecordedRequest[];
  sent: { attempt: number; status: number; event: unknown }[];
  stored: Envelope[];
  refusals: string[];
  tokens: IssuedToken[];
  subscriptions: FakeSubscription[];
  failNext(n: number): void;
  reactionProblems(trigger: Envelope, since?: number): string[];
}

export declare const TEST_ORG: OrgClaim;
export declare const TEST_AGENT: { id: string; name: string };
export declare const OTHER_ORG_ID: string;
export declare const SIGNATURE_WINDOW_SECONDS: number;
export declare const DELIVERY_TRACEPARENT: string;
export declare const ENVELOPE_TRACEPARENT: string;
export declare const FAKE_TOKEN_TTL_SECONDS: number;

export declare function mockIssuer(issuer?: string): Promise<MockIssuer>;
export declare function recordingBus(opts: { app: string; eventsUrl?: string; issuer?: string; scopes?: string[] }): RecordingBus;
export declare function grantedScopes(manifest: unknown): { person: string[]; agent: string[] };
export declare function untracedRequests(requests: readonly RecordedRequest[]): string[];
export declare function objectEventProblems(manifest: unknown, input: unknown): string[];
export declare function runConformance(app: AppUnderTest, opts?: { issuer?: MockIssuer }): Promise<{ ok: boolean; results: CheckResult[] }>;
export declare function formatResults(results: readonly CheckResult[]): string;
