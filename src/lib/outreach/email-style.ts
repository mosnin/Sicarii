// The email style rules, enforced in code (Card 0020, gap row 25). Pure: no
// I/O, so the writer, the MCP lint_email tool and the tests share one check.
//
// The rules exist because a cold email that reads like a template or like a
// model wrote it gets ignored or marked as spam. Every rule is mechanical so a
// draft either passes or names exactly what to fix:
//   - no em or en dashes (or a spaced hyphen used as one), no "!"
//   - no markdown: bold, headings, bullets, numbered lists, links, code
//   - none of the phrases that mark an email as machine written
//   - a word cap per kind (first 60, follow-up 50, breakup 30, reply and lead
//     answer 120)
//   - at most one question mark
//   - the opening sentence is about the reader, never the sender
// The writer gets exactly one rewrite with the violations listed; a draft that
// still fails is dropped (rewriteOnce below).

export type EmailKind = "first" | "follow_up" | "breakup" | "reply" | "lead_answer";

export const WORD_CAPS: Record<EmailKind, number> = {
  first: 60,
  follow_up: 50,
  breakup: 30,
  reply: 120,
  lead_answer: 120,
};

export const SUBJECT_MAX_WORDS = 8;

export interface StyleViolation {
  code:
    | "empty"
    | "dash"
    | "exclamation"
    | "markdown"
    | "ai_phrase"
    | "too_long"
    | "too_many_questions"
    | "opens_with_sender"
    | "placeholder"
    | "subject_too_long"
    | "fake_reply";
  message: string;
}

export interface EmailDraft {
  subject: string;
  body: string;
}

// Phrases that mark an email as written by a template or a model. Matched
// case-insensitively on word boundaries after apostrophes are normalized.
// Our own list, grown from what makes a reader stop trusting an email.
export const AI_TELL_PHRASES: readonly string[] = [
  "i hope this email finds you well",
  "i hope this finds you well",
  "hope this finds you well",
  "hope this email finds you",
  "i hope you're doing well",
  "i hope you are doing well",
  "hope you're having a great week",
  "i trust this message finds you",
  "delve",
  "delves",
  "delving",
  "game-changer",
  "game changer",
  "game-changing",
  "leverage synergies",
  "synergy",
  "synergies",
  "in today's fast-paced",
  "fast-paced world",
  "in today's digital",
  "in the ever-evolving",
  "ever-evolving landscape",
  "i came across your",
  "came across your profile",
  "came across your company",
  "touch base",
  "touching base",
  "circle back",
  "circling back",
  "just checking in",
  "just following up",
  "just wanted to follow up",
  "just wanted to reach out",
  "i wanted to reach out",
  "i'm reaching out",
  "i am reaching out",
  "reaching out to introduce",
  "allow me to introduce",
  "i'd love to pick your brain",
  "pick your brain",
  "hop on a quick call",
  "quick call to discuss",
  "per my last email",
  "as per my last",
  "don't hesitate to reach out",
  "feel free to reach out",
  "please let me know if you have any questions",
  "looking forward to hearing from you",
  "i look forward to hearing from you",
  "revolutionize",
  "revolutionise",
  "cutting-edge",
  "state-of-the-art",
  "best-in-class",
  "world-class",
  "seamlessly",
  "seamless",
  "supercharge",
  "unlock the power",
  "unlock your",
  "unleash",
  "empower your",
  "elevate your",
  "take it to the next level",
  "next level",
  "move the needle",
  "low-hanging fruit",
  "win-win",
  "value-add",
  "paradigm shift",
  "holistic approach",
  "navigate the complexities",
  "tapestry",
  "a testament to",
  "look no further",
  "rest assured",
  "it's worth noting",
  "at the end of the day",
  "i'm excited to share",
  "thrilled to",
  "without further ado",
  "needless to say",
];

