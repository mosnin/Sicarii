// A quote can be one complete sentence or a whole line. Detection is
// deliberately broader than evidence. Only exact, current text gets credit.
export type Copy = { subject: string; body: string };
type Field = keyof Copy;
type Span = { field: Field; start: number; end: number };
type Candidate = Span & { text: string };
type Line = { entire: Candidate; parts: Candidate[] };
export type Quote = { id: string; url: string; expiresAt: string };
export const reasons = {
  measurement: "Use a reviewed statement for a price, percentage or measured result.",
  reference: "Confirm the customer, endorsement or partnership with an approved statement.",
  promise: "Remove the guarantee or use the exact approved statement.",
  comparison: "Check the ranking, certification or performance comparison.",
  result: "Use a reviewed statement for a claimed result.",
  unavailable: "The source has expired, was withdrawn or is unavailable. Replace or remove the claim.",
  too_long: "Shorten the message so every statement can be checked.",
  hidden: "Remove hidden formatting from the message and review the visible words.",
} as const;
export type Reason = keyof typeof reasons;
export type Finding = Span & ({ issue: Reason } | { quote: Quote });
export type Assessment = { state: "needs_proof" | "matched" | "unflagged"; findings: Finding[] };
const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
const hidden =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/u;

// These English indicators are a review aid. Absence of a match cannot
// establish truth, consent, eligibility or permission to send.
export function indicator(raw: string): Reason | undefined {
  const text = raw
    .normalize("NFKC")
    .replace(/[\p{Cf}*_]/gu, "")
    .replace(/\s+/gu, " ")
    .toLowerCase();
  if (
    /\b(?:guarantee(?:s|d)?|risk[- ]free|fail[- ]proof|no risk|money[- ]back|zero risk|always deliver)\b/.test(
      text,
    )
  )
    return "promise";
  if (
    /\b(?:trusted by|used by|chosen by|endorsed by|partner(?:s|ed)? with|(?:our|happy) (?:clients|customers) (?:include|are|say)|work(?:ed|ing)? with (?:the team at|companies (?:like|such as)))\b/.test(
      text,
    )
  )
    return "reference";
  if (
    /(?:\p{N}\s*[%‰]|\p{N}\s*(?:times|percent|x\b|×)|\p{Sc}\s*\p{N}|\p{N}\s*(?:k|m|bn)?\s*(?:usd|eur|gbp|dollars?|euros?|per (?:seat|month|year)|clients?|customers?|companies|teams?|users?|leads?|deals?|meetings?|bookings?)\b)/u.test(
      text,
    )
  )
    return "measurement";
  if (
    /\b(?:fastest|largest|most (?:popular|trusted|successful)|best[- ]in[- ]class|certified|accredited|compliant with|faster than|cheaper than|outperform(?:s|ed)?|top[- ]?\d+|number one)\b|#\s*1\b/.test(
      text,
    )
  )
    return "comparison";
  if (
    /\b(?:we|our (?:platform|team|customers|users|clients)|teams like yours|customers|clients|users|they|it)\b.{0,55}\b(?:save[sd]?|increase[ds]?|reduce[ds]?|cut|cuts|boost(?:ed|s)?|grew|doubled?|tripled?|generate[ds]?|drove|lifted|improved|delivered|booked|achieved)\b/.test(
      text,
    ) ||
    /\b(?:cut|save[sd]?|saved|grew|reduced|up|down|increase[ds]?|decrease[ds]?)\b.{0,50}\b(?:in half|by half|twofold|twice|\d+\s*(?:hours?|days?|weeks?|months?))\b/.test(
      text,
    )
  )
    return "result";
  return;
}

