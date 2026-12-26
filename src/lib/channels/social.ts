// Social post drafts (Card 0020, gap row 50). Scalar keeps a short list of
// playbooks (what to post about and how), an agent or a person writes a draft
// against one, and a person posts it by hand and marks it posted with the
// link. Nothing is ever posted automatically and no social login is stored.

import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { clampListLimit } from "@/lib/crm-operations";

export const PLATFORM_LIMITS = { x: 280, linkedin: 3000, instagram: 2200, facebook: 63206 } as const;
export type SocialPlatform = keyof typeof PLATFORM_LIMITS;
export const PLATFORMS = Object.keys(PLATFORM_LIMITS) as SocialPlatform[];
export const MAX_WAITING_DRAFTS = 20;

export interface SocialPlaybook {
  id: string;
  name: string;
  when: string;
  how: string[];
  avoid: string[];
}

// Written for Scalar, in Scalar's voice: plain, specific, useful first.
export const SOCIAL_PLAYBOOKS: readonly SocialPlaybook[] = [
  {
    id: "customer-questions",
    name: "Answer a customer question",
    when: "Someone asked you something this week that others are probably wondering too.",
    how: [
      "Open with the question in the customer's own words, without naming them.",
      "Give the straight answer in the first two lines.",
      "Add one detail only someone who does this work would know.",
      "End by inviting the next question, not by pitching.",
    ],
    avoid: ["Quoting a customer without their permission", "Turning the answer into an ad"],
  },
  {
    id: "finished-work",
    name: "Show finished work",
    when: "You just wrapped a job, a feature or a project you are proud of.",
    how: [
      "Say what it was and who it was for in one line (the type of client is enough).",
      "Name the problem it solved, then the result, with a real number if you have one.",
      "Share one decision you made along the way and why.",
      "Offer to do the same for someone with the same problem.",
    ],
    avoid: ["Numbers you cannot back up", "Client names or photos you were not cleared to share"],
  },
  {
    id: "local-seasonal",
    name: "Local and seasonal",
    when: "Something in your town, your industry's calendar or the season changes what people need right now.",
    how: [
      "Name the moment: the date, the event or the weather.",
      "Say what it means for your customers in practical terms.",
      "Give one thing to do this week.",
      "Mention how you can help only after the tip.",
    ],
    avoid: ["Riding a tragedy or a news story that has nothing to do with you", "Vague holiday greetings with no substance"],
  },
  {
    id: "lessons-learned",
    name: "Lesson learned",
    when: "Something went wrong, or right, and you understand why.",
    how: [
      "Start with what happened, plainly and briefly.",
      "Own your part of it.",
      "State the lesson in one sentence someone could repeat.",
      "Say what you do differently now.",
    ],
    avoid: ["Blaming a customer or a competitor", "A humblebrag dressed as a lesson"],
  },
  {
    id: "social-proof",
    name: "Social proof",
    when: "A customer said something kind, renewed, or got a result you can point to.",
    how: [
      "Lead with the result or the customer's words (with their permission).",
      "Add the context: what they came in with and what changed.",
      "Keep your own voice small; let the result carry it.",
      "Close with a simple way to start, if it fits.",
    ],
    avoid: ["Inventing or polishing a quote", "Sharing a review without asking"],
  },
];

/* ------------------------------- Pure parts ------------------------------ */

export function isPlatform(p: string): p is SocialPlatform {
  return (PLATFORMS as string[]).includes(p);
}

/** Length check by user-perceived characters (an emoji counts once). */
export function postLength(body: string): number {
  return [...body].length;
}

export function checkPostLength(platform: SocialPlatform, body: string): { ok: boolean; length: number; limit: number } {
  const length = postLength(body);
  const limit = PLATFORM_LIMITS[platform];
  return { ok: length > 0 && length <= limit, length, limit };
}

function validate(platform: string, body: string): { platform: SocialPlatform; body: string } {
  if (!isPlatform(platform)) throw new OpError(`Platform must be one of ${PLATFORMS.join(", ")}`, 400);
  const b = String(body ?? "").trim();
  const c = checkPostLength(platform, b);
  if (c.length === 0) throw new OpError("The post is empty.", 400);
  if (!c.ok) throw new OpError(`Too long for ${platform}: ${c.length} of ${c.limit} characters.`, 400);
  return { platform, body: b };
}

/* --------------------------------- Data ---------------------------------- */

const draftSelect = { id: true, platform: true, playbook: true, body: true, status: true, postedAt: true, postedUrl: true, createdAt: true } as const;

export function listSocialDrafts(userId: string, opts: { status?: string; platform?: string; limit?: number } = {}) {
  return prisma.socialDraft.findMany({
    where: { userId, ...(opts.status ? { status: opts.status } : {}), ...(opts.platform ? { platform: opts.platform } : {}) },
    select: draftSelect,
    orderBy: { createdAt: "desc" },
    take: clampListLimit(opts.limit),
  });
}

export async function createSocialDraft(userId: string, input: { platform: string; body: string; playbook?: string | null }) {
  const v = validate(input.platform, input.body);
  if (input.playbook && !SOCIAL_PLAYBOOKS.some((p) => p.id === input.playbook)) {
    throw new OpError(`Unknown playbook. Use one of ${SOCIAL_PLAYBOOKS.map((p) => p.id).join(", ")}`, 400);
  }
  const waiting = await prisma.socialDraft.count({ where: { userId, status: "draft" } });
  if (waiting >= MAX_WAITING_DRAFTS) throw new OpError(`There are already ${MAX_WAITING_DRAFTS} drafts waiting. Post or discard some first.`, 409);
  return prisma.socialDraft.create({ data: { userId, ...v, playbook: input.playbook ?? null }, select: draftSelect });
}

async function ownedDraft(userId: string, id: string) {
  const d = await prisma.socialDraft.findUnique({ where: { id } });
  if (!d || d.userId !== userId) throw new OpError("Draft not found", 404);
  return d;
}

export async function updateSocialDraft(userId: string, id: string, input: { body: string }) {
  const d = await ownedDraft(userId, id);
  if (d.status !== "draft") throw new OpError("Only a waiting draft can be edited.", 409);
  const v = validate(d.platform, input.body);
  return prisma.socialDraft.update({ where: { id }, data: { body: v.body }, select: draftSelect });
}

/** A person posted it by hand; keep the link. */
export async function markSocialPosted(userId: string, id: string, input: { url?: string | null } = {}) {
  const d = await ownedDraft(userId, id);
  if (d.status === "discarded") throw new OpError("This draft was discarded.", 409);
  let postedUrl: string | null = null;
  if (input.url) {
    try {
      const u = new URL(input.url.trim());
      if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error();
      postedUrl = u.toString();
    } catch {
      throw new OpError("The post link must be a web address.", 400);
    }
  }
  return prisma.socialDraft.update({ where: { id }, data: { status: "posted", postedAt: new Date(), postedUrl }, select: draftSelect });
}

export async function discardSocialDraft(userId: string, id: string) {
  const d = await ownedDraft(userId, id);
  if (d.status !== "draft") throw new OpError("Only a waiting draft can be discarded.", 409);
  return prisma.socialDraft.update({ where: { id }, data: { status: "discarded" }, select: draftSelect });
}
