/** Classify only the author's own words. Never persist content in a signal.
 * This is a conservative English language heuristic, never a grant to contact.
 */
export type ReplyDisposition = "opt_out" | "automated" | "declined" | "buying" | "neutral";

function clean(s: string) {
  return s.slice(0, 8192).normalize("NFKC").replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ").replace(/(?:&#39;|&apos;|[’‘])/gi, "'").replace(/\s+/g, " ").trim();
}

/** The excerpt and the classifier must refer to the same authored message. */
export function authoredText(body: string | null | undefined): string {
  const plain = (body ?? "").replace(/<br\s*\/?>|<\/?(?:p|div)\b[^>]*>/gi, "\n");
  return clean(plain.split(/(?:^|\n)\s*(?:>+|&gt;|on [^\n]{1,200} wrote:|from: |[- ]*original message[- ]*|--\s*$)|<blockquote\b/im, 1)[0]!);
}

// Match direct requests, excluding quoted mail and questions about product behavior.
function withdrawsContact(text: string) {
  return /(?:^|[.!,?]\s*)(?:please )?(?:cease (?:all )?communications?(?: with (?:me|us))?|(?:stop|cease) (?:all )?outreach|quit contacting (?:me|us)|(?:don't|do not|never) get in touch(?: with (?:me|us))?|no (?:more|further) (?:phone )?calls)(?: again)?(?: please)?(?:[.!?,]|$)/.test(text);
}

export function classifyReply(message: { subject?: string | null; body?: string | null }): ReplyDisposition {
  const authored = authoredText(message.body).toLowerCase();
  const subject = clean(message.subject ?? "").toLowerCase();
  const text = authored + " " + subject;
  if (withdrawsContact(authored) || withdrawsContact(subject.replace(/^re:\s*/, ""))
      || /\b(?:unsubscribe|leave me alone|opt[ -]?out|remove (?:me|us)|take (?:me|us) off|stop (?:reaching out|following[ -]up|all contact|emails?|messages?|emailing|messaging|calling|contacting|sending|texting)|(?:don't|do not|never) (?:send|email|message|contact|call|text|reach out|follow[ -]up)|no (?:further|more) (?:emails?|contact|messages?))\b/.test(text)
      || /^(?:please )?stop(?:[,. ]+please)?[!. ]*$/.test(authored)
      || /^(?:re:\s*)?(?:please )?stop[!. ]*$/.test(subject)) return "opt_out";
  if (/\b(?:out of (?:the )?office|automatic reply|auto[ -]?(?:reply|response)|on (?:leave|vacation|holiday)|i(?:'m| am) (?:currently )?away|delivery (?:failure|status notification)|undeliverable|mailer[ -]daemon|mailbox (?:full|unavailable))\b/.test(text)) return "automated";
  if (/\b(?:(?:chose|chosen|went with|signed with|selected|decided on) (?:someone else|(?:a |an |your |our )?(?:(?:different|other|another|another's) )?(?:competitor|provider|vendor|supplier|solution))|no,? thanks|no,? thank you|not interested|no longer interested|decided against|no interest|not a fit|not (?:right )?now|not ready|(?:don't|do not) (?:need|want)(?! (?:proof|approval|a reference|references|a case study)\b)|decline|pass for now)\b/.test(authored)) return "declined";
  // Subject lines can be inherited from outbound marketing.
  if (/\b(?:send|share|forward|provide|request|review|sign|schedule|book|arrange)\b.{0,42}\b(?:contract|agreement|quote|proposal|pricing|demo|invoice|order form)\b|\b(?:ready to (?:buy|sign|proceed)|let's (?:buy|proceed|move forward))\b/.test(authored)
      && !/\b(?:not|never|don't|won't|can't|cannot|no)\b/.test(authored)) return "buying";
  return "neutral";
}

export function isEngaged(reply: ReplyDisposition): boolean {
  return reply === "buying" || reply === "neutral";
}
