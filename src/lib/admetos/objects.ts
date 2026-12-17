/**
 * Scalar's records in the Admetos shared model. Pure: no Prisma, no network,
 * so every rule here runs offline (tests/admetos-objects.test.ts).
 *
 * The shapes are copied from the Admetos contracts (objects.ts in
 * @admetos/contracts), not imported: products do not depend on the platform
 * packages. The test pins the copy to the contract.
 *
 * What Scalar names (manifest `objects`):
 *   contact      -> person        someone outside the workspace you work with
 *   company      -> organization  Scalar owns organizations (ADR 0016, 17)
 *   deal         -> work          a contact in a pipeline, until won or lost
 *   conversation -> thread        a contact's email and social messages, one thread
 *
 * A conversation's id is its contact's id: Scalar keeps one merged thread per
 * relationship, so the thread has no id of its own. It is declared so other
 * apps can point at "the conversation with this person"; Scalar never
 * publishes its messages.
 */

import { createHash } from "node:crypto";

export const SCALAR_APP_ID = "scalar";
const ORIGIN = "https://tryscalar.xyz";

/** UNIVERSAL_KINDS in the contract. */
export const UNIVERSAL_KINDS = [
  "person",
  "organization",
  "agent",
  "work",
  "document",
  "thread",
  "message",
  "meeting",
  "run",
  "file",
  "claim",
] as const;
export type UniversalKind = (typeof UNIVERSAL_KINDS)[number];

/** LINK_RELATIONS in the contract. */
export const LINK_RELATIONS = ["from", "about", "part_of", "blocks", "mentions", "result_of", "same_as"] as const;
export type LinkRelation = (typeof LINK_RELATIONS)[number];

/** OBJECT_URN_PATTERN in the contract. */
export const OBJECT_URN_PATTERN =
  /^urn:admetos:([a-z][a-z0-9-]*[a-z0-9]):([a-z][a-z0-9_]{0,39}):([A-Za-z0-9._~-]{1,128})$/;

/** MAX_LINKS in the contract. */
export const MAX_LINKS = 20;

export type ScalarKind = "contact" | "company" | "deal" | "conversation" | "claim";

export interface ObjectDeclaration {
  kind: ScalarKind;
  is: UniversalKind;
  url: string;
  description?: string;
}

/** The manifest's `objects`, field for field. */
export const SCALAR_OBJECTS: readonly ObjectDeclaration[] = [
  { kind: "contact", is: "person", url: `${ORIGIN}/crm/{id}`, description: "A person you work with outside the workspace." },
  { kind: "company", is: "organization", url: `${ORIGIN}/crm/entity/{id}`, description: "A company or customer account." },
  { kind: "deal", is: "work", url: `${ORIGIN}/o/deal/{id}`, description: "A contact in a pipeline, from first touch to won or lost." },
  { kind: "conversation", is: "thread", url: `${ORIGIN}/crm/{id}#conversations`, description: "Every email and social message with one contact, as one thread." },
  { kind: "claim", is: "claim", url: `${ORIGIN}/o/claim/{id}`, description: "That an agent's enrichment of a contact or company stands; refuted when a person corrects it." },
];

export interface ParsedUrn {
  app: string;
  kind: string;
  id: string;
}

export function formatUrn(kind: ScalarKind, id: string): string {
  const urn = `urn:admetos:${SCALAR_APP_ID}:${kind}:${id}`;
  if (!OBJECT_URN_PATTERN.test(urn)) throw new Error(`cannot name ${kind} ${id}`);
  return urn;
}

export function parseUrn(urn: string): ParsedUrn | null {
  if (urn.length > 256) return null;
  const m = OBJECT_URN_PATTERN.exec(urn);
  return m ? { app: m[1]!, kind: m[2]!, id: m[3]! } : null;
}

export interface Ref {
  urn: string;
  is?: UniversalKind;
  title?: string;
}
export interface Link extends Ref {
  rel: LinkRelation;
}

export type PersonCard = { is: "person"; title: string; email?: string; org?: string; organization?: Ref };
export type OrganizationCard = { is: "organization"; title: string; domain?: string };
export type WorkCard = { is: "work"; title: string; state: "open" | "active" | "done" | "canceled" };

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ── Cards ───────────────────────────────────────────────────────────────

export interface ContactLike {
  id: string;
  name: string | null;
  email: string | null;
  company: string | null;
  entity?: { id: string; name: string } | null;
}

export function contactTitle(c: Pick<ContactLike, "name" | "email">): string {
  return clip(c.name?.trim() || c.email?.trim() || "Unnamed contact", 200);
}

export function companyRef(entity: { id: string; name: string }): Ref {
  return { urn: formatUrn("company", entity.id), is: "organization", title: clip(entity.name.trim() || "Unnamed company", 200) };
}