type Prepared = { lines: Line[]; problem?: Finding };
function excerpt(field: Field, raw: string, offset: number): Candidate {
  const start = offset + raw.length - raw.trimStart().length;
  const text = raw.trim();
  return { field, start, end: start + text.length, text };
}
export function prepareCopy(copy: Copy): Prepared {
  const lines: Line[] = [];
  let count = 0;
  for (const field of ["subject", "body"] as const) {
    const value = copy[field];
    const problem = (issue: Reason): Prepared => ({
      lines: [],
      problem: { issue, field, start: 0, end: value.length },
    });
    if (value.length > 16000) return problem("too_long");
    if (hidden.test(value)) return problem("hidden");
    for (const row of value.matchAll(/[^\n\r\u2028\u2029]+/gu)) {
      const entire = excerpt(field, row[0], row.index);
      if (!entire.text) continue;
      const parts: Candidate[] = [];
      for (const { segment, index } of segmenter.segment(entire.text)) {
        if (++count > 48) return problem("too_long");
        const part = excerpt(field, segment, entire.start + index);
        if (part.text) parts.push(part);
      }
      if (!parts.length || (parts.length === 1 && parts[0].text !== entire.text)) return problem("hidden");
      lines.push({ entire, parts });
    }
  }
  return { lines };
}

export function statements(prepared: Prepared): string[] {
  const wanted = new Set<string>();
  for (const { entire, parts } of prepared.lines) {
    for (const { text } of [entire, ...parts]) if (text.length >= 8 && text.length <= 700) wanted.add(text);
  }
  return [...wanted];
}

export function assessCopy(prepared: Prepared, sources: ReadonlyMap<string, Quote | null>): Assessment {
  if (prepared.problem) return { state: "needs_proof", findings: [prepared.problem] };
  const findings: Finding[] = [];
  for (const { entire, parts } of prepared.lines) {
    for (const { field, text, start, end } of sources.has(entire.text) ? [entire] : parts) {
      const quote = sources.get(text);
      if (quote) findings.push({ field, start, end, quote });
      else {
        const issue = quote === null ? "unavailable" : indicator(text);
        if (issue) findings.push({ field, start, end, issue });
      }
    }
  }
  return {
    state: findings.some((f) => "issue" in f) ? "needs_proof" : findings.length ? "matched" : "unflagged",
    findings,
  };
}

export function sourceIds(evidence?: Assessment) {
  return [...new Set(evidence?.findings.flatMap((f) => ("quote" in f ? [f.quote.id] : [])) ?? [])];
}
export function evidenceIssues(evidence?: Assessment) {
  return [...new Set(evidence?.findings.flatMap((f) => ("issue" in f ? [f.issue] : [])) ?? [])].map(
    (issue) => ({
      code: "proof_" + issue,
      message: reasons[issue],
    }),
  );
}

// Leave the stamp of existing unflagged mail intact. Include the offsets,
// source IDs, expiry and destination of every recognized quotation.
export function evidenceParts(evidence?: Assessment) {
  return evidence?.findings.length ? ["statements-v1", evidence.findings] : [];
}

// A style edit must leave reviewed wording and measurable statements in
// place. Check whole sentences so quoting a true number in a different
// assertion cannot count as preserving the claim. This is an extra guard,
// independent of approval and the final source check in dispatch.
export function preservesEvidence(original: string, edited: string, knowledge?: string | null) {
  const quoted = new Set<string>();
  if (knowledge) {
    try {
      const parsed: unknown = JSON.parse(knowledge);
      if (
        parsed &&
        typeof parsed === "object" &&
        "reviewedClaims" in parsed &&
        Array.isArray(parsed.reviewedClaims)
      ) {
        for (const claim of parsed.reviewedClaims) {
          if (typeof claim?.statement === "string") quoted.add(claim.statement);
        }
      }
    } catch {
      // Legacy context contains plain notes, which grant no claims.
    }
  }
  function protectedStatements(body: string) {
    const prepared = prepareCopy({ subject: "", body });
    if (prepared.problem) return null;
    const protectedText: string[] = [];
    for (const { entire, parts } of prepared.lines) {
      if (quoted.has(entire.text)) {
        protectedText.push(entire.text);
        continue;
      }
      for (const { text } of parts) {
        if (quoted.has(text) || indicator(text) || /[\p{N}\p{Sc}@]|https?:\/\/|\bwww\./iu.test(text))
          protectedText.push(text);
      }
    }
    const counts =
      body
        .toLowerCase()
        .match(
          /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|dozen|hundred|thousand|million|billion|half|twice|double|triple)\b/gu,
        ) ?? [];
    return JSON.stringify([protectedText, counts]);
  }
  const before = protectedStatements(original);
  return before !== null && before === protectedStatements(edited);
}
