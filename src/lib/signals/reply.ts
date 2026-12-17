/** Classify only the author's own words. Never persist content in a signal.
 * This is a conservative English language heuristic, never a grant to contact.
 */
export type ReplyDisposition = "opt_out" | "automated" | "declined" | "buying" | "neutral";

export function classifyReply(message: { subject?: string | null; body?: string | null }): ReplyDisposition {
  const body = (message.body ?? "").split(/(?:^|\n)\s*(?:>+|on [^\n]{1,200} wrote:|from: |[- ]*original message[- ]*|--\s*$)|<blockquote\b/im, 1)[0]!;
  const clean = (s: string) => s.slice(0, 8192).normalize("NFKC").toLowerCase()
    .replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
  const authored = clean(body);
  const subject = clean(message.subject ?? "");
  const text = authored + " " + subject;
  if (/\b(?:unsubscribe|leave me alone|opt[ -]?out|remove (?:me|us)|take (?:me|us) off|stop (?:all contact|emails?|messages?|emailing|messaging|calling|contacting|sending|texting)|(?:don't|do not|never) (?:send|email|message|contact|call|text|reach out)|no (?:further|more) (?:emails?|contact|messages?))\b/.test(text)
      || /^(?:please )?stop(?:[,. ]+please)?[!. ]*$/.test(authored)
      || /^(?:re:\s*)?(?:please )?stop[!. ]*$/.test(subject)) return "opt_out";
  if (/\b(?:out of (?:the )?office|automatic reply|auto[ -]?(?:reply|response)|on (?:leave|vacation|holiday)|i(?:'m| am) (?:currently )?away|delivery (?:failure|status notification)|undeliverable|mailer[ -]daemon|mailbox (?:full|unavailable))\b/.test(text)) return "automated";
  if (/\b(?:no,? thanks|no,? thank you|not interested|no interest|not a fit|not (?:right )?now|not ready|(?:don't|do not) (?:need|want)|decline|pass for now)\b/.test(authored)) return "declined";
  // Subject lines can be inherited from outbound marketing.
  if (/\b(?:send|share|forward|provide|request|review|sign|schedule|book|arrange)\b.{0,42}\b(?:contract|agreement|quote|proposal|pricing|demo|invoice|order form)\b|\b(?:ready to (?:buy|sign|proceed)|let's (?:buy|proceed|move forward))\b/.test(authored)
      && !/\b(?:not|never|don't|won't|can't|cannot|no)\b/.test(authored)) return "buying";
  return "neutral";
}

export function isEngaged(reply: ReplyDisposition): boolean {
  return reply === "buying" || reply === "neutral";
}
