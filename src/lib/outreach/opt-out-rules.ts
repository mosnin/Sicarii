// Rule-based opt-out detection (Card 0020, gap row 16). Deterministic, written
// from scratch for Scalar: English, Spanish, French, Hebrew, German,
// Portuguese and Italian. The model is only a fallback for other languages
// (classify.ts, rule "model").
//
// Two rules of care:
// 1. Only the person's NEW words count. Quoted history, "On ... wrote:"
//    blocks, forwarded headers, signatures and our own footer (which itself
//    says "reply stop") are cut before matching.
// 2. Negations defuse a match: "please don't unsubscribe me", "no quiero darme
//    de baja", "ich will mich nicht abmelden" are not opt-outs.
// A match returns the rule id and the exact words, for the "Why?" audit.

export interface OptOutMatch {
  rule: string;
  matched: string;
}

/* ----------------------------- Text cleaning ----------------------------- */

// Attribution lines that start a quoted block, per language. Some clients wrap
// them over two lines, so callers test a line joined with the next one too.
const ATTRIBUTION_RES: RegExp[] = [
  /^on\s.+\swrote:?\s*$/i, // English
  /^el\s.+\sescribi[oó]:?\s*$/i, // Spanish
  /^le\s.+\sa\s[ée]crit\s?:?\s*$/i, // French
  /^am\s.+\sschrieb.*:\s*$/i, // German
  /^em\s.+\sescreveu:?\s*$/i, // Portuguese
  /^il\s.+\sha\sscritto:?\s*$/i, // Italian
  /^(?:ב|בתאריך\s).+(?:כתב|כתבה|נכתב)\s?:?\s*$/u, // Hebrew
];

