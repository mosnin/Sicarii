// Domain readiness for cold email: MX, SPF, DMARC, DKIM, domain age and the
// recent bounce rate, summed up as READY / NOT READY with plain reasons.
// DNS goes over Cloudflare's DNS-over-HTTPS JSON API and age over RDAP; both
// are fixed public hosts, and the domain is validated before any lookup.

import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { getOutreachSettings } from "@/lib/outreach/settings";

const DOH = "https://cloudflare-dns.com/dns-query";
const RDAP = "https://rdap.org/domain/";
const DKIM_SELECTORS = ["google", "selector1", "selector2", "default", "k1"];
const MIN_AGE_DAYS = 30;

export interface CheckResult {
  ok: boolean;
  detail: string;
}

export interface DeliverabilityReport {
  domain: string;
  verdict: "READY" | "NOT READY";
  reasons: string[];
  checks: {
    mx: CheckResult;
    spf: CheckResult;
    dmarc: CheckResult;
    dkim: CheckResult & { selector?: string };
    age: CheckResult & { days?: number | null };
    bounces: CheckResult & { rate?: number | null; sends?: number; bounced?: number };
  };
  checkedAt: string;
}

export function normalizeDomain(raw: string): string {
  const d = raw.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[/?#].*$/, "").replace(/\.$/, "");
  const host = d.includes("@") ? d.slice(d.lastIndexOf("@") + 1) : d;
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/.test(host)) throw new OpError("Enter a domain like example.com", 400);
  return host;
}