export function contactCard(c: ContactLike): PersonCard {
  const email = c.email?.trim().toLowerCase();
  const org = c.entity?.name?.trim() || c.company?.trim();
  return {
    is: "person",
    title: contactTitle(c),
    ...(email && EMAIL.test(email) && email.length <= 254 ? { email } : {}),
    ...(org ? { org: clip(org, 200) } : {}),
    ...(c.entity ? { organization: companyRef(c.entity) } : {}),
  };
}

export function companyCard(e: { name: string; domain: string | null }): OrganizationCard {
  const domain = e.domain?.trim().toLowerCase();
  return {
    is: "organization",
    title: clip(e.name.trim() || "Unnamed company", 200),
    ...(domain && domain.length <= 253 ? { domain } : {}),
  };
}

export type PipelineStage = "NEW" | "ENRICHED" | "PROSPECTING" | "ENGAGING" | "REPLYING" | "WON" | "LOST";

export function dealState(stage: PipelineStage): WorkCard["state"] {
  if (stage === "WON") return "done";
  if (stage === "LOST") return "canceled";
  if (stage === "NEW" || stage === "ENRICHED") return "open";
  return "active";
}

// ── Event data ──────────────────────────────────────────────────────────

/** Stored links of another app's records, as the contact's links. */
export interface StoredLink {
  rel: string;
  urn: string;
  is: string | null;
  title: string | null;
}

function asLink(l: StoredLink): Link | null {
  if (!(LINK_RELATIONS as readonly string[]).includes(l.rel) || !OBJECT_URN_PATTERN.test(l.urn)) return null;
  return {
    rel: l.rel as LinkRelation,
    urn: l.urn,
    ...(l.is && (UNIVERSAL_KINDS as readonly string[]).includes(l.is) ? { is: l.is as UniversalKind } : {}),
    ...(l.title ? { title: clip(l.title, 200) } : {}),
  };
}

/**
 * contact.created / contact.updated. The card is what the workspace already
 * sees on the contact (name, email, company); notes, phone, socials and
 * enrichment never leave. Links: the company it belongs to, and where it came
 * from in other apps.
 */
export function contactEventData(c: ContactLike, stored: readonly StoredLink[] = []): Record<string, unknown> {
  const links: Link[] = [];
  if (c.entity) links.push({ rel: "part_of", ...companyRef(c.entity) });
  for (const s of stored) {
    const l = asLink(s);
    if (l) links.push(l);
  }
  return { object: contactCard(c), links: links.slice(0, MAX_LINKS) };
}

export interface DealLike {
  id: string;
  stage: PipelineStage;
  amount: number | null;
  currency: string | null;
  pipeline: { name: string };
  contact: ContactLike;
}

/** ISO 4217: three capital letters. */
export const CURRENCY = /^[A-Z]{3}$/;

/**
 * deal.won / deal.lost. `amount` (integer minor units) and `currency` ride in
 * data beside object and links (ADR 0016, decision 15), so revenue can be
 * proven without a ledger on the card. Null when the deal has no value
 * recorded: a reader can tell "unknown" from "zero".
 */
export function dealEventData(d: DealLike): Record<string, unknown> {
  const who = contactTitle(d.contact);
  const card: WorkCard = { is: "work", title: clip(`${who} in ${d.pipeline.name.trim() || "Pipeline"}`, 200), state: dealState(d.stage) };
  const links: Link[] = [{ rel: "about", urn: formatUrn("contact", d.contact.id), is: "person", title: who }];
  if (d.contact.entity) links.push({ rel: "about", ...companyRef(d.contact.entity) });
  const valued = d.amount != null && Number.isSafeInteger(d.amount) && d.currency != null && CURRENCY.test(d.currency);
  return {
    object: card,
    links,
    amount: valued ? d.amount : null,
    currency: valued ? d.currency : null,
  };
}

export interface SignalLike {
  id: string;
  kind: string;
  title: string;
  source: string;
  score: number;
  observedAt: Date;
  verifiedAt: Date;
}

/**
 * signal.detected: the record's own card and links, as contact.updated
 * carries them (or the company's card), plus the signal beside them: its kind,
 * a generated title, where it was seen, its score and when it was observed and
 * verified. The record is the subject; the signal is not an object of its own.
 */
export function signalEventData(
  record: { contact: ContactLike; stored?: readonly StoredLink[] } | { company: { id: string; name: string; domain: string | null } },
  signal: SignalLike,
): Record<string, unknown> {
  const base =
    "contact" in record
      ? contactEventData(record.contact, record.stored ?? [])
      : { object: companyCard(record.company), links: [] as Link[] };
  return {
    ...base,
    signal: {
      id: signal.id,
      kind: signal.kind.toLowerCase(),
      title: clip(signal.title, 200),
      source: signal.source,
      score: signal.score,
      observedAt: signal.observedAt.toISOString(),
      verifiedAt: signal.verifiedAt.toISOString(),
    },
  };
}

// ── Envelope ────────────────────────────────────────────────────────────

