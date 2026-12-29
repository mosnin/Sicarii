import { createHash } from "node:crypto";
import type { Prisma, OutboundStatus, OutreachSettings } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import { clampListLimit } from "@/lib/crm-operations";
import { read, type Caller, type Tx } from "@/lib/sales/records/access";
import { getOutreachSettings } from "./settings";
import { withEvidence, type Checked } from "./copy-check";
import { reviewOf, reviewRelations, type Reviewer } from "./review-proof";
import { pageQuery, states, cursorSchema, type PageQuery } from "./review-query";
import { startOfLocalDay } from "./send-window";
import { buildFooter } from "./footer";
import { canUseGmail, defaultGmail, type Sender } from "./review-handoff";

type Where = Prisma.OutboundEmailWhereInput;

const include = {
  ...reviewRelations,
  decisions: {
    orderBy: { revision: "desc" },
    take: 8,
    select: {
      actor: true,
      revision: true,
      createdAt: true,
      action: true,
      status: true,
      reasonCodes: true,
      sourceIds: true,
    },
  },
} as const;
type Draft = Prisma.OutboundEmailGetPayload<{ include: typeof include }>;
const iso = (date: Date | null) => date?.toISOString() ?? null;

function scope(userId: string): Where {
  return {
    userId,
    contact: { is: { userId, OR: [{ entityId: null }, { entity: { is: { userId } } }] } },
    OR: [{ mailboxId: null }, { mailbox: { is: { userId } } }],
  };
}

function by(actor: string, self: string) {
  if (actor === "human:" + self) return "You";
  if (actor.startsWith("autopilot:")) return "Autopilot";
  if (actor.startsWith("system:")) return "Admetos";
  return "Teammate";
}

function present(ctx: Reviewer, r: Draft & Checked, settings: OutreachSettings, fallback: Sender | null) {
  const c = r.contact;
  const delivered =
    r.status === "SENT" || r.status === "MAYBE_SENT" || (r.status === "SENDING" && !!r.sentAt);
  const footer = delivered ? (r.deliveryFooter ?? "") : buildFooter(r.kind, settings);
  return {
    id: r.id,
    kind: r.kind,
    status: r.status,
    contactId: r.contactId,
    campaignId: r.campaignId,
    mailboxId: r.mailboxId,
    step: r.step,
    contact: {
      id: c.id,
      name: c.name,
      company: c.company,
      title: c.title,
      email: c.email,
      emailStatus: c.emailStatus,
    },
    mailbox: r.mailbox
      ? { id: r.mailbox.id, email: r.mailbox.email, displayName: r.mailbox.displayName }
      : null,
    subject: r.subject,
    body: r.body,
    toAddr: r.toAddr,
    whyPicked: r.whyPicked,
    from: r.deliveryFrom ?? r.mailbox?.email ?? null,
    footer,
    signatureHtml: delivered ? null : settings.signatureHtml,
    gmailProblem: settings.sendingPaused
      ? "Sending is paused. Resume sending before reserving a message."
      : r.mailbox && r.mailbox.status !== "ACTIVE"
        ? "Reconnect the sending inbox in Settings."
        : null,
    gmail: canUseGmail(r)
      ? r.mailbox
        ? r.mailbox.provider === "GMAIL"
          ? { id: r.mailbox.id, email: r.mailbox.email }
          : null
        : fallback
      : null,
    holdReasons: Array.isArray(r.holdReasons)
      ? r.holdReasons.flatMap((h) =>
          h && typeof h === "object" && !Array.isArray(h) && typeof h.message === "string"
            ? [{ code: String(h.code ?? ""), message: h.message }]
            : [],
        )
      : [],
    review: reviewOf(ctx, r, settings),
    evidence: r.evidence ?? null,
    approvedBy:
      r.approvedBy === "autopilot"
        ? "autopilot"
        : r.approvedBy
          ? by("human:" + r.approvedBy, ctx.actorId)
          : null,
    approvedAt: iso(r.approvedAt),
    createdAt: r.createdAt.toISOString(),
    notBefore: iso(r.notBefore),
    sentAt: iso(r.sentAt),
    error: r.error,
    mirrorPending: r.mirrorPending,
    mirroredAt: iso(r.mirroredAt),
    decisions: r.decisions.map(({ actor, createdAt, ...rest }) => ({
      ...rest,
      actor: by(actor, ctx.actorId),
      at: createdAt.toISOString(),
    })),
  };
}
export type OutboxRow = ReturnType<typeof present>;

async function signed<T>(ctx: Reviewer, fn: (tx: Tx, settings: OutreachSettings) => Promise<T>) {
  await getOutreachSettings(ctx.userId);
  return read({ userId: ctx.userId, actor: "human:" + ctx.actorId }, "sales_outbox", async (tx) => {
    const s = await tx.outreachSettings.findUniqueOrThrow({ where: { userId: ctx.userId } });
    return fn(tx, s);
  });
}

export function listForReview(ctx: Reviewer, q: { status?: OutboundStatus[]; limit?: number }) {
  return signed(ctx, async (tx, s) => {
    const rows = await tx.outboundEmail.findMany({
      where: { ...scope(ctx.userId), ...(q.status ? { status: { in: q.status } } : {}) },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: clampListLimit(q.limit),
      include,
    });
    const fallback = await defaultGmail(tx, ctx.userId, rows);
    return (await withEvidence(tx, ctx.userId, rows)).map((r) => present(ctx, r, s, fallback));
  });
}
export function reviewItem(ctx: Reviewer, id: string) {
  return signed(ctx, async (tx, s) => {
    const row = await tx.outboundEmail.findFirst({ where: { ...scope(ctx.userId), id }, include });
    if (!row) throw new OpError("Email not found.", 404);
    const [checked] = await withEvidence(tx, ctx.userId, [row]);
    return present(ctx, checked, s, await defaultGmail(tx, ctx.userId, [row]));
  });
}

