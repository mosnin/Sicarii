// CSV import parsing and row cleaning, cohort filter parsing, discovery
// estimates and the email status mapping. Prisma is mocked: nothing here
// touches a database.
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { csvToRows, parseCsv } from "@/lib/prospecting/csv-parse";
import { cleanRow } from "@/lib/prospecting/import";
import { parseRange, toCohortQuery } from "@/lib/prospecting/cohort";
import { estimateLines } from "@/lib/prospecting/estimate";
import { statusFromVerdict, readGuess } from "@/lib/prospecting/email-status";

describe("parseCsv", () => {
  it("handles quotes, doubled quotes, CRLF, BOM and newlines in quotes", () => {
    const text = '﻿name,notes\r\n"Doe, Jane","said ""hi""\nthen left"\r\nBob,plain\r\n\r\n';
    expect(parseCsv(text)).toEqual([
      ["name", "notes"],
      ["Doe, Jane", 'said "hi"\nthen left'],
      ["Bob", "plain"],
    ]);
  });
});

describe("csvToRows", () => {
  it("maps header aliases and joins first/last names", () => {
    const { rows, unknownHeaders } = csvToRows("First Name,Last Name,E-mail,Company Name,Job Title,Company Website,LinkedIn URL,Phone Number,Favorite Color\nJane,Doe,JANE@acme.com,Acme,CEO,acme.com,https://linkedin.com/in/jane,555,blue\n");
    expect(rows).toEqual([{ name: "Jane Doe", email: "JANE@acme.com", company: "Acme", title: "CEO", website: "acme.com", linkedin: "https://linkedin.com/in/jane", phone: "555" }]);
    expect(unknownHeaders).toEqual(["Favorite Color"]);
  });

  it("detects semicolon files", () => {
    expect(csvToRows("name;email\nAna;ana@b.es\n").rows).toEqual([{ name: "Ana", email: "ana@b.es" }]);
  });
});

describe("cleanRow", () => {
  it("normalizes email and derives the company domain from website or a work address", () => {
    const a = cleanRow({ name: "Jane", email: " Jane@Acme.com ", website: "https://www.acme.com/about" });
    expect(a).toEqual({ ok: true, row: { name: "Jane", email: "jane@acme.com", website: "https://www.acme.com/about", domain: "acme.com" } });
    const b = cleanRow({ email: "joe@widgets.io" });
    expect(b.ok && b.row.domain).toBe("widgets.io");
  });

  it("never derives a company from free mail or a bare company name", () => {
    const r = cleanRow({ name: "Joe", email: "joe@gmail.com", company: "Widgets Inc" });
    expect(r.ok && r.row.domain).toBeNull();
  });

  it("rejects rows with nothing to import and bad emails; drops non-LinkedIn urls", () => {
    expect(cleanRow({ company: "Acme" }).ok).toBe(false);
    expect(cleanRow({ email: "not-an-email" }).ok).toBe(false);
    const r = cleanRow({ name: "X Y", linkedin: "https://twitter.com/x" });
    expect(r.ok && r.row.linkedin).toBeUndefined();
  });
});

describe("cohort filters", () => {
  it("parses ranges with open bounds", () => {
    expect(parseRange("SERP_RANK:11:30")).toEqual({ code: "SERP_RANK", min: 11, max: 30 });
    expect(parseRange("open_roles:3:")).toEqual({ code: "OPEN_ROLES", min: 3, max: null });
    expect(parseRange("BLOG_STALE::24")).toEqual({ code: "BLOG_STALE", min: null, max: 24 });
    expect(() => parseRange("SERP_RANK::")).toThrow();
    expect(() => parseRange("SERP_RANK:30:11")).toThrow();
    expect(() => parseRange("NOT_A_SIGNAL:1:2")).toThrow();
  });

  it("builds a query from loose input and refuses contradictions", () => {
    const q = toCohortQuery({ must: ["RUNNING_GOOGLE_ADS,NO_ONLINE_BOOKING"], exclude: "INCUMBENT_AGENCY", range: ["OPEN_ROLES:1:"], page: "2", pageSize: "9999" });
    expect(q).toMatchObject({ must: ["RUNNING_GOOGLE_ADS", "NO_ONLINE_BOOKING"], exclude: ["INCUMBENT_AGENCY"], page: 2, pageSize: 500 });
    expect(() => toCohortQuery({ must: "YC_BACKED", exclude: "YC_BACKED" })).toThrow();
  });
});

describe("estimateLines", () => {
  it("prices the worst case from CREDIT_COSTS", () => {
    const e = estimateLines({ kind: "swarm", angles: 4, count: 10, contactsPerCompany: 1, enrich: ["email"], verify: true });
    // 4 angles x 12 + 40 emails x 8 + 40 verifications x 2
    expect(e.maxCredits).toBe(4 * 12 + 40 * 8 + 40 * 2);
    expect(e.maxCompanies).toBe(40);
    expect(estimateLines({ kind: "find_companies" }).maxCredits).toBe(12);
  });
});

describe("email status", () => {
  it("maps verifier verdicts", () => {
    expect(statusFromVerdict("deliverable")).toBe("verified");
    expect(statusFromVerdict("risky")).toBe("risky");
    expect(statusFromVerdict("undeliverable")).toBe("invalid");
    expect(statusFromVerdict("unknown")).toBeNull();
  });
  it("reads a stored guess", () => {
    expect(readGuess({ emailGuess: { address: "a@b.com", pattern: "first" } })?.address).toBe("a@b.com");
    expect(readGuess({})).toBeNull();
    expect(readGuess(null)).toBeNull();
  });
});
