// The sales playbook library (Card 0020, gap row 31). Written for Scalar from
// first principles: how to open, follow up, close out, qualify, handle an
// objection and find the right person. The writer loads the few that fit the
// email it is writing (selectPlaybooks); agents read them over MCP
// (list_playbooks, get_playbook); people add their own from the app
// (stored in OutreachSettings.customPlaybooks, human session only).

import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { getOutreachSettings } from "@/lib/outreach/settings";
import type { EmailKind } from "@/lib/outreach/email-style";

export type PlaybookUse = EmailKind | "offer" | "qualification" | "objection" | "account" | "startup" | "signal";

export interface Playbook {
  id: string;
  title: string;
  summary: string;
  body: string;
  /** Which emails or jobs it helps with. */
  useFor: PlaybookUse[];
  /** Signal categories it opens from (see signalCategory). */
  signals?: SignalCategory[];
  custom?: boolean;
}

export type SignalCategory = "hiring" | "ads" | "content" | "funding" | "expansion" | "tech" | "reviews" | "leadership";

export const BUILT_IN_PLAYBOOKS: readonly Playbook[] = [
  {
    id: "observation-question",
    title: "Observation, then one question",
    summary: "Open on one specific thing you saw at their company, connect it to a cost or a chance, ask one easy question.",
    useFor: ["first"],
    body: `The strongest cold email is built on one true, specific observation about the reader's company.

Shape:
1. The observation, in their terms: what you saw, where, and recently. "Your careers page lists four SDR roles opened this month."
2. What it usually means for a company like theirs, in one sentence. Say it as a pattern you have seen, not a diagnosis of them.
3. The one thing you do about it, in plain words, with a number if you have a real one.
4. One low-effort question. "Worth a look?" beats "Can we book 30 minutes Thursday?"

Rules:
- If you cannot name a real observation, do not write the email. A vague compliment is worse than silence.
- One observation. Two reads like a mail merge that tried hard.
- The observation is the subject's raw material: three or four words from it make the best subject line.`,
  },
  {
    id: "problem-agitate-solve",
    title: "Problem, agitate, solve",
    summary: "Name a problem the reader likely has, show what it costs them, offer the way out.",
    useFor: ["first", "follow_up"],
    body: `Use when you know the problem your product removes and the reader's role almost certainly lives with it.

Shape:
1. Problem: one sentence naming it the way the reader would say it to a colleague, not the way your homepage says it.
2. Agitate: what it costs, in time, money or risk. Concrete beats dramatic. "Reps re-enter every call note by hand" is enough.
3. Solve: what changes with you, and one proof point (a customer type, a number, a before and after).
4. Ask: one small next step.

Rules:
- Agitate with facts, never fear. If it reads like an ad, cut it in half.
- Tie the problem to something true about them (role, industry, a signal) or it is generic.`,
  },
  {
    id: "before-after-bridge",
    title: "Before, after, bridge",
    summary: "Describe their world today, the world after the problem is gone, and how you get them there.",
    useFor: ["first", "follow_up"],
    body: `Use when the outcome is easy to picture and you have a believable proof point.

Shape:
1. Before: their current situation in one sentence, grounded in what you know about them.
2. After: the same situation with the problem gone. Specific and modest wins over sweeping.
3. Bridge: you are how they get from one to the other, plus one line of proof.
4. A small ask.

Rules:
- The after must be something a peer company actually got. Do not promise what you cannot show.
- Keep the bridge to one sentence. The reader buys the after, not your feature list.`,
  },
  {
    id: "signal-hiring",
    title: "Opening from a hiring signal",
    summary: "Open roles show where a company is investing and what is breaking.",
    useFor: ["first", "signal"],
    signals: ["hiring"],
    body: `A job post tells you what a company is about to spend money on and often what hurts today.

- Name the role and roughly when it was posted. "Saw the RevOps opening from last week."
- Connect it to the work that role inherits. A first sales hire means no process yet; a fifth SDR means volume and ramp time.
- Offer to make the new hire faster or the gap smaller while they hire. Never imply the hire is a mistake.
- Write to the hiring manager or the person the role reports to, not the recruiter, unless you sell to recruiting.`,
  },
  {
    id: "signal-ads",
    title: "Opening from an ads signal",
    summary: "An ad pixel or running campaigns means they pay for attention today.",
    useFor: ["first", "signal"],
    signals: ["ads"],
    body: `A company running paid ads has budget, a funnel and a cost per lead they care about.

- Mention what you saw (an ad tag on the site, ads running for a term) without sounding like surveillance. "Noticed you are running search ads for X" is fine; quoting their spend is not.
- Talk about what happens after the click: landing pages, speed to lead, follow-up, conversion. That is where most of their money leaks.
- Your number, if you have one, should be in their unit: cost per lead, booked calls, pipeline.`,
  },
  {
    id: "signal-content",
    title: "Opening from a content signal",
    summary: "A stale blog or an active one both say something about their marketing.",
    useFor: ["first", "signal"],
    signals: ["content"],
    body: `- A blog that stopped months ago usually means the person who wrote it left or got pulled onto something else. Offer the outcome, not a judgement: "the last post was in March" is enough, never "your blog is dead".
- An active blog or newsletter is a door: reference one real post by its topic and connect it to what you do. Only reference a post you actually have in the facts.
- Never pretend to have read something you did not.`,
  },
  {
    id: "signal-funding",
    title: "Opening from a funding signal",
    summary: "New money means new goals, new hires and a short window to show progress.",
    useFor: ["first", "signal"],
    signals: ["funding"],
    body: `- Congratulate in five words at most, then move on. Everyone emails them the week of the announcement.
- Talk about what the round is for: hiring, a new market, a product launch. Tie your offer to hitting that goal sooner.
- Wait a few weeks after the news if you can; inboxes calm down and the plans become real.
- Use the amount or round only if it is in the facts, never from memory.`,
  },
  {
    id: "signal-expansion",
    title: "Opening from a new location or market",
    summary: "A new office, store or region means new processes and new people to equip.",
    useFor: ["first", "signal"],
    signals: ["expansion"],
    body: `- Name the place and keep it factual: "Saw the new Austin location."
- Expansion stretches whatever worked in one place. Ask, or say, what tends to break when a team goes from one site to two.
- Offer something that makes the second location run like the first.`,
  },
  {
    id: "signal-tech",
    title: "Opening from a tech stack signal",
    summary: "The tools a company runs tell you what you integrate with or replace.",
    useFor: ["first", "signal"],
    signals: ["tech"],
    body: `- If you integrate with a tool they use, lead with that: it lowers the cost of saying yes.
- If you replace one, do not attack it. Name the specific limit people hit with it at their size.
- A recent switch (a new CMS, a new CRM) means a project is underway and a budget is open. Ask how the move is going.`,
  },
  {
    id: "signal-reviews",
    title: "Opening from reviews",
    summary: "Public reviews show what their customers praise and what they complain about.",
    useFor: ["first", "signal"],
    signals: ["reviews"],
    body: `- Quote a theme, not a person: "a few recent reviews mention slow replies" is useful; naming the reviewer is not.
- Only open with complaints when you fix exactly that. Otherwise open with what customers love and how to get more of it.`,
  },
  {
    id: "signal-leadership",
    title: "Opening from a leadership change",
    summary: "A new leader reviews every tool and process in their first months.",
    useFor: ["first", "signal"],
    signals: ["leadership"],
    body: `- New leaders are expected to make changes and look for quick wins in their first ninety days.
- Write to the new person, mention the move in a few words, and offer a quick win in their area.
- Do not criticise what their predecessor chose.`,
  },
  {
    id: "follow-up",
    title: "Following up",
    summary: "Each follow-up adds one new thing; never just bump the thread.",
    useFor: ["follow_up"],
    body: `A follow-up earns its place by adding something the first email did not have.

Options, one per follow-up:
- A different angle on the same problem (cost instead of time, risk instead of growth).
- One proof point: a customer like them and what changed.
- A useful resource or a short insight they can use whether or not they reply.
- A simpler ask: from a call to a yes or no, or a pointer to the right person.

Rules:
- Shorter than the first email. Reply in the same thread so the context is right there.
- Never "just following up", "bumping this" or guilt about not replying.
- Space them out; the sequence settings decide the days.`,
  },
  {
    id: "breakup",
    title: "Closing the loop",
    summary: "The last email: say you will stop, leave the door open, ask for nothing heavy.",
    useFor: ["breakup"],
    body: `The last email in a sequence is short and gracious. It often gets the most replies because it asks for so little.

- Say plainly that this is the last note on the topic.
- Leave one easy way back: a one-word reply, or a pointer to the right person.
- No guilt, no "I guess you are not interested", no fake urgency.
- Thirty words is plenty.`,
  },
  {
    id: "objection-handling",
    title: "Handling objections",
    summary: "Hear it, ask what is behind it, answer that, check it landed.",
    useFor: ["reply", "objection"],
    body: `An objection in a reply is interest with a condition attached. Handle it in four moves:

1. Hear it: restate the concern in one line so they know you read it. No "great question".
2. Ask what is behind it when it is vague. "Not a priority" can mean timing, budget, or a bad past tool.
3. Answer the real concern with one fact or one proof point, not a pitch.
4. Check: end with a small question that confirms you answered it, or offer the next step.

Common ones:
- "We already use X": ask what they would change about it; position as complement or the fix for that gap.
- "No budget": offer the smallest version, or ask when budgets are set and follow up then.
- "Send me info": send two sentences and one link, then ask one qualifying question.
- "Not now": ask when to reach back and respect it.
- "Not interested" or any request to stop: stop. Never argue with an opt-out.`,
  },
  {
    id: "qualification",
    title: "Qualifying a lead",
    summary: "BANT for a fast read, MEDDIC for larger deals: know what you know and what you are guessing.",
    useFor: ["reply", "qualification"],
    body: `Qualify to spend time where a deal can close, not to interrogate.

BANT, the quick read:
- Budget: can they pay at your price, now or next cycle?
- Authority: is this the person who decides, or who influences?
- Need: is the problem real and felt, in their words?
- Timing: is there an event forcing a decision?

MEDDIC, for larger deals:
- Metrics: the number that improves if they buy.
- Economic buyer: who signs.
- Decision criteria and Decision process: what they compare and the steps to a yes.
- Identify pain: the specific cost of doing nothing.
- Champion: the person inside who wants this to happen.

Rules:
- Ask one qualifying question per email, woven into a useful reply.
- Write down what you learned on the contact; mark guesses as guesses.`,
  },
  {
    id: "offer-design",
    title: "Designing the offer",
    summary: "Make the first yes small, specific and valuable on its own.",
    useFor: ["offer", "first"],
    body: `The offer is what you ask for in the first email. A good one is easy to accept and useful even if they never buy.

- Pick one goal per campaign: a reply, a call, or a trial. Mixing them weakens all three.
- Lower the commitment: "worth a look?" or a 15 minute call beats a demo request.
- Give something first when you can: a short teardown, a benchmark, a list of what you found on their site.
- Make it specific to them: "a 3 point review of your pricing page" beats "a free consultation".
- When the goal is a call, decide how to book it: a booking link in replies, or proposing two times.`,
  },
  {
    id: "account-navigation",
    title: "Finding the right person",
    summary: "Write to the person who owns the problem, and at most two people per company.",
    useFor: ["account", "first"],
    body: `- Start with the owner of the problem you solve, usually one level below the top: the head of the function, not the CEO, unless the company is small.
- At a company under about 30 people, the founder is often the right person.
- Two people per company at most, with different angles. Never send the same email to both.
- If someone replies "not me", thank them, ask who owns it, and write to that person mentioning the referral only with permission.
- When a person replies, stop the sequence for everyone else at that company.`,
  },
  {
    id: "selling-to-startups",
    title: "Selling to startups",
    summary: "Founders buy speed and leverage; keep it short, concrete and cheap to try.",
    useFor: ["startup", "first", "follow_up"],
    body: `- Founders and early teams are short on time, not on ambition. Lead with time saved or revenue gained, in their stage's terms.
- Offer a trial or a small first step over a long sales process. No procurement language.
- Reference their stage only from facts (a recent round, team size, a launch).
- Startups change fast: a "not now" in March can be a yes in June. Ask when to reach back.`,
  },
];

