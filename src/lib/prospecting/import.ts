// Contact import (CSV text or JSON rows). Never sends anything.
//
// Dedupe by email within the tenant (an existing contact only has its BLANK
// fields filled, nothing is overwritten). The company is linked or created
// by DOMAIN only (from the website column, or a non-free-mail work address),
// never guessed from a company name. Suppressed addresses are skipped and
// counted. Imported addresses get emailStatus "unknown"; pass verify to check
// up to 25 of them with Bouncer (credits, charged per definite answer).

import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { createContact, updateContact } from "@/lib/crm-operations";
import { checkCreationBudget } from "@/lib/creation-guard";
import { isSuppressed, normalizeEmail, emailDomain } from "@/lib/outreach/suppression";
import { isFreemail } from "@/lib/prospecting/compliance-rules";
import { toDomain } from "@/lib/prospecting/html";
import { csvToRows, MAX_IMPORT_ROWS, type ImportRow } from "@/lib/prospecting/csv-parse";
import { verifyEmail } from "@/lib/prospecting/email-status";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const MAX_INLINE_VERIFY = 25;

export interface ImportResult {
  created: number;
  updated: number;
  skipped: number;
  suppressed: number;
  errors: { row: number; message: string }[];
  verified?: number;
  verifyNote?: string;
  unknownHeaders?: string[];
  truncated?: boolean;
}

/** Clean one row; returns an error message instead when it can't be imported. */
export function cleanRow(row: ImportRow): { ok: true; row: ImportRow & { domain: string | null } } | { ok: false; message: string } {
  const out: ImportRow = {};
  for (const [k, v] of Object.entries(row) as [keyof ImportRow, string | undefined][]) {
    if (typeof v === "string" && v.trim()) out[k] = v.trim().slice(0, k === "linkedin" || k === "website" ? 500 : 200);
  }
  if (out.email) {
    const e = normalizeEmail(out.email.replace(/^mailto:/i, ""));
    if (!EMAIL_RE.test(e)) return { ok: false, message: `Invalid email "${out.email}"` };
    out.email = e;
  }
  if (!out.email && !out.name) return { ok: false, message: "Needs at least a name or an email" };
  if (out.linkedin && !/linkedin\.com\//i.test(out.linkedin)) delete out.linkedin;
  const mailDomain = out.email ? emailDomain(out.email) : null;
  const domain = toDomain(out.website) ?? (mailDomain && !isFreemail(mailDomain) ? mailDomain : null);
  return { ok: true, row: { ...out, domain } };
}

async function entityForDomain(userId: string, domain: string, companyName: string | undefined, cache: Map<string, string>): Promise<string> {
  const hit = cache.get(domain);
  if (hit) return hit;
  const existing = await prisma.entity.findFirst({
    where: { userId, OR: [{ domain }, { domain: `www.${domain}` }] },
    select: { id: true },
  });
  const id =
    existing?.id ??
    (
      await prisma.entity.create({
        data: { userId, name: companyName || domain, domain, website: `https://${domain}`, source: "import" },
        select: { id: true },
      })
    ).id;
  cache.set(domain, id);
  return id;
}

export async function importContacts(userId: string, input: { csv?: string; rows?: ImportRow[]; verify?: boolean }): Promise<ImportResult> {
  let rows: ImportRow[];
  const result: ImportResult = { created: 0, updated: 0, skipped: 0, suppressed: 0, errors: [] };
  if (typeof input.csv === "string") {
    const parsed = csvToRows(input.csv);
    rows = parsed.rows;
    if (parsed.unknownHeaders.length) result.unknownHeaders = parsed.unknownHeaders;
    if (parsed.truncated) result.truncated = true;
  } else {
    rows = (input.rows ?? []).slice(0, MAX_IMPORT_ROWS);
    if ((input.rows ?? []).length > MAX_IMPORT_ROWS) result.truncated = true;
  }
  if (rows.length === 0) throw new OpError("No rows to import. Columns: name, email, company, title, website, linkedin, phone.", 400);

  const budget = await checkCreationBudget(userId);
  if (!budget.ok) throw new OpError(`Creation limit reached (${budget.recent} records in ${budget.windowMinutes} minutes). Try again shortly.`, 429);
  let room = budget.limit - budget.recent;

  const entityCache = new Map<string, string>();
  const seenInFile = new Set<string>();
  const toVerify: string[] = [];

  for (let i = 0; i < rows.length; i++) {
    const rowNo = i + 2; // header is row 1
    const cleaned = cleanRow(rows[i]);
    if (!cleaned.ok) {
      result.errors.push({ row: rowNo, message: cleaned.message });
      continue;
    }
    const r = cleaned.row;
    try {
      if (r.email) {
        if (seenInFile.has(r.email)) {
          result.skipped++;
          continue;
        }
        seenInFile.add(r.email);
        if ((await isSuppressed(userId, r.email)).suppressed) {
          result.suppressed++;
          continue;
        }
      }
      const existing = r.email
        ? await prisma.contact.findFirst({ where: { userId, email: { equals: r.email, mode: "insensitive" } } })
        : null;
      if (existing) {
        const patch: Record<string, string> = {};
        for (const k of ["name", "company", "title", "website", "linkedin", "phone"] as const) {
          if (r[k] && !existing[k]) patch[k] = r[k]!;
        }
        const entityId = !existing.entityId && r.domain ? await entityForDomain(userId, r.domain, r.company, entityCache) : undefined;
        if (Object.keys(patch).length === 0 && !entityId) {
          result.skipped++;
          continue;
        }
        await updateContact(userId, existing.id, { ...patch, ...(entityId ? { entityId } : {}) });
        result.updated++;
        continue;
      }
      if (room <= 1) {
        result.errors.push({ row: rowNo, message: "Creation limit reached; row not imported" });
        continue;
      }
      const entityId = r.domain ? await entityForDomain(userId, r.domain, r.company, entityCache) : null;
      const contact = await createContact(userId, {
        name: r.name ?? null,
        email: r.email ?? null,
        company: r.company ?? null,
        title: r.title ?? null,
        website: r.website ?? null,
        linkedin: r.linkedin ?? null,
        phone: r.phone ?? null,
        source: "import",
        entityId,
      });
      if (r.email) {
        await prisma.contact.update({ where: { id: contact.id }, data: { emailStatus: "unknown" } });
        if (input.verify && toVerify.length < MAX_INLINE_VERIFY) toVerify.push(contact.id);
      }
      room -= 1;
      result.created++;
    } catch (e) {
      result.errors.push({ row: rowNo, message: e instanceof OpError ? e.message : "Could not import this row" });
    }
  }

  if (input.verify) {
    let verified = 0;
    for (const id of toVerify) {
      try {
        const v = await verifyEmail(userId, id);
        if (v.charged) verified++;
      } catch (e) {
        if (e instanceof OpError && (e.status === 501 || e.status === 402)) {
          result.verifyNote = e.message;
          break;
        }
      }
    }
    result.verified = verified;
    if (!result.verifyNote && result.created > MAX_INLINE_VERIFY) {
      result.verifyNote = `Verified the first ${MAX_INLINE_VERIFY} new addresses; verify the rest from the contacts list.`;
    }
  }
  if (result.errors.length > 200) result.errors = result.errors.slice(0, 200);
  return result;
}
