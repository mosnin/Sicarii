// CSV parsing for contact import (src/lib/csv.ts only builds CSV). RFC 4180:
// quoted fields, doubled quotes, CRLF or LF, a UTF-8 BOM, and newlines inside
// quotes. Headers are mapped to the import columns through a small alias list.

export const IMPORT_COLUMNS = ["name", "email", "company", "title", "website", "linkedin", "phone"] as const;
export type ImportColumn = (typeof IMPORT_COLUMNS)[number];
export type ImportRow = Partial<Record<ImportColumn, string>>;

export const MAX_IMPORT_ROWS = 2000;

/** Parse CSV text into rows of cells. */
export function parseCsv(text: string, delimiter = ",", strict?: {columns:number;rows:number}): string[][] {
  const src = text.replace(/^﻿/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let closed = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (strict && closed && ch !== delimiter && ch !== "\n" && ch !== "\r")
      throw new Error("Unexpected characters after a quoted value.");
    if (ch === '"' && field.length === 0) {
      quoted = true;
    } else if (ch === delimiter) {
      if (strict && row.length + 1 >= strict.columns) throw new Error("Too many columns.");
      closed = false;
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      if (strict && rows.length > strict.rows) throw new Error("Too many rows.");
      row = [];
      closed = false;
    } else {
      if (strict && ch === '"') throw new Error("Unexpected quote.");
      field += ch;
    }
  }
  if (strict && quoted) throw new Error("Unclosed quote.");
  row.push(field);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  if (strict && rows.length > strict.rows) throw new Error("Too many rows.");
  return rows;
}

const ALIASES: Record<string, ImportColumn | "first" | "last"> = {
  name: "name", "full name": "name", fullname: "name", "contact name": "name", "contact": "name", person: "name",
  "first name": "first", firstname: "first", first: "first", "given name": "first",
  "last name": "last", lastname: "last", last: "last", surname: "last", "family name": "last",
  email: "email", "e-mail": "email", "email address": "email", "work email": "email", mail: "email",
  company: "company", "company name": "company", organization: "company", organisation: "company", account: "company", business: "company",
  title: "title", "job title": "title", position: "title", role: "title",
  website: "website", "company website": "website", url: "website", domain: "website", "company domain": "website", site: "website",
  linkedin: "linkedin", "linkedin url": "linkedin", "linkedin profile": "linkedin", "person linkedin url": "linkedin",
  phone: "phone", "phone number": "phone", mobile: "phone", "mobile phone": "phone", telephone: "phone", tel: "phone",
};

function headerKey(h: string): ImportColumn | "first" | "last" | null {
  const k = h.trim().toLowerCase().replace(/[_]+/g, " ").replace(/\s+/g, " ");
  return ALIASES[k] ?? null;
}

/** Map parsed CSV (first row = header) to import rows. Unknown columns are ignored. */
export function csvToRows(text: string): { rows: ImportRow[]; unknownHeaders: string[]; truncated: boolean } {
  const firstLine = text.replace(/^﻿/, "").split(/\r?\n/, 1)[0] ?? "";
  const delimiter = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : firstLine.includes("\t") && !firstLine.includes(",") ? "\t" : ",";
  const cells = parseCsv(text, delimiter);
  if (cells.length === 0) return { rows: [], unknownHeaders: [], truncated: false };
  const header = cells[0].map(headerKey);
  const unknownHeaders = cells[0].filter((_, i) => header[i] === null).map((h) => h.trim()).filter(Boolean);
  const body = cells.slice(1);
  const truncated = body.length > MAX_IMPORT_ROWS;
  const rows = body.slice(0, MAX_IMPORT_ROWS).map((r) => {
    const out: ImportRow = {};
    let first = "";
    let last = "";
    header.forEach((key, i) => {
      const v = (r[i] ?? "").trim();
      if (!key || !v) return;
      if (key === "first") first = v;
      else if (key === "last") last = v;
      else if (!out[key]) out[key] = v;
    });
    if (!out.name && (first || last)) out.name = `${first} ${last}`.trim();
    return out;
  });
  return { rows, unknownHeaders, truncated };
}