/* ----------------------------- Selection ----------------------------- */

const CATEGORY_TOKENS: [SignalCategory, RegExp][] = [
  ["leadership", /^(ceo|cmo|cro|cto|coo|cfo|vp|exec|executive|leadership|founder|head)$/],
  ["hiring", /^(hiring|hire|hires|job|jobs|career|careers|recruiting|recruit|openings?|roles?)$/],
  ["funding", /^(funding|funded|raise|raised|round|series|seed|investment|investors?)$/],
  ["ads", /^(ads|ad|pixel|gtag|adwords|paid|ppc|campaigns?|meta|facebook|google)$/],
  ["content", /^(blog|content|posts?|newsletter|stale|articles?)$/],
  ["expansion", /^(location|locations|office|offices|expansion|expanding|branch|store|stores|market)$/],
  ["reviews", /^(reviews?|rating|ratings|trustpilot|g2|yelp|capterra)$/],
  ["tech", /^(tech|stack|technographics?|cms|crm|platform|migration|shopify|wordpress|hubspot|salesforce|webflow)$/],
];

/** Map a free-form EntitySignal code (e.g. "hiring_sdr", "ads.google") to a category. */
export function signalCategory(code: string): SignalCategory | null {
  const tokens = code.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  for (const [cat, re] of CATEGORY_TOKENS) if (tokens.some((t) => re.test(t))) return cat;
  return null;
}