const DASH_CHARS = /[\u2012\u2013\u2014\u2015\u2E3A\u2E3B\uFE58\uFE63\uFF0D]/;
// A hyphen standing in for a dash: spaced (" - ") or doubled ("--").
const ASCII_DASH = /(\s-\s)|(--)/;
const PLACEHOLDER = /(\{\{[^}]*\}\})|(\{[a-z_ ]+\})|(\[(?:first ?name|name|company|your name|title|role|x|insert[^\]]*)\])/i;
// Openers that put the sender first. Matched on the first sentence after any
// greeting line.
const SENDER_OPENER = /^(?:i|i'm|im|i've|i'd|i'll|we|we're|we've|we'd|my|our|me|us)\b|^this is\b|^allow me\b|^let me introduce\b/i;
const GREETING_LINE = /^(?:hi|hey|hello|dear|good (?:morning|afternoon|evening)|greetings)\b(?:\s+[\w'-]+){0,3}\s*,?\s*$|^[A-Z][\w'.-]*(?: [A-Z][\w'.-]*)?,\s*$/i;

function normalize(text: string): string {
  return text.replace(/[\u2018\u2019\u02BC]/g, "'").replace(/[\u201C\u201D]/g, '"');
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const PHRASE_RES: { phrase: string; re: RegExp }[] = AI_TELL_PHRASES.map((phrase) => ({
  phrase,
  re: new RegExp(`(^|[^a-z0-9'])${escapeRegex(phrase)}(?=$|[^a-z0-9'])`, "i"),
}));

export function countWords(text: string): number {
  const t = text.trim();
  if (!t) return 0;
  return t.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

/** The phrases from AI_TELL_PHRASES found in a text (lowercase, deduped). */
export function findAiPhrases(text: string): string[] {
  const t = normalize(text);
  const hits = new Set<string>();
  for (const { phrase, re } of PHRASE_RES) if (re.test(t)) hits.add(phrase);
  return [...hits];
}

/** The body's first real sentence: the greeting line ("Hi Sam,") skipped. */
export function openingSentence(body: string): string {
  const lines = normalize(body)
    .split(/\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  let i = 0;
  if (lines[0] && GREETING_LINE.test(lines[0])) i = 1;
  let rest = lines.slice(i).join(" ");
  // A greeting run into the first sentence on one line: "Hi Sam, I noticed..."
  rest = rest.replace(/^(?:hi|hey|hello|dear)\s+[^,]{1,40},\s*/i, "");
  const m = rest.match(/^[\s\S]*?[.?!](?=\s|$)/);
  return (m ? m[0] : rest).trim();
}

function markdownViolation(text: string): string | null {
  if (/\*\*|__/.test(text)) return "bold markers (** or __)";
  if (/`/.test(text)) return "code backticks";
  if (/\[[^\]]+\]\([^)]+\)/.test(text)) return "a markdown link";
  for (const raw of text.split(/\n/)) {
    const line = raw.trim();
    if (/^#{1,6}\s/.test(line)) return "a heading line";
    if (/^[-*+\u2022\u25CF\u25AA]\s/.test(line)) return "a bullet list";
    if (/^\d{1,2}[.)]\s/.test(line)) return "a numbered list";
    if (/^>\s/.test(line)) return "a quote block";
  }
  return null;
}

/**
 * Check a draft against every rule. Returns the violations (empty = passes).
 * Only the body counts toward the word cap: the signature, opt-out line and
 * postal footer are added at send time and are not the writer's.
 */
export function lintEmail(draft: EmailDraft, kind: EmailKind): StyleViolation[] {
  const out: StyleViolation[] = [];
  const subject = normalize(draft.subject ?? "").trim();
  const body = normalize(draft.body ?? "").trim();
  const both = `${subject}\n${body}`;

  if (!body) out.push({ code: "empty", message: "The body is empty." });
  if (!subject && kind !== "reply" && kind !== "lead_answer") {
    out.push({ code: "empty", message: "The subject is empty." });
  }

  if (DASH_CHARS.test(both) || ASCII_DASH.test(both)) {
    out.push({ code: "dash", message: "Uses a dash (em, en, a spaced hyphen or --). Use a comma, a period or a colon." });
  }
  if (both.includes("!")) {
    out.push({ code: "exclamation", message: "Uses an exclamation mark. Remove it." });
  }
  const md = markdownViolation(both);
  if (md) out.push({ code: "markdown", message: `Uses markdown (${md}). Write plain sentences.` });

  const phrases = findAiPhrases(both);
  if (phrases.length) {
    out.push({ code: "ai_phrase", message: `Uses phrases that read as machine written: ${phrases.map((p) => `"${p}"`).join(", ")}.` });
  }

  if (PLACEHOLDER.test(both)) {
    out.push({ code: "placeholder", message: "Contains an unfilled placeholder such as {{first_name}} or [Company]." });
  }

  const words = countWords(body);
  const cap = WORD_CAPS[kind];
  if (words > cap) {
    out.push({ code: "too_long", message: `The body is ${words} words; the cap for this email is ${cap}.` });
  }

  const questions = (body.match(/\?/g) ?? []).length;
  if (questions > 1) {
    out.push({ code: "too_many_questions", message: `Asks ${questions} questions; ask at most one.` });
  }

  if (body) {
    const first = openingSentence(body);
    if (SENDER_OPENER.test(first)) {
      out.push({ code: "opens_with_sender", message: "The opening sentence is about the sender. Open with something about the reader." });
    }
  }

  if (subject && countWords(subject) > SUBJECT_MAX_WORDS) {
    out.push({ code: "subject_too_long", message: `The subject is over ${SUBJECT_MAX_WORDS} words.` });
  }
  if (kind === "first" && /^(re|fwd?|fw)\s*:/i.test(subject)) {
    out.push({ code: "fake_reply", message: "A first email must not pretend to be a reply or forward (Re:, Fwd:)." });
  }

  return out;
}

/** The kind of email for a sequence step (0 = first, last = breakup). */
export function kindForStep(step: number, sequenceLength: number): EmailKind {
  if (step <= 0) return "first";
  if (sequenceLength >= 2 && step >= sequenceLength - 1) return "breakup";
  return "follow_up";
}

/** Violations as numbered lines, for the rewrite prompt. */
export function describeViolations(violations: StyleViolation[]): string {
  return violations.map((v, i) => `${i + 1}. ${v.message}`).join("\n");
}

export interface RewriteResult<T extends EmailDraft> {
  /** The passing draft, or null when the retry still failed (unusable). */
  draft: T | null;
  /** The last draft produced, passing or not (for logs and previews). */
  last: T | null;
  violations: StyleViolation[];
  /** Model calls made: 1 when the first draft passed, else 2. */
  attempts: number;
}

/**
 * Write, check, and give the writer exactly one retry with the violations
 * listed. A draft that still fails is dropped: the caller counts it as
 * unusable. `write(null)` is the first attempt; `write(violations)` the retry.
 */
export async function rewriteOnce<T extends EmailDraft>(
  write: (violations: StyleViolation[] | null, previous: T | null) => Promise<T>,
  kind: EmailKind,
): Promise<RewriteResult<T>> {
  const first = await write(null, null);
  const v1 = lintEmail(first, kind);
  if (v1.length === 0) return { draft: first, last: first, violations: [], attempts: 1 };
  const second = await write(v1, first);
  const v2 = lintEmail(second, kind);
  if (v2.length === 0) return { draft: second, last: second, violations: [], attempts: 2 };
  return { draft: null, last: second, violations: v2, attempts: 2 };
}

/** The plain-language rules, for the writer prompt (kept next to the check). */
export function styleRulesText(kind: EmailKind): string {
  return [
    `Body at most ${WORD_CAPS[kind]} words. Subject at most ${SUBJECT_MAX_WORDS} words, lowercase is fine.`,
    "Plain text only: no markdown, no bullets, no numbered lists, no bold, no links in markdown form.",
    "No em dashes, no en dashes, no spaced hyphens used as dashes, no exclamation marks.",
    "At most one question mark in the whole email.",
    "The opening sentence is about the reader or their company, never about the sender (do not start with I, We, My or Our).",
    "No filler or stock phrases (no \"hope this finds you well\", \"I came across\", \"touch base\", \"circle back\", \"game changer\", \"delve\").",
    "No placeholders like {{first_name}} or [Company]: write the real value or leave it out.",
  ].join("\n");
}