const FORWARD_SEPARATOR_RES: RegExp[] = [
  /^-{2,}\s*(?:original message|forwarded message|mensaje original|message d'origine|urspr[üu]ngliche nachricht|mensagem original|messaggio originale)\s*-{2,}\s*$/i,
  /^_{8,}\s*$/,
  /^-{8,}\s*$/,
];

// Outlook-style header block: "From:" followed within a few lines by
// "Sent:"/"Subject:"/"To:" (and the same in other languages).
const HEADER_FROM_RE = /^\s*\*?(?:from|de|von|da|mat|מאת)\s?:\*?\s/iu;
const HEADER_NEXT_RE = /^\s*\*?(?:sent|date|subject|to|enviado|fecha|asunto|para|envoy[ée]|objet|[àa]|gesendet|betreff|an|data|assunto|inviato|oggetto|a|נשלח|נושא|אל)\s?:\*?\s/iu;

const SIGNATURE_RES: RegExp[] = [
  /^--\s?$/,
  /^sent from my\s/i,
  /^get outlook for\s/i,
  /^enviado desde mi\s/i,
  /^envoy[ée] de mon\s/i,
  /^von meinem\s.+\sgesendet/i,
  /^enviado do meu\s/i,
  /^inviato da\s/i,
  /^נשלח מה/u,
];

function squash(s: string): string {
  return s.replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Keep only the sender's own new text: drop ">" quoted lines and cut at the
 * first attribution line, forwarded-message separator, Outlook header block,
 * signature delimiter, or our own opt-out footer line.
 */
export function stripQuotedText(text: string, footerLines: (string | null | undefined)[] = []): string {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  const footers = footerLines.map((f) => (f ? squash(f) : "")).filter((f) => f.length >= 12);
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    if (t.startsWith(">")) continue;
    const joined = `${t} ${(lines[i + 1] ?? "").trim()}`.trim();
    if (ATTRIBUTION_RES.some((re) => re.test(t) || re.test(joined))) break;
    if (FORWARD_SEPARATOR_RES.some((re) => re.test(t))) break;
    if (HEADER_FROM_RE.test(t) && lines.slice(i + 1, i + 5).some((l) => HEADER_NEXT_RE.test(l))) break;
    if (SIGNATURE_RES.some((re) => re.test(t))) break;
    const sq = squash(t);
    // Our own footer (possibly wrapped over lines) marks where our quoted email starts.
    if (footers.some((f) => sq.includes(f) || (sq.length >= 12 && sq.length > f.length / 2 && f.includes(sq)))) break;
    out.push(line);
  }
  return out.join("\n").trim();
}

/* ------------------------------ Normalizing ------------------------------ */

/** Lowercase, strip accents and Hebrew points, unify apostrophes and hyphens. */
export function normalizeForRules(text: string): string {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc`\u00b4]/g, "'")
    .replace(/[\u201c\u201d\u00ab\u00bb]/g, '"')
    .replace(/[-\u2010\u2011\u2012\u2013\u2014_]+/g, " ")
    .replace(/[ \t]+/g, " ");
}

/* --------------------------------- Rules --------------------------------- */

// Letter-aware boundaries (\b is ASCII only and fails on Hebrew).
const L = "(?<![\\p{L}\\p{N}])";
const R = "(?![\\p{L}\\p{N}])";

interface Rule {
  id: string;
  re: RegExp;
}

function rule(id: string, body: string): Rule {
  return { id, re: new RegExp(`${L}(?:${body})${R}`, "gu") };
}

const EMAIL_WORDS = "e ?mails?|emails?|messages?|mails?";

const RULES: Rule[] = [
  // English
  rule("en.unsubscribe", "unsubscribe(?: me)?|unsub"),
  rule("en.remove_me", "remove (?:me|my (?:email|address|name))(?: from)?|take me off|opt (?:me )?out"),
  rule("en.stop_contacting", `stop (?:emailing|e mailing|contacting|messaging|writing to|sending (?:me )?(?:${EMAIL_WORDS}|these|this)|spamming)(?: me)?`),
  rule("en.dont_contact", "(?:do not|don't|dont|never) (?:email|e mail|contact|write to|message) me(?: again| anymore)?|leave me alone"),
  rule("en.no_more", `no more (?:${EMAIL_WORDS})|(?:don't|do not|dont) (?:send|want) (?:me )?(?:any )?(?:more )?(?:${EMAIL_WORDS})`),
  rule("en.not_interested_stop", "not interested[ ,.!]*(?:please |pls |so )?(?:stop|remove|unsubscribe|take me off)"),
  // Spanish
  rule("es.baja", "dar(?:se|me|nos)? de baja|dadme de baja|denme de baja|baja de (?:la|su|tu|esta) lista"),
  rule("es.no_escribir", "no me (?:escriba|escribas|escriban|contacte|contactes|contacten|envie|envies|envien|mande|mandes|manden)(?:n)?(?: mas)?"),
  rule("es.no_recibir", `no (?:quiero|deseo) recibir (?:mas|ningun)|dejen? de (?:escribirme|enviarme|contactarme|mandarme)|(?:eliminen|eliminarme|borrarme|borrenme|quitarme|quitenme|sacarme|saquenme) de (?:la|su|tu|esta|sus|tus) (?:lista|base)|desuscribir(?:me)?|desuscribanme`),
  // French
  rule("fr.desabonner", "desabonn(?:er|ez|e|ement)(?: moi)?|desinscri(?:re|vez|ption)(?: moi)?"),
  rule("fr.ne_plus", "ne (?:\\p{L}+ ){0,2}plus (?:\\p{L}+ ){0,2}(?:recevoir|m'ecrire|m'envoyer|me contacter|me solliciter)|ne m'(?:ecrivez|envoyez) plus|ne me (?:contactez|sollicitez) plus|arretez de m'(?:ecrire|envoyer)|arretez de me (?:contacter|solliciter)"),
  rule("fr.retirer", "(?:retirez|supprimez|enlevez) moi de|retirer mon (?:adresse|email|e mail|nom)"),
  // Hebrew (prefix letters attach to verbs, so stems carry them)
  rule("he.remove", "הסר|הסירו|להסיר|הסרה|תסירו|תסיר|תוריד(?:ו)? אותי|להוריד אותי"),
  rule("he.stop", "תפסיק(?:ו)? לשלוח|תפסיק(?:ו)? לפנות|אל תשלח(?:ו)?|אל תפנ(?:ה|ו)|לא לשלוח לי|לא רוצה לקבל"),
  // German
  rule("de.abmelden", "abmelden|abmeldung|austragen|tragen sie mich aus|abbestellen"),
  rule("de.keine_mails", `keine (?:weiteren |e )?(?:${EMAIL_WORDS}|nachrichten) mehr|nicht mehr (?:kontaktieren|anschreiben|schreiben|anmailen)|(?:hoeren|horen) sie auf(?:,)? mir zu schreiben`),
  // Portuguese
  rule("pt.descadastrar", "descadastr(?:ar|e|em|ar me|e me)|cancelar (?:a )?inscricao|remover meu (?:e mail|email|nome|endereco)|me remov(?:a|am) da lista"),
  rule("pt.parar", "(?:parem|pare) de (?:me )?(?:enviar|mandar|escrever|contatar)|nao (?:quero )?receber mais|nao me (?:envie|mande|escreva|contate)(?:m)? mais"),
  // Italian
  rule("it.cancellami", "cancellami|cancellatemi|disiscriv(?:ermi|etemi|imi|ere)|rimuov(?:etemi|imi|ere il mio (?:indirizzo|nome))"),
  rule("it.non_scrivere", "non (?:voglio )?ricevere piu|smett(?:ete|ila) di (?:scrivermi|contattarmi|inviarmi|mandarmi)|non (?:scrivermi|contattarmi|scrivetemi|contattatemi) piu"),
];

// A bare "stop" only counts when it is (nearly) the whole message, because our
// own footer tells people to reply "stop". "Can't stop smiling" is not one.
const BARE_STOP_RE = /^(?:please |pls |plz )?(?:stop|alto|basta|arret|arreter|halt|pare|parem|stopp|עצור|די)(?: please| pls| plz| it| now| thanks| thank you| merci| gracias| danke| obrigad[oa]| grazie|תודה)?[ .!]*$/u;

// Words that, just before a match in the same clause, turn it around.
const NEGATION_RE = new RegExp(
  `${L}(?:not|don't|dont|do not|didn't|never|no need to|won't|wont|wouldn't|shouldn't|no|nunca|ne|pas|jamais|nicht|kein|keine|nao|non|mai|לא|אל|אין)${R}`,
  "u",
);

function negatedBefore(text: string, index: number): boolean {
  const before = text.slice(0, index);
  // Same clause only: cut at sentence punctuation or a line break.
  const clauseStart = Math.max(...[".", "!", "?", ";", "\n", ":", ","].map((p) => before.lastIndexOf(p)));
  const clause = before.slice(clauseStart + 1);
  const lastWords = clause.trim().split(/\s+/).slice(-4).join(" ");
  return NEGATION_RE.test(lastWords);
}

/**
 * Detect an opt-out in already cleaned text (see stripQuotedText). The subject
 * is checked too unless it is a reply subject ("Re: ..."), which mostly echoes
 * our own words.
 */
export function detectOptOut(cleanText: string, subject?: string | null): OptOutMatch | null {
  const sources: string[] = [cleanText];
  if (subject && !/^\s*(?:re|aw|rv|res|sv|vs|ant|r|תגובה)\s*:/iu.test(subject)) sources.push(subject);
  for (const source of sources) {
    const text = normalizeForRules(source);
    const whole = text.trim();
    if (BARE_STOP_RE.test(whole)) return { rule: "bare_stop", matched: source.trim().slice(0, 80) };
    // Also catch "STOP" alone on the first line ("STOP\n\nthanks, Dana").
    const firstLine = whole.split("\n")[0]?.trim() ?? "";
    if (firstLine && BARE_STOP_RE.test(firstLine)) return { rule: "bare_stop", matched: firstLine.slice(0, 80) };
    for (const r of RULES) {
      r.re.lastIndex = 0;
      for (const m of text.matchAll(r.re)) {
        if (m.index === undefined) continue;
        if (negatedBefore(text, m.index)) continue;
        return { rule: r.id, matched: m[0].trim() };
      }
    }
  }
  return null;
}

/* ------------------------------- Escalation ------------------------------ */

// Legal threats, regulator complaints and spam/harassment accusations: no
// draft, straight to the human. Matching is deliberately broad: a false
// escalation costs a glance, a missed one can cost a lawsuit.
const ESCALATION_RULES: Rule[] = [
  rule("en.legal", "lawyers?|attorneys?|legal action|legal team|lawsuit|sue you|suing|sued|litigation|court|cease and desist|solicitor"),
  rule("en.complaint", "gdpr (?:complaint|request|violation)|data protection (?:authority|officer)|report (?:you|this|your company)|reporting you|ftc|can spam|ico complaint|privacy violation"),
  rule("en.abuse", "spam(?! (?:folder|filter|box|tab))|spamming|spammer|harass(?:ment|ing)?|stalking|scam"),
  rule("es.legal", "abogados?|demanda(?:r|re|remos)?|accion legal|acciones legales|denunciar|denuncia|acoso|es spam|correo basura|proteccion de datos"),
  rule("fr.legal", "avocats?|poursuites? judiciaires?|action en justice|porter plainte|plainte|harcelement|cnil|pourriel"),
  rule("he.legal", "עורך דין|עורכת דין|עו\"ד|תביעה|לתבוע|אתבע|תביעה משפטית|הטרדה|ספאם|דואר זבל|הרשות להגנת הפרטיות"),
  rule("de.legal", "anwalt|rechtsanwalt|anwaltin|abmahnung|klage|verklagen|belastigung|datenschutzbehorde"),
  rule("pt.legal", "advogad[oa]s?|processar|processo judicial|acao judicial|assedio|denunciar"),
  rule("it.legal", "avvocat[oi]|azione legale|denuncia|denunciare|molestie|garante della privacy"),
];

export function detectEscalation(cleanText: string): OptOutMatch | null {
  const text = normalizeForRules(cleanText);
  for (const r of ESCALATION_RULES) {
    r.re.lastIndex = 0;
    const m = r.re.exec(text);
    if (m) return { rule: r.id, matched: m[0].trim() };
  }
  return null;
}