export interface PlaybookContext {
  kind: EmailKind;
  signalCodes?: string[];
  /** Small company (founder-led); adds the startup playbook. */
  startup?: boolean;
  /** Whether grounded facts exist (an observation to open on). */
  hasFacts?: boolean;
  custom?: Playbook[];
}

/**
 * Pick the playbooks for one email, most relevant first, at most `max`.
 * Deterministic: the same context always yields the same playbooks.
 */
export function selectPlaybooks(ctx: PlaybookContext, max = 3): Playbook[] {
  const all = [...(ctx.custom ?? []), ...BUILT_IN_PLAYBOOKS];
  const byId = new Map(all.map((p) => [p.id, p] as const));
  const picked: Playbook[] = [];
  const add = (p: Playbook | undefined) => {
    if (p && !picked.some((x) => x.id === p.id)) picked.push(p);
  };

  // A custom playbook written for this kind of email always goes first: the
  // user's own guidance outranks ours.
  for (const p of ctx.custom ?? []) if (p.useFor.includes(ctx.kind)) add(p);

  const cats = new Set((ctx.signalCodes ?? []).map(signalCategory).filter((c): c is SignalCategory => !!c));

  if (ctx.kind === "first") {
    add(byId.get(ctx.hasFacts || cats.size ? "observation-question" : "problem-agitate-solve"));
    for (const p of all) if (p.signals?.some((s) => cats.has(s))) add(p);
    if (ctx.startup) add(byId.get("selling-to-startups"));
    add(byId.get("offer-design"));
  } else if (ctx.kind === "follow_up") {
    add(byId.get("follow-up"));
    if (ctx.startup) add(byId.get("selling-to-startups"));
    add(byId.get("before-after-bridge"));
  } else if (ctx.kind === "breakup") {
    add(byId.get("breakup"));
  } else {
    add(byId.get("objection-handling"));
    add(byId.get("qualification"));
  }
  return picked.slice(0, max);
}

