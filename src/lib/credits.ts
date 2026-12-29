// Price in legacy Scalar cents. Holds are durable before paid work begins.
// Settlement is atomic with the local ledger or backed by an Admetos receipt.
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { metered, type Limits, type Pay } from "@/lib/wallet/meter";
import { account, currentTarget, localOnly, paused } from "@/lib/wallet/authority";
import { billing, asMicros, unit } from "@/lib/wallet/client";
import { balance } from "@/lib/wallet/receipts";
import { exhausted } from "@/lib/wallet/meter-store";

export const PLANS = {
  free: { credits: 200, monitors: 0, seats: 1 },
  starter: { credits: 3000, monitors: 1, seats: 1 },
  pro: { credits: 12000, monitors: 10, seats: 1 },
  business: { credits: 8000, monitors: 25, seats: 1 },
  beta: { credits: 10000, monitors: 10, seats: 1 },
  // Teams: one pooled credit meter on the workspace account, shared by every
  // member and every connected agent key. Seats are a soft cap in v1.
  team: { credits: 30000, monitors: 25, seats: 5 },
} as const;

export type PlanName = keyof typeof PLANS;

export function planFor(plan: string | null | undefined) {
  return PLANS[(plan ?? "free") as PlanName] ?? PLANS.free;
}

// Credits per action. Each is priced at roughly 3x the underlying provider
// cost, so usage is always margin-positive (see /pricing).
export const CREDIT_COSTS = {
  web_search: 2,
  linkedin: 3,
  email: 8,
  phone: 12,
  find_companies: 12,
  maps_leads: 15,
  contact_extract: 8,
  serp_search: 4,
  find_socials: 4,
  deep_report: 8,
  analyze_site: 8,
  company_aspect: 30,
  deep_research: 18,
  monitor_run: 10,
  // A single grounded generateObject call (short prompt: activity/email
  // history in, subject+body out) - cheaper than deep_report's multi-source
  // synthesis, priced in line with the other single-LLM-call actions
  // (find_socials=4, contact_extract=8).
  breakup_draft: 6,
  // Outbound replies (Card 0020): one short generateObject call, either
  // classifying a reply's intent or drafting an answer / lead response.
  reply_ai: 2,
  // --- Embedding-backed actions (OpenAI text-embedding-3-small, see
  // src/lib/embeddings.ts) -----------------------------------------------
  //
  // build_segment (MCP tool build_smart_segment -> buildSmartSegment ->
  // buildSegmentMatches in src/lib/segment-build.ts) embeds the goal PLUS up
  // to `candidateCap` (200) candidate contacts in one call. Text sizes are
  // capped by the code itself: each candidate is sliced to 800 chars, the
  // goal to 2000 chars. text-embedding-3-small is priced at $0.02 / 1M input
  // tokens; using OpenAI's ~4 chars/token rule of thumb for English text:
  //   candidates: 200 * 800 chars = 160,000 chars ~= 40,000 tokens
  //   goal:             1 * 2,000 chars =  2,000 chars ~=    500 tokens
  //   worst case total                                 ~= 40,500 tokens
  //   raw provider cost = 40,500 / 1,000,000 * $0.02   ~= $0.00081
  //   at the house 3x margin                           ~= $0.00243
  // That's under a quarter of a cent - below the smallest priceable unit (1
  // credit = $0.01), so a strict 3x-margin price rounds UP to the platform's
  // minimum billable increment of 1 credit. We price it at 2 credits instead
  // of 1: this call does ~200x the embedding work of a single-text action
  // (remember/recall below) and is the one call in this file capable of
  // firing up to 200 OpenAI requests worth of tokens at once, so it keeps a
  // visibly higher price than a single-embed action even though both round
  // to the same sub-cent order of magnitude under pure 3x math. The real
  // ceiling on repeated abuse is the per-user rate limit applied alongside
  // this cost in the MCP route (gated(), not credits alone).
  build_segment: 2,
  // remember (MCP tool -> storeMemory in src/lib/memory.ts) embeds ONE piece
  // of content, capped at 8000 chars by both the tool's zod schema and
  // embedText's own slice - at ~4 chars/token that's <= 2,000 tokens.
  //   raw provider cost = 2,000 / 1,000,000 * $0.02 = $0.00004
  //   at the house 3x margin                        = $0.00012
  // Three orders of magnitude below 1 credit - not a real cost-recovery
  // number, just a floor. We still price it (at the platform minimum of 1
  // credit) rather than leave it free, for policy consistency: remember is
  // the one memory tool that calls a paid external provider (OpenAI) to
  // create new data, the same shape as every other metered action, and the
  // MCP server's own stated policy is "credits are spent only when an
  // action pulls real data from the outside world / calls an outside paid
  // provider." recall, below, is priced at 0 (see recall's own note by its
  // MCP tool registration) because it only reads the user's OWN previously
  // stored memory - no new external data is created - so it is rate-limited
  // instead of credit-metered, matching "CRM reads are free."
  remember: 1,
  // --- Outbound writing (Card 0020) ---------------------------------------
  // email_draft: one grounded cold/follow-up email that reached the Outbox
  // (or a preview). Covers the writer call, its single style rewrite and the
  // optional humanizer pass; charged only when a usable draft comes out.
  email_draft: 4,
  // email_verify: one definite answer from the address verifier (Bouncer).
  email_verify: 2,
  // mention_reply: one drafted reply to a brand mention (single model call).
  mention_reply: 4,
  // offer_suggest: one generateObject call over productContext, 4 offers out.
  offer_suggest: 4,
  // train_from_site: up to 9 page fetches (Firecrawl when configured) plus one
  // long summarizing call; priced like deep_research's multi-source synthesis.
  train_from_site: 20,
} as const;

