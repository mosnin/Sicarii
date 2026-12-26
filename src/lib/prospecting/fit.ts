// Deterministic fit score, 0 to 100, with the reasons that add up to it.
// Pure: the same inputs always give the same score, and every point is
// explained so a person can see why a company ranks where it does.
//
//   ICP match (industry/description vs product context keywords)  20
//   A decision maker contact                                       30
//   Best email status: verified 25, risky 12, guess 5              25
//   Hiring for a target role (10), or open roles at all (5)        10
//   Other confirmed signals, 5 each                                15

import { matchIcpTitle, DEFAULT_ICP_TITLES } from "@/lib/prospecting/team-page";

export interface FitReason {
  label: string;
  points: number;
}

export interface FitInput {
  entity: { name?: string | null; industry?: string | null; description?: string | null; tags?: string[] | null };
  productContext?: string | null;
  contacts: { title?: string | null; email?: string | null; emailStatus?: string | null }[];
  // Newest observation per code (HIRING_ROLE: any open role counts).
  signals: { code: string; num: number | null }[];
  confirmedCodes: string[];
  icpTitles?: string[];
}

const STOP = new Set(
  (
    "that this with from your their they them have will would could should about into over more most " +
    "what when where which while who whom whose than then there these those very just also only such " +
    "each other some many much make makes made help helps using used use small medium large business " +
    "businesses company companies team teams people customers customer clients client service services " +
    "product products our you are for and the who want need sell selling best simple easy work works"
  ).split(" "),
);

export function keywords(text: string | null | undefined): string[] {
  if (!text) return [];
  const words = text.toLowerCase().match(/[a-z][a-z-]{3,}/g) ?? [];
  return [...new Set(words.filter((w) => !STOP.has(w)))];
}

function stem(w: string): string {
  return w.replace(/(ies|es|s|ing|ers|er)$/, "");
}

const OTHER_EXCLUDED = new Set(["HIRING_ROLE", "OPEN_ROLES", "CONTACT_FORM_URL", "TECH_STACK"]);

export function computeFit(input: FitInput): { score: number; reasons: FitReason[] } {
  const reasons: FitReason[] = [];

  // 1. ICP match (20).
  const ctx = keywords(input.productContext).map(stem);
  if (ctx.length === 0) {
    reasons.push({ label: "No product context saved to compare against", points: 0 });
  } else {
    const entityWords = new Set(
      keywords([input.entity.industry, input.entity.description, (input.entity.tags ?? []).join(" ")].filter(Boolean).join(" ")).map(stem),
    );
    const overlap = [...new Set(ctx.filter((w) => entityWords.has(w)))];
    if (overlap.length >= 2) reasons.push({ label: `Matches your ICP: ${overlap.slice(0, 3).join(", ")}`, points: 20 });
    else if (overlap.length === 1) reasons.push({ label: `Partly matches your ICP: ${overlap[0]}`, points: 10 });
    else reasons.push({ label: "Industry does not match your product context", points: 0 });
  }

  // 2. A decision maker (30).
  const icp = input.icpTitles?.length ? input.icpTitles : DEFAULT_ICP_TITLES;
  const dm = input.contacts.find((c) => matchIcpTitle(c.title, icp));
  reasons.push(dm ? { label: `Decision maker on file: ${dm.title}`, points: 30 } : { label: "No decision maker found yet", points: 0 });

  // 3. Best email status (25 / 12 / 5).
  const statuses = new Set(input.contacts.map((c) => c.emailStatus ?? (c.email ? "unknown" : null)).filter(Boolean));
  if (statuses.has("verified")) reasons.push({ label: "Verified email", points: 25 });
  else if (statuses.has("risky")) reasons.push({ label: "Risky (catch-all) email", points: 12 });
  else if (statuses.has("guess")) reasons.push({ label: "Guessed email, not yet verified", points: 5 });
  else reasons.push({ label: "No usable email", points: 0 });

  // 4. Hiring (10, or 5 for open roles that are not target roles).
  const active = input.signals.filter((s) => s.num == null || s.num > 0);
  const confirmed = new Set(input.confirmedCodes);
  const has = (code: string) => confirmed.has(code) && active.some((s) => s.code === code);
  if (has("HIRING_ROLE")) reasons.push({ label: "Hiring for a role you target", points: 10 });
  else if (has("OPEN_ROLES")) reasons.push({ label: "Has open roles", points: 5 });

  // 5. Other confirmed signals (5 each, max 15).
  const others = [...new Set(active.map((s) => s.code))].filter((c) => confirmed.has(c) && !OTHER_EXCLUDED.has(c));
  if (others.length > 0) {
    const pts = Math.min(15, others.length * 5);
    reasons.push({ label: `Signals: ${others.slice(0, 4).join(", ").toLowerCase().replace(/_/g, " ")}`, points: pts });
  }

  const score = Math.max(0, Math.min(100, reasons.reduce((n, r) => n + r.points, 0)));
  return { score, reasons };
}