/** Playbooks as prompt text, each body capped so a long custom one cannot crowd the prompt. */
export function playbooksPromptText(playbooks: Playbook[], perBody = 2500): string {
  return playbooks
    .map((p) => `## ${p.title}${p.custom ? " (the user's own playbook)" : ""}\n${p.body.slice(0, perBody)}`)
    .join("\n\n");
}

/* --------------------------- Custom playbooks ------------------------ */

export const MAX_CUSTOM_PLAYBOOKS = 50;

const USE_VALUES = ["first", "follow_up", "breakup", "reply", "lead_answer", "offer", "qualification", "objection", "account", "startup", "signal"] as const;

export const customPlaybookInput = z.object({
  id: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,59}$/, "Use lowercase letters, digits and hyphens").optional(),
  title: z.string().trim().min(1).max(120),
  summary: z.string().trim().max(400).default(""),
  body: z.string().trim().min(1).max(20000),
  useFor: z.array(z.enum(USE_VALUES)).max(11).default([]),
});
export type CustomPlaybookInput = z.input<typeof customPlaybookInput>;

function slug(title: string): string {
  return `my-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "playbook"}`;
}

/** Read stored custom playbooks, dropping anything malformed. */
export function parseCustomPlaybooks(raw: unknown): Playbook[] {
  if (!Array.isArray(raw)) return [];
  const out: Playbook[] = [];
  for (const item of raw) {
    const parsed = customPlaybookInput.safeParse(item);
    if (!parsed.success || !parsed.data.id) continue;
    out.push({ ...parsed.data, id: parsed.data.id, custom: true });
  }
  return out;
}