export type CreditAction = keyof typeof CREDIT_COSTS;

const RESET_INTERVAL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

// A quote is advisory. The actual paid operation always reserves first.
export async function hasCredits(userId: string, action: CreditAction) {
  return (await getBilling(userId)).creditsRemaining >= CREDIT_COSTS[action];
}

export async function ensureCredits(userId: string, action: CreditAction) {
  if (!(await hasCredits(userId, action))) throw exhausted();
}
export async function ensureCreditsForCount(userId: string, action: CreditAction, count: number) {
  if (!Number.isSafeInteger(count) || count < 0) throw new OpError("Invalid action count.", 400);
  if ((await getBilling(userId)).creditsRemaining < CREDIT_COSTS[action] * count) throw exhausted();
}

export async function withCredits<T>(
  userId: string,
  action: CreditAction,
  fn: (pay: Pay) => Promise<T>,
  opts?: Limits,
) {
  await maybeReset(userId);
  return metered(userId, action, CREDIT_COSTS[action], fn, opts);
}

// The plan->allotment CASE, built from PLANS so the SQL never drifts from the
// source of truth. Plan names are trusted literals and credits are integers;
// both are bound as parameters, not interpolated. The pg driver adapter sends
// parameters untyped, and a CASE whose every branch is an untyped parameter
// resolves to text, which GREATEST cannot compare with the integer column, so
// the CASE is cast to int where it is used.
const ALLOTMENT_CASE = Prisma.join(
  Object.entries(PLANS).map(([name, p]) => Prisma.sql`WHEN ${name} THEN ${p.credits}`),
  " ",
);

// Refill the meter when the monthly window has lapsed (or was never started).
// One guarded UPDATE (down from a read + conditional write): the WHERE clause
// makes it a no-op when the window is still active, so it costs a single
// indexed statement on every metered action. The guard also means only the
// first concurrent caller past the window resets (no double-refill race), and
// GREATEST refills the allotment WITHOUT wiping purchased top-ups. A missing
// user simply matches 0 rows; callers handle absence downstream.
async function maybeReset(userId: string): Promise<void> {
  const now = new Date();
  const next = new Date(now.getTime() + RESET_INTERVAL_MS);
  await prisma.$executeRaw(Prisma.sql`
    UPDATE users
    SET "creditsRemaining" = GREATEST(
          "creditsRemaining",
          (CASE "plan" ${ALLOTMENT_CASE} ELSE ${PLANS.free.credits} END)::int
        ),
        "creditsResetAt" = ${next}
    WHERE id = ${userId} AND "walletState" = 'local'
      AND ("creditsResetAt" IS NULL OR "creditsResetAt" < ${now})
  `);
}

export async function refillToAllotment(userId: string, plan: string, idempotencyRef?: string) {
  return grantAllotment(userId, plan, idempotencyRef, false);
}

export async function spendCredits(userId: string, action: CreditAction, opts: { ref?: string } = {}) {
  return withCredits(userId, action, (pay) => pay(opts));
}

// Monthly list price (USD) for each paid plan. The single source of truth for
// what a plan costs, used by the x402 subscribe path (Stripe mirrors these in
// its own Price config). Kept next to PLANS so price and allotment move
// together.
export const PLAN_USD = {
  starter: 39,
  pro: 129,
  business: 99,
  team: 299,
} as const;

export type PaidPlanName = keyof typeof PLAN_USD;

/**
 * Has this exact payment ref already been credited? Returns the balance it left
 * behind, or null if never seen. Used to make paid top-ups idempotent against a
 * client that retries after a settlement already went through.
 */
export async function alreadyCredited(userId: string, ref: string): Promise<number | null> {
  const row = await prisma.creditLedger.findFirst({
    where: { userId, ref },
    select: { balanceAfter: true },
  });
  return row ? row.balanceAfter : null;
}

// A P2002 unique-constraint violation (the idempotency key already exists).
function isUniqueViolation(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { code?: string }).code === "P2002";
}