function check(raw: unknown) {
  const input = pageQuery.safeParse(raw);
  if (!input.success || (input.data.focus && (input.data.cursor || input.data.search || input.data.view)))
    throw new OpError("Select a queue or one message.", 400);
  return input.data;
}

// Use the timestamp and id together, including when a previous item
// has moved queues. A cursor only carries position. Always recheck access.
function page(c: Caller, q: PageQuery, timezone: string) {
  const view = q.view ?? "open";
  const limit = q.limit ?? 40;
  const needle = q.search?.trim();
  const recent = view === "sent" || view === "today" || view === "history";
  const desc = recent || view === "closed";
  const since = view === "today" ? startOfLocalDay(new Date(), timezone) : undefined;
  const filters: Where[] = [scope(c.userId)];
  if (q.focus) filters.push({ id: q.focus });
  else
    filters.push({
      status: { in: states[view] },
      ...(view === "history" ? { mirrorPending: true } : {}),
      ...(recent ? { sentAt: { not: null, gte: since } } : {}),
    });
  if (needle) {
    const part = { contains: needle.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" as const };
    filters.push({
      OR: [
        { id: needle },
        { contactId: needle },
        { campaignId: needle },
        { toAddr: part },
        { subject: part },
        { contact: { is: { userId: c.userId, OR: [{ name: part }, { company: part }] } } },
      ],
    });
  }
  const countWhere = { AND: [...filters] };
  const tag = createHash("sha256")
    .update(JSON.stringify(["outbox-v1", c.userId, c.actor, view, needle, since]))
    .digest("base64url")
    .slice(0, 24);
  if (q.cursor) {
    try {
      const [label, at, id] = cursorSchema.parse(JSON.parse(Buffer.from(q.cursor, "base64url").toString()));
      if (label !== tag) throw new Error();
      const d = new Date(at);
      const edge = desc ? { lt: d } : { gt: d },
        next = desc ? { lt: id } : { gt: id };
      filters.push({
        OR: recent
          ? [{ sentAt: edge }, { sentAt: d, id: next }]
          : [{ createdAt: edge }, { createdAt: d, id: next }],
      });
    } catch {
      throw new OpError("The queue or date changed. Return to the first page.", 409);
    }
  }
  const order = desc ? "desc" : "asc";
  const orderBy: Prisma.OutboundEmailOrderByWithRelationInput[] = [
    recent ? { sentAt: order } : { createdAt: order },
    { id: order },
  ];
  function cursor(rows: { id: string; sentAt: Date | null; createdAt: Date }[]) {
    const last = rows[limit - 1];
    return rows.length > limit
      ? Buffer.from(JSON.stringify([tag, recent ? last.sentAt : last.createdAt, last.id])).toString(
          "base64url",
        )
      : null;
  }
  return { query: { where: { AND: filters }, orderBy, take: limit + 1 }, countWhere, cursor, limit, view };
}

export async function readQueue(ctx: Reviewer, raw: unknown) {
  const q = check(raw);
  return signed(ctx, async (tx, s) => {
    const p = page({ userId: ctx.userId, actor: "human:" + ctx.actorId }, q, s.defaultTimezone);
    const rows = await tx.outboundEmail.findMany({ ...p.query, include });
    const count = await tx.outboundEmail.count({ where: p.countWhere });
    const fallback = await defaultGmail(tx, ctx.userId, rows);
    return {
      rows: (await withEvidence(tx, ctx.userId, rows.slice(0, p.limit))).map((r) =>
        present(ctx, r, s, fallback),
      ),
      next: p.cursor(rows),
      count,
      view: p.view,
    };
  });
}
export type ReviewPage = Awaited<ReturnType<typeof readQueue>>;

export const description =
  "Page the Outbox by view, search or one focus ID. Compact status, revision and last decision. No message body, reviewer proof or permission to send. Use get_outbound_email only when copy is needed.";
export async function compactOutbox(c: Caller, raw: unknown) {
  const q = check(raw);
  return read(c, "sales_outbox", async (tx) => {
    const s = await tx.outreachSettings.findUnique({
      where: { userId: c.userId },
      select: { defaultTimezone: true },
    });
    const p = page(c, { limit: 15, ...q }, s?.defaultTimezone ?? "America/New_York");
    const rows = await tx.outboundEmail.findMany({
      ...p.query,
      select: {
        id: true,
        contactId: true,
        kind: true,
        status: true,
        step: true,
        reviewRevision: true,
        campaignId: true,
        notBefore: true,
        createdAt: true,
        sentAt: true,
        mirrorPending: true,
        decisions: { orderBy: { revision: "desc" }, take: 1, select: { action: true, reasonCodes: true } },
      },
    });
    const items = rows
      .slice(0, p.limit)
      .map(({ createdAt, sentAt, notBefore, decisions, reviewRevision, mirrorPending, ...r }) => ({
        ...r,
        revision: reviewRevision,
        at: sentAt ?? createdAt,
        ...(notBefore && !sentAt ? { notBefore } : {}),
        ...(mirrorPending ? { history: "pending" } : {}),
        ...(decisions[0] ? { last: decisions[0] } : {}),
      }));
    return { items, next: p.cursor(rows) };
  });
}