async function dnsTxt(name: string, type: "TXT" | "MX" | "CNAME"): Promise<string[] | null> {
  try {
    const res = await fetch(`${DOH}?name=${encodeURIComponent(name)}&type=${type}`, {
      headers: { Accept: "application/dns-json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { Status?: number; Answer?: { type: number; data: string }[] };
    if (j.Status !== 0 && j.Status !== 3) return null; // 3 = NXDOMAIN, an answer of "none"
    // TXT data comes quoted and may be split into several strings.
    return (j.Answer ?? []).map((a) => a.data.replace(/^"|"$/g, "").replace(/"\s*"/g, ""));
  } catch {
    return null;
  }
}

export function gradeSpf(txt: string[]): CheckResult {
  const spf = txt.filter((t) => /^v=spf1\b/i.test(t.trim()));
  if (spf.length === 0) return { ok: false, detail: "No SPF record." };
  if (spf.length > 1) return { ok: false, detail: `${spf.length} SPF records (there must be exactly one).` };
  const rec = spf[0].trim();
  if (/[~-]all$/i.test(rec)) return { ok: true, detail: rec };
  return { ok: false, detail: `SPF should end with ~all or -all: ${rec}` };
}

export function gradeDmarc(txt: string[]): CheckResult {
  const rec = txt.find((t) => /^v=DMARC1\b/i.test(t.trim()));
  if (!rec) return { ok: false, detail: "No DMARC record." };
  const p = rec.match(/\bp=([a-z]+)/i)?.[1]?.toLowerCase();
  if (!p) return { ok: false, detail: `DMARC has no policy (p=): ${rec}` };
  return { ok: true, detail: `p=${p}${p === "none" ? " (monitoring only, fine to start)" : ""}` };
}

export function domainAgeDays(rdap: { events?: { eventAction?: string; eventDate?: string }[] }, now = new Date()): number | null {
  const reg = rdap.events?.find((e) => e.eventAction === "registration")?.eventDate;
  if (!reg) return null;
  const t = Date.parse(reg);
  return Number.isFinite(t) ? Math.floor((now.getTime() - t) / 86_400_000) : null;
}

async function rdapAge(domain: string): Promise<number | null> {
  // RDAP is keyed by the registrable domain; try the name, then its parent.
  const labels = domain.split(".");
  for (let i = 0; i <= Math.max(0, labels.length - 2); i++) {
    const name = labels.slice(i).join(".");
    try {
      const res = await fetch(`${RDAP}${encodeURIComponent(name)}`, { headers: { Accept: "application/rdap+json" }, signal: AbortSignal.timeout(8000) });
      if (res.ok) return domainAgeDays((await res.json()) as { events?: { eventAction?: string; eventDate?: string }[] });
    } catch {
      return null;
    }
  }
  return null;
}

async function bounceStats(userId: string, maxRate: number): Promise<DeliverabilityReport["checks"]["bounces"]> {
  const since = new Date(Date.now() - 7 * 86_400_000);
  const [sends, bounced] = await Promise.all([
    prisma.outboundEmail.count({ where: { userId, status: "SENT", sentAt: { gte: since } } }),
    prisma.suppression.count({ where: { userId, reason: "bounce", createdAt: { gte: since }, undoneAt: null } }),
  ]);
  if (sends < 10) return { ok: true, detail: `Too few sends in 7 days to judge (${sends}).`, rate: null, sends, bounced };
  const rate = bounced / sends;
  return {
    ok: rate <= maxRate,
    detail: `${bounced} of ${sends} bounced in 7 days (${Math.round(rate * 1000) / 10}%).`,
    rate,
    sends,
    bounced,
  };
}

export async function checkDomain(userId: string, rawDomain: string): Promise<DeliverabilityReport> {
  const domain = normalizeDomain(rawDomain);
  const settings = await getOutreachSettings(userId);
  const [mx, txt, dmarcTxt, age, bounces, ...dkims] = await Promise.all([
    dnsTxt(domain, "MX"),
    dnsTxt(domain, "TXT"),
    dnsTxt(`_dmarc.${domain}`, "TXT"),
    rdapAge(domain),
    bounceStats(userId, settings.maxBounceRate),
    ...DKIM_SELECTORS.map(async (s) => ({ s, txt: await dnsTxt(`${s}._domainkey.${domain}`, "TXT"), cname: await dnsTxt(`${s}._domainkey.${domain}`, "CNAME") })),
  ]);

  const mxCheck: CheckResult = mx === null ? { ok: false, detail: "Could not look up MX." } : mx.length ? { ok: true, detail: mx.join(", ") } : { ok: false, detail: "No MX record: replies cannot arrive." };
  const spfCheck = txt === null ? { ok: false, detail: "Could not look up SPF." } : gradeSpf(txt);
  const dmarcCheck = dmarcTxt === null ? { ok: false, detail: "Could not look up DMARC." } : gradeDmarc(dmarcTxt);
  const dkimHit = dkims.find((d) => (d.txt ?? []).some((t) => /v=DKIM1|k=rsa|p=/i.test(t)) || (d.cname ?? []).length > 0);
  const dkimCheck = dkimHit
    ? { ok: true, detail: `Found at ${dkimHit.s}._domainkey`, selector: dkimHit.s }
    : { ok: false, detail: `No DKIM key at the common selectors (${DKIM_SELECTORS.join(", ")}). It may use a custom selector.` };
  const ageCheck =
    age === null
      ? { ok: true, detail: "Domain age unknown (RDAP had no answer).", days: null }
      : { ok: age >= MIN_AGE_DAYS, detail: `${age} days old${age < MIN_AGE_DAYS ? ` (new domains under ${MIN_AGE_DAYS} days land in spam)` : ""}.`, days: age };

  const checks = { mx: mxCheck, spf: spfCheck, dmarc: dmarcCheck, dkim: dkimCheck, age: ageCheck, bounces };
  const labels: Record<keyof typeof checks, string> = { mx: "MX", spf: "SPF", dmarc: "DMARC", dkim: "DKIM", age: "Domain age", bounces: "Bounce rate" };
  const reasons = (Object.keys(checks) as (keyof typeof checks)[]).filter((k) => !checks[k].ok).map((k) => `${labels[k]}: ${checks[k].detail}`);
  return { domain, verdict: reasons.length ? "NOT READY" : "READY", reasons, checks, checkedAt: new Date().toISOString() };
}