/**
 * Add credits from a paid top-up (money in, the inverse of spendCredits).
 *
 * Exactly-once on `ref`: the increment, the ledger row, and an IdempotencyKey
 * insert all run in ONE transaction. A concurrent or retried grant with the
 * same ref collides on the key's PK (P2002), the transaction rolls back, and we
 * return the already-credited balance. This closes the check-then-act race the
 * old findFirst()-then-update pattern left open (two simultaneous retries could
 * both pass the check and double-credit).
 */
export async function addCredits(
  userId: string,
  credits: number,
  opts: { action: string; ref?: string },
): Promise<number> {
  if (!Number.isInteger(credits) || credits <= 0) {
    throw new OpError("credits must be a positive integer", 400);
  }

  const key = `${userId}:${opts.ref}`;
  try {
    return await prisma.$transaction(async (tx) => {
      // The key insert is the gate: if this ref was already credited it throws
      // P2002 and the whole transaction (including the increment) is discarded.
      if (opts.ref) await tx.idempotencyKey.create({ data: { key, userId } });
      if ((await account(tx, userId)).walletState !== "local") throw localOnly();
      const updated = await tx.user.update({
        where: { id: userId },
        data: { creditsRemaining: { increment: credits } },
        select: { creditsRemaining: true },
      });
      await tx.creditLedger.create({
        data: {
          userId,
          delta: credits,
          balanceAfter: updated.creditsRemaining,
          action: opts.action,
          ref: opts.ref,
        },
      });
      return updated.creditsRemaining;
    });
  } catch (e) {
    if (opts.ref && isUniqueViolation(e)) {
      // Already credited (benign retry): return the current balance, no charge.
      const prior = await alreadyCredited(userId, opts.ref);
      if (prior !== null) return prior;
      const u = await prisma.user.findUnique({
        where: { id: userId },
        select: { creditsRemaining: true },
      });
      return u?.creditsRemaining ?? 0;
    }
    throw e;
  }
}

export async function applyPlan(userId: string, plan: PaidPlanName, opts: { ref?: string } = {}) {
  return grantAllotment(userId, plan, opts.ref, true);
}

export function checkoutAllotment(
  userId: string,
  plan: string,
  event: string | undefined,
  customer?: string,
) {
  return grantAllotment(userId, plan, event, true, customer);
}

async function grantAllotment(
  userId: string,
  plan: string,
  ref: string | undefined,
  changePlan: boolean,
  customer?: string,
) {
  const key = (changePlan ? "" : "refill:") + userId + ":" + ref;
  const next = new Date(Date.now() + RESET_INTERVAL_MS);
  try {
    await prisma.$transaction(async (tx) => {
      if (ref) await tx.idempotencyKey.create({ data: { key, userId } });
      const u = await account(tx, userId);
      if (u.walletState !== "local") throw localOnly();
      const after = Math.max(u.creditsRemaining, planFor(plan).credits);
      await tx.user.update({
        where: { id: userId },
        data: {
          ...(changePlan ? { plan } : {}),
          ...(customer ? { stripeCustomerId: customer } : {}),
          creditsRemaining: after,
          creditsResetAt: next,
        },
      });
      await tx.creditLedger.create({
        data: {
          userId,
          delta: after - u.creditsRemaining,
          balanceAfter: after,
          action: (changePlan ? "plan_" : "refill_") + plan,
          ref,
        },
      });
    });
  } catch (error) {
    if (ref && isUniqueViolation(error)) return;
    throw error;
  }
}

export async function getBilling(userId: string) {
  await maybeReset(userId);
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      plan: true,
      walletState: true,
      creditsRemaining: true,
      reservedCredits: true,
      creditsResetAt: true,
    },
  });
  if (!u) throw new OpError("Workspace unavailable.", 404);
  const plan = u.plan;
  if (u.walletState === "shared") {
    const target = await prisma.$transaction((tx) => currentTarget(tx, userId));
    const value = await balance(billing(target), target.orgId);
    await prisma.$transaction((tx) => currentTarget(tx, userId, target));
    return {
      plan,
      wallet: "admetos" as const,
      creditsRemaining: Math.floor(value.availableMicros / unit),
      creditsResetAt: null,
      availableMicros: value.availableMicros,
      heldMicros: value.heldMicros,
      balanceMicros: value.balanceMicros,
      admetosCredits: value.availableCredits,
    };
  }
  if (u.walletState !== "local") throw paused();
  const creditsRemaining = u.creditsRemaining - u.reservedCredits;
  return {
    plan,
    wallet: "local" as const,
    creditsRemaining,
    creditsResetAt: u.creditsResetAt,
    availableMicros: asMicros(creditsRemaining),
    heldMicros: asMicros(u.reservedCredits),
    balanceMicros: asMicros(u.creditsRemaining),
    admetosCredits: null,
  };
}