const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/**
 * A ULID-layout id deterministic in (type, record, change): the time part is
 * when the change happened and the rest a hash of the three. The bus is
 * idempotent on id, so a retry can never publish twice, and the outbox's
 * primary key makes writing the same event twice one row.
 */
export function busEventId(at: Date, type: string, recordId: string, change: string): string {
  let ts = "";
  let t = Math.max(0, Math.floor(at.getTime()));
  for (let i = 0; i < 10; i++) {
    ts = B32[t % 32] + ts;
    t = Math.floor(t / 32);
  }
  const digest = createHash("sha256").update(`${type}:${recordId}:${change}`).digest();
  let r = "";
  for (let i = 0; i < 16; i++) r += B32[digest[i]! % 32];
  return ts + r;
}

export interface Envelope {
  specversion: "1.0";
  id: string;
  source: string;
  type: string;
  time: string;
  subject: string;
  datacontenttype: "application/json";
  data: Record<string, unknown>;
  orgid: string;
  actortype: "system";
  actorid: string;
  /** The consumed event this one reacts to (ADR 0024): absent when the event starts a chain. */
  causationid?: string;
  /** The chain's origin: the cause's correlation id, or the cause itself when it started the chain. */
  correlationid?: string;
  /** One more than the cause's hop count, so a reaction never lowers the chain's depth. */
  hopcount?: number;
  /**
   * Stable across retries: derived from the event's type, record and id, never
   * per attempt, so the bus stores one event per key. Absent only on outbox rows
   * written before keys existed; the drain derives the same one for those.
   */
  idempotencykey?: string;
  /** W3C trace context of the change that produced the event (CloudEvents distributed tracing). */
  traceparent?: string;
}

export type ScalarEventName = "contact.created" | "contact.updated" | "deal.won" | "deal.lost" | "deal.corrected" | "deal.reopened" | "response.attributed" | "opportunity.reviewed" | "claim.graded" | "signal.detected";

export const SCALAR_EVENT_TYPES: Record<ScalarEventName, string> = {
  "contact.created": `com.admetos.${SCALAR_APP_ID}.contact.created`,
  "contact.updated": `com.admetos.${SCALAR_APP_ID}.contact.updated`,
  "deal.won": `com.admetos.${SCALAR_APP_ID}.deal.won`,
  "deal.lost": `com.admetos.${SCALAR_APP_ID}.deal.lost`,
  "deal.corrected": `com.admetos.${SCALAR_APP_ID}.deal.corrected`,
  "deal.reopened": `com.admetos.${SCALAR_APP_ID}.deal.reopened`,
  "response.attributed": `com.admetos.${SCALAR_APP_ID}.response.attributed`,
  "opportunity.reviewed": `com.admetos.${SCALAR_APP_ID}.opportunity.reviewed`,
  "claim.graded": `com.admetos.${SCALAR_APP_ID}.claim.graded`,
  "signal.detected": `com.admetos.${SCALAR_APP_ID}.signal.detected`,
};

/** The bus stores one event per (org, app, key). Same type, record and id, same key. */
export function idempotencyKey(type: string, subject: string, id: string): string {
  return `scalar_${createHash("sha256").update(`${type}\u0000${subject}\u0000${id}`).digest("hex").slice(0, 40)}`;
}

/** The consumed event a published one reacts to: its id and its place in the chain (ADR 0024). */
export interface Cause {
  id: string;
  correlationid?: string;
  hopcount?: number;
}

/** What a reaction carries about its cause: the cause, the chain's origin, and one more hop. */
export function chainFrom(cause: Cause): Pick<Envelope, "causationid" | "correlationid" | "hopcount"> {
  return { causationid: cause.id, correlationid: cause.correlationid ?? cause.id, hopcount: (cause.hopcount ?? 0) + 1 };
}

export function buildEnvelope(input: {
  name: ScalarEventName;
  kind: ScalarKind;
  recordId: string;
  at: Date;
  orgId: string;
  data: Record<string, unknown>;
  cause?: Cause;
  /** What makes this change unique for the record, when two can share a moment (a signal's id). Default: the time. */
  change?: string;
}): Envelope {
  const type = SCALAR_EVENT_TYPES[input.name];
  const id = busEventId(input.at, type, input.recordId, input.change ?? input.at.toISOString());
  const subject = formatUrn(input.kind, input.recordId);
  return {
    specversion: "1.0",
    id,
    source: `adm://${SCALAR_APP_ID}`,
    type,
    time: input.at.toISOString(),
    subject,
    datacontenttype: "application/json",
    data: input.data,
    orgid: input.orgId,
    actortype: "system",
    actorid: SCALAR_APP_ID,
    idempotencykey: idempotencyKey(type, subject, id),
    ...(input.cause ? chainFrom(input.cause) : {}),
  };
}

/** Where a person opens another app's record: the Admetos resolver, never that app's own URL. */
export function openUrl(urn: string, issuer: string): string {
  return `${issuer.replace(/\/+$/, "")}/l/${urn}`;
}
