// Automatic replies (Card 0020). Out-of-office notes and other machine mail
// are recognized from headers first, then from the subject in several
// languages. An auto reply is never a "real reply": it does not stop the
// sequence for colleagues and never gets a drafted answer. Out-of-office notes
// still show in "Needs you" so a human can see the person is away.

export type AutoReplyKind = "ooo" | "auto_reply";

export interface AutoReplyResult {
  kind: AutoReplyKind;
  reason: string;
}

/** Case-insensitive header lookup. */
export function header(headers: Record<string, string> | null | undefined, name: string): string | null {
  if (!headers) return null;
  const want = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() === want) return String(v ?? "");
  return null;
}

// Subject or first-line phrases that mean "I'm away".
const OOO_RE = new RegExp(
  [
    "out of (?:the )?office",
    "\\booo\\b",
    "on (?:vacation|holiday|leave|annual leave|parental leave|maternity leave|paternity leave)",
    "away from (?:the office|my desk|email)",
    "currently away",
    "limited access to (?:my )?e-?mail",
    "fuera de (?:la )?oficina",
    "de vacaciones",
    "ausente",
    "absence du bureau",
    "absent(?:e)? du bureau",
    "en cong[ée]s?",
    "abwesenheitsnotiz",
    "abwesenheit",
    "nicht im b[üu]ro",
    "au[ßs]er haus",
    "im urlaub",
    "fora do escrit[óo]rio",
    "de f[ée]rias",
    "aus[êe]ncia",
    "fuori (?:sede|ufficio)",
    "in ferie",
    "assenza",
    "מחוץ למשרד",
    "בחופשה",
    "היעדרות",
    "לא נמצא במשרד",
  ].join("|"),
  "iu",
);

const AUTO_SUBJECT_RE = new RegExp(
  [
    "automatic reply",
    "auto(?:matic)?[- ]?(?:reply|response|responder)",
    "autoreply",
    "respuesta autom[áa]tica",
    "r[ée]ponse automatique",
    "automatische antwort",
    "resposta autom[áa]tica",
    "risposta automatica",
    "תשובה אוטומטית",
    "מענה אוטומטי",
  ].join("|"),
  "iu",
);

/**
 * Detect machine-written mail. Returns null for a human reply.
 * "ooo" when the person is away; "auto_reply" for any other automated or bulk
 * mail (ticket systems, newsletters, mailing lists).
 */
export function detectAutoReply(input: {
  headers?: Record<string, string> | null;
  subject?: string | null;
  text?: string | null;
}): AutoReplyResult | null {
  const h = input.headers ?? {};
  const subject = input.subject ?? "";
  const opening = (input.text ?? "").slice(0, 400);
  const looksAway = OOO_RE.test(subject) || (AUTO_SUBJECT_RE.test(subject) && OOO_RE.test(opening));

  const autoSubmitted = header(h, "auto-submitted");
  if (autoSubmitted && autoSubmitted.trim().toLowerCase() !== "no") {
    return { kind: looksAway ? "ooo" : "auto_reply", reason: `Auto-Submitted: ${autoSubmitted.trim()}` };
  }
  if (header(h, "x-autoreply") !== null) return { kind: looksAway ? "ooo" : "auto_reply", reason: "X-Autoreply header" };
  if (header(h, "x-autorespond") !== null) return { kind: looksAway ? "ooo" : "auto_reply", reason: "X-Autorespond header" };
  const precedence = header(h, "precedence")?.trim().toLowerCase();
  if (precedence && ["auto_reply", "bulk", "junk", "list"].includes(precedence)) {
    return { kind: looksAway ? "ooo" : "auto_reply", reason: `Precedence: ${precedence}` };
  }
  // Outlook marks its own out-of-office notes this way.
  const suppress = header(h, "x-auto-response-suppress")?.toLowerCase() ?? "";
  if (/\boof\b/.test(suppress) && (looksAway || AUTO_SUBJECT_RE.test(subject))) return { kind: "ooo", reason: "Outlook out-of-office" };
  // Mailing lists and newsletters are not replies.
  if (header(h, "list-unsubscribe") !== null || header(h, "list-id") !== null) return { kind: "auto_reply", reason: "Mailing list headers" };

  if (looksAway) return { kind: "ooo", reason: "Out-of-office subject" };
  if (AUTO_SUBJECT_RE.test(subject)) return { kind: OOO_RE.test(opening) ? "ooo" : "auto_reply", reason: "Automatic reply subject" };
  return null;
}
