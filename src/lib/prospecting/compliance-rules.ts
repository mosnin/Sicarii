// Cold B2B email rules by jurisdiction: GUIDANCE, NOT LEGAL ADVICE.
//
// A deliberately conservative, data-driven table. Each row says what a first,
// unsolicited business email needs in that country: to a corporate address
// (b2b) and to an individual, sole trader or partnership (individual). To
// correct a rule, edit its row; nothing else reads the law.
//
// Verdicts:
//   ok_to_email     allowed without prior consent, with an opt-out and sender identity
//   consent_needed  prior consent (or a narrow exemption you must be able to show)
//   blocked         do not email
//   unknown         we do not know; treated as "not ok" by the send engine
//
// Both the sender's and the recipient's rules can apply; the stricter wins.

export type Verdict = "ok_to_email" | "consent_needed" | "blocked" | "unknown";

export const COMPLIANCE_DISCLAIMER = "Guidance, not legal advice. Check with counsel for your situation.";

export interface JurisdictionRule {
  country: string; // ISO 3166-1 alpha-2
  name: string;
  law: string;
  b2b: Verdict;
  individual: Verdict;
  // Whether this law also governs mail SENT from the country to elsewhere.
  appliesToSenders: boolean;
  note: string;
}

export const RULES: readonly JurisdictionRule[] = [
  { country: "US", name: "United States", law: "CAN-SPAM Act", b2b: "ok_to_email", individual: "ok_to_email", appliesToSenders: false, note: "Opt-out based: honest headers and subject, a working opt-out honored within 10 business days, and a postal address." },
  { country: "CA", name: "Canada", law: "CASL", b2b: "consent_needed", individual: "consent_needed", appliesToSenders: true, note: "Express or implied consent required. The published-address exemption (address conspicuously published, message relevant to the role, no 'no solicitations' notice) is narrow and must be provable." },
  { country: "GB", name: "United Kingdom", law: "PECR and UK GDPR", b2b: "ok_to_email", individual: "consent_needed", appliesToSenders: false, note: "Corporate subscribers (limited companies, LLPs) may be emailed with sender identity and an opt-out. Sole traders and partnerships need consent or the soft opt-in." },
  { country: "IE", name: "Ireland", law: "ePrivacy Regulations 2011 (S.I. 336)", b2b: "ok_to_email", individual: "consent_needed", appliesToSenders: false, note: "Business addresses may be emailed if relevant to the recipient's role, with an opt-out. Individuals need consent." },
  { country: "DE", name: "Germany", law: "UWG section 7 and GDPR", b2b: "consent_needed", individual: "consent_needed", appliesToSenders: true, note: "Courts treat unsolicited B2B email as unreasonable harassment unless consent can be presumed on concrete facts. Treat as consent required." },
  { country: "FR", name: "France", law: "CPCE L34-5 and CNIL guidance", b2b: "ok_to_email", individual: "consent_needed", appliesToSenders: false, note: "B2B email is allowed when the message relates to the recipient's role, with an opt-out. Individuals need consent." },
  { country: "NL", name: "Netherlands", law: "Telecommunicatiewet 11.7", b2b: "ok_to_email", individual: "consent_needed", appliesToSenders: false, note: "Legal entities may be emailed with an opt-out. Natural persons, including sole traders, need consent." },
  { country: "ES", name: "Spain", law: "LSSI article 21", b2b: "consent_needed", individual: "consent_needed", appliesToSenders: false, note: "Prior consent is required for commercial email, business recipients included." },
  { country: "IT", name: "Italy", law: "Privacy Code article 130", b2b: "consent_needed", individual: "consent_needed", appliesToSenders: false, note: "Prior consent is required for promotional email, business recipients included." },
  { country: "SE", name: "Sweden", law: "Marketing Act", b2b: "ok_to_email", individual: "consent_needed", appliesToSenders: false, note: "Legal persons may be emailed with an opt-out. Natural persons, including sole traders, need consent." },
  { country: "AU", name: "Australia", law: "Spam Act 2003", b2b: "consent_needed", individual: "consent_needed", appliesToSenders: true, note: "Consent required. Inferred consent from a conspicuously published business address applies only when the message relates to the role and no 'no spam' notice is shown." },
  { country: "NZ", name: "New Zealand", law: "Unsolicited Electronic Messages Act 2007", b2b: "consent_needed", individual: "consent_needed", appliesToSenders: true, note: "Consent required; deemed consent from a conspicuously published business address is narrow." },
  { country: "SG", name: "Singapore", law: "Spam Control Act", b2b: "ok_to_email", individual: "ok_to_email", appliesToSenders: false, note: "Opt-out based for unsolicited commercial email; bulk sends must be labelled <ADV> and carry an unsubscribe." },
  { country: "JP", name: "Japan", law: "Act on Regulation of Transmission of Specified Electronic Mail", b2b: "unknown", individual: "consent_needed", appliesToSenders: true, note: "Opt-in by default. An exception for addresses published for business purposes may apply; we cannot confirm it automatically." },
];