export async function getCustomPlaybooks(userId: string): Promise<Playbook[]> {
  const settings = await getOutreachSettings(userId);
  return parseCustomPlaybooks(settings.customPlaybooks);
}

/** Every playbook this tenant can use: theirs first, then the built-in library. */
export async function listPlaybooks(userId: string): Promise<{ id: string; title: string; summary: string; useFor: PlaybookUse[]; custom: boolean }[]> {
  const custom = await getCustomPlaybooks(userId);
  return [...custom, ...BUILT_IN_PLAYBOOKS].map((p) => ({ id: p.id, title: p.title, summary: p.summary, useFor: p.useFor, custom: !!p.custom }));
}

export async function getPlaybook(userId: string, id: string): Promise<Playbook> {
  const custom = await getCustomPlaybooks(userId);
  const found = custom.find((p) => p.id === id) ?? BUILT_IN_PLAYBOOKS.find((p) => p.id === id);
  if (!found) throw new OpError("Playbook not found", 404);
  return found;
}

async function storeCustom(userId: string, list: Playbook[]): Promise<void> {
  await getOutreachSettings(userId);
  await prisma.outreachSettings.update({
    where: { userId },
    data: { customPlaybooks: list.map(({ id, title, summary, body, useFor }) => ({ id, title, summary, body, useFor })) },
  });
}

/** Add or replace one custom playbook (human session only: REST). */
export async function saveCustomPlaybook(userId: string, input: CustomPlaybookInput): Promise<Playbook> {
  const data = customPlaybookInput.parse(input);
  const id = data.id ?? slug(data.title);
  if (BUILT_IN_PLAYBOOKS.some((p) => p.id === id)) throw new OpError("That id belongs to a built-in playbook; pick another.", 409);
  const list = await getCustomPlaybooks(userId);
  const next: Playbook = { ...data, id, custom: true };
  const idx = list.findIndex((p) => p.id === id);
  if (idx >= 0) list[idx] = next;
  else {
    if (list.length >= MAX_CUSTOM_PLAYBOOKS) throw new OpError(`At most ${MAX_CUSTOM_PLAYBOOKS} custom playbooks.`, 400);
    list.push(next);
  }
  await storeCustom(userId, list);
  return next;
}

export async function deleteCustomPlaybook(userId: string, id: string): Promise<{ deleted: boolean }> {
  const list = await getCustomPlaybooks(userId);
  const next = list.filter((p) => p.id !== id);
  if (next.length === list.length) throw new OpError("Playbook not found", 404);
  await storeCustom(userId, next);
  return { deleted: true };
}
