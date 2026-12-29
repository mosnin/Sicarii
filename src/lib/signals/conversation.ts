import { authoredText, classifyReply } from "./reply";

export const HISTORY_LIMIT = 200;

type Message = {
  id: string;
  subject?: string | null;
  body: string | null;
  createdAt: Date;
  sentAt: Date | null;
};
type Objection = "price" | "timing" | "authority" | "trust" | "product";
const concerns: [Objection, RegExp][] = [
  ["price", /\b(?:too (?:expensive|costly|pricey)|over (?:our |my )?budget|out of (?:our |my )?budget|can't afford|cannot afford|no budget|price is too high)\b/],
  ["timing", /\b(?:revisit (?:in|next|after)|circle back (?:in|next|after)|bad time|too soon|wait until|not (?:right )?now|not ready)\b/],
  ["authority", /\b(?:need (?:my |our )?(?:boss|manager|cfo|team|board)(?:'s)? (?:to approve|approval)|need (?:internal |board )?approval|not (?:the |a )?decision maker)\b/],
  ["trust", /\b(?:need (?:a |customer )?references?|security review|security concerns?|prove (?:it|that)|need (?:proof|a case study))\b/],
  ["product", /\b(?:missing (?:a |the )?(?:feature|integration)|doesn't (?:support|integrate)|won't work with|lacks? (?:support|integration))\b/],
];

function concern(text: string): Objection | null {
  const found = new Set<Objection>();
  for (const clause of text.split(/[.?!;\n]/)) {
    if (/\b(?:not too|never too|no longer|not over|don't need|do not need|not missing|isn't too|wasn't too|no (?:security )?concerns?)\b/.test(clause)) continue;
    for (const [name, pattern] of concerns) if (pattern.test(clause)) found.add(name);
  }
  // Only offer a shortcut when the buyer raised one unambiguous category.
  return found.size === 1 ? [...found][0] : null;
}

function read(message: Message, channel: "email" | "social") {
  const body = authoredText(message.body);
  const intent = classifyReply(message);
  const text = body.toLowerCase();
  const objection = intent === "opt_out" || intent === "automated" ? null : concern(text);
  const ref = channel + ":" + message.id;
  const at = message.sentAt ?? message.createdAt;
  const request = intent !== "buying" ? null
    : /\b(?:sign|contract|agreement|order form|invoice|buy|proceed|move forward)\b/.test(text) ? "commitment"
    : /\bdemo\b/.test(text) ? "demo" : "commercial";
  return { ref, at, intent, objection, request, excerpt: body.slice(0, 140) };
}

type Signal = ReturnType<typeof read>;
const priority = { opt_out: 0, declined: 1, neutral: 2, buying: 3, automated: 4 };
const prompts = {
  price: "Check the buyer's budget and what the quoted price includes.",
  timing: "Record the buyer's timing constraint and any agreed date.",
  authority: "Identify who approves the purchase and what they need.",
  trust: "Verify which proof or security evidence the buyer needs.",
  product: "Check the requested capability against the product before promising it.",
};

function guidance(latest: Signal | undefined, incomplete: boolean) {
  if (latest?.intent === "opt_out") return ["Opted out", "The buyer opted out. Keep outreach stopped.", true] as const;
  if (incomplete) return ["Manual review", "History is incomplete. Resolve the missing context before qualifying.", true] as const;
  if (!latest) return ["No buyer evidence", "No authored buyer message is available.", true] as const;
  if (latest.intent === "declined") return ["Declined", "Review the refusal. An earlier positive message cannot qualify this deal.", true] as const;
  if (latest.objection) return ["Concern raised", prompts[latest.objection], false] as const;
  switch (latest.request) {
    case "commitment": return ["Contract or purchase", "Verify the terms, decision maker and agreed date.", false] as const;
    case "demo": return ["Demo requested", "Check whether the buyer confirmed a time and an evaluation goal.", false] as const;
    case "commercial": return ["Commercial request", "Check scope and pricing. A price request alone is not an objection.", false] as const;
    default: return ["Exploring", "Confirm the buyer's goal and next step before qualifying.", false] as const;
  }
}

/** Local review aid. Never infer a grant, change a decision or send message text to another product. */
export function analyzeConversation(
  emails: Message[], social: Message[], now: Date,
  scope?: { entryId: string; owners: ReadonlyMap<string, string | null> },
) {
  const overflow = emails.length > HISTORY_LIMIT || social.length > HISTORY_LIMIT;
  const all = [...emails.map(m => read(m, "email")), ...social.map(m => read(m, "social"))]
    .filter(m => m.excerpt || m.intent === "opt_out")
    .sort((a, b) => +b.at - +a.at || priority[a.intent] - priority[b.intent] || a.ref.localeCompare(b.ref));
  const observed = all.filter(m => m.at <= now);
  // A refusal remains buyer wide. A request already used by a different
  // purchase cannot set this purchase's suggestion, priority or evidence.
  const messages = observed.filter(m => !scope || m.intent === "opt_out" || m.intent === "declined"
    || !scope.owners.has(m.ref) || scope.owners.get(m.ref) === scope.entryId);
  const human = messages.filter(m => m.intent !== "automated");
  const stop = human.find(m => m.intent === "opt_out");
  const latest = stop ?? human[0];
  const incomplete = overflow || all.length !== observed.length
    || [...emails, ...social].some(m => (m.body?.length ?? 0) > 8192);
  const [segment, action, blocked] = guidance(latest, incomplete);
  const lastDecline = human.find(m => m.intent === "declined");
  const canQualify = (m: Signal) => !blocked && m.intent !== "automated" && m.intent !== "declined"
    && (!lastDecline || m.at > lastDecline.at);
  const focus = incomplete && !stop ? undefined : latest;
  return {
    summary: {
      segment, action, blocked, incomplete, humanReplies: human.length, automated: messages.length - human.length,
      evidence: focus?.ref ?? null, objection: focus?.objection ?? null,
    },
    messages: messages.map(m => ({
      ref: m.ref, at: m.at, excerpt: m.excerpt, intent: m.intent, objection: m.objection, canQualify: canQualify(m),
    })),
  };
}