// Comprehensively sanctioned destinations: never email.
export const BLOCKED_COUNTRIES: Record<string, string> = {
  CU: "Cuba (comprehensive sanctions)",
  IR: "Iran (comprehensive sanctions)",
  KP: "North Korea (comprehensive sanctions)",
  SY: "Syria (comprehensive sanctions)",
};

const BY_CODE = new Map(RULES.map((r) => [r.country, r]));

export function ruleFor(country: string | null | undefined): JurisdictionRule | null {
  return country ? BY_CODE.get(country.toUpperCase()) ?? null : null;
}

const STRICTNESS: Record<Verdict, number> = { ok_to_email: 0, unknown: 1, consent_needed: 2, blocked: 3 };

export function stricter(a: Verdict, b: Verdict): Verdict {
  return STRICTNESS[a] >= STRICTNESS[b] ? a : b;
}

export interface VerdictResult {
  verdict: Verdict;
  reason: string;
  law: string[];
  disclaimer: string;
}

/**
 * The verdict for one recipient. `individual` is true when the recipient is
 * likely a person rather than a company mailbox (a free-mail address, or a
 * known sole trader).
 */
export function lookupVerdict(input: { senderCountry: string; recipientCountry: string | null; individual: boolean }): VerdictResult {
  const sender = input.senderCountry.toUpperCase();
  const recip = input.recipientCountry?.toUpperCase() ?? null;
  const base = { disclaimer: COMPLIANCE_DISCLAIMER };
  if (recip && BLOCKED_COUNTRIES[recip]) return { ...base, verdict: "blocked", reason: `Recipient is in ${BLOCKED_COUNTRIES[recip]}.`, law: ["Sanctions"] };
  if (BLOCKED_COUNTRIES[sender]) return { ...base, verdict: "blocked", reason: `Sender country ${BLOCKED_COUNTRIES[sender]}.`, law: ["Sanctions"] };
  if (!recip) return { ...base, verdict: "unknown", reason: "We can't tell which country the recipient is in.", law: [] };

  const rRule = ruleFor(recip);
  const kind = input.individual ? "individual" : "b2b";
  let verdict: Verdict = rRule ? rRule[kind] : "unknown";
  const reasons: string[] = [rRule ? `${rRule.name} (${rRule.law}): ${rRule.note}` : `No rule on file for recipient country ${recip}.`];
  const law = rRule ? [rRule.law] : [];

  const sRule = ruleFor(sender);
  if (sRule?.appliesToSenders && sender !== recip) {
    verdict = stricter(verdict, sRule[kind]);
    reasons.push(`Sending from ${sRule.name}: ${sRule.law} also applies. ${sRule.note}`);
    law.push(sRule.law);
  }
  return { ...base, verdict, reason: reasons.join(" "), law };
}

/* ----------------------------- recipient country ----------------------------- */

const CCTLD: Record<string, string> = {
  uk: "GB", gb: "GB", ca: "CA", de: "DE", fr: "FR", nl: "NL", es: "ES", it: "IT", ie: "IE", se: "SE",
  au: "AU", nz: "NZ", sg: "SG", jp: "JP", us: "US", at: "AT", ch: "CH", be: "BE", dk: "DK", no: "NO",
  fi: "FI", pt: "PT", pl: "PL", br: "BR", mx: "MX", in: "IN", za: "ZA", cu: "CU", ir: "IR", kp: "KP", sy: "SY",
};

/** Country from an address's ccTLD (acme.co.uk to GB); null for .com, .io and the like. */
export function countryFromDomain(domain: string | null | undefined): string | null {
  if (!domain) return null;
  const tld = domain.toLowerCase().split(".").pop() ?? "";
  return CCTLD[tld] ?? null;
}

const US_STATES = "AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC".split(" ");
const CA_PROVINCES = "AB BC MB NB NL NS NT NU ON PE QC SK YT".split(" ");
// Two-letter codes that name both a US state and a country.
const AMBIGUOUS = new Set(["CA", "DE", "IN"]);
const COUNTRY_NAMES: Record<string, string> = {
  "united states": "US", usa: "US", "u.s.": "US", "u.s.a.": "US", america: "US",
  canada: "CA", "united kingdom": "GB", uk: "GB", england: "GB", scotland: "GB", wales: "GB", "northern ireland": "GB", "great britain": "GB",
  ireland: "IE", germany: "DE", deutschland: "DE", france: "FR", netherlands: "NL", "the netherlands": "NL", holland: "NL",
  spain: "ES", "españa": "ES", italy: "IT", italia: "IT", sweden: "SE", australia: "AU", "new zealand": "NZ",
  singapore: "SG", japan: "JP", austria: "AT", switzerland: "CH", belgium: "BE", denmark: "DK", norway: "NO",
  finland: "FI", portugal: "PT", poland: "PL", brazil: "BR", mexico: "MX", india: "IN", "south africa": "ZA",
  cuba: "CU", iran: "IR", "north korea": "KP", syria: "SY",
};

/** Country from a free-text location ("Berlin, Germany", "Austin, TX", "Toronto ON"). */
export function countryFromLocation(location: string | null | undefined): string | null {
  if (!location) return null;
  const parts = location.split(/[,\n]/).map((p) => p.trim()).filter(Boolean);
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i];
    const lower = p.toLowerCase().replace(/\s+/g, " ");
    if (COUNTRY_NAMES[lower]) return COUNTRY_NAMES[lower];
    // "TX 78701", "ON M5V 2T6", "TX". Codes that are both a US state and a
    // country (CA, DE, IN) only count with a postal code that settles it.
    const m = /^([A-Z]{2})(?:\s+([\dA-Z][\dA-Z -]{2,9}))?$/.exec(p);
    if (m) {
      const code = m[1];
      const postal = m[2] ?? "";
      const usZip = /^\d{5}(-\d{4})?$/.test(postal);
      const caPostal = /^[A-Z]\d[A-Z] ?\d[A-Z]\d$/.test(postal);
      if (AMBIGUOUS.has(code)) {
        if (usZip && US_STATES.includes(code)) return "US";
        if (caPostal && CA_PROVINCES.includes(code)) return "CA";
        continue;
      }
      if (US_STATES.includes(code)) return "US";
      if (CA_PROVINCES.includes(code)) return "CA";
      if (CCTLD[code.toLowerCase()] && parts.length > 1) return CCTLD[code.toLowerCase()];
    }
  }
  // "Toronto ON" without a comma.
  const tail = /\b([A-Z]{2})\s*$/.exec(location.trim())?.[1];
  if (tail && !AMBIGUOUS.has(tail) && US_STATES.includes(tail)) return "US";
  if (tail && !AMBIGUOUS.has(tail) && CA_PROVINCES.includes(tail)) return "CA";
  return null;
}

const FREEMAIL = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.uk", "outlook.com", "hotmail.com", "hotmail.co.uk", "live.com",
  "msn.com", "icloud.com", "me.com", "aol.com", "proton.me", "protonmail.com", "gmx.de", "gmx.net", "web.de", "t-online.de",
  "orange.fr", "free.fr", "laposte.net", "libero.it", "yandex.ru", "mail.com", "zoho.com", "btinternet.com", "sky.com",
]);

export function isFreemail(domain: string | null | undefined): boolean {
  return Boolean(domain && FREEMAIL.has(domain.toLowerCase()));
}
