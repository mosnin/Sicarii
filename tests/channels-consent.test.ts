// The texting consent gate: newest record wins (a revoke after a grant blocks,
// a tie goes to revoke), the never-contact list blocks, and quiet hours are
// 21:00 to 08:00 in the recipient's own zone.

import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { evaluateConsent, isQuietHour, latestConsent, localHour, normalizePhone } from "@/lib/channels/consent";

const t = (iso: string) => new Date(iso);
// 15:00 UTC = 10:00 in New York (EST, December): inside the allowed window.
const NOON_NY = t("2026-12-09T15:00:00Z");

describe("normalizePhone", () => {
  it("reads international and North American numbers", () => {
    expect(normalizePhone("+44 20 7946 0958")).toBe("+442079460958");
    expect(normalizePhone("(415) 555-0132")).toBe("+14155550132");
    expect(normalizePhone("1-415-555-0132")).toBe("+14155550132");
    expect(normalizePhone("0044 20 7946 0958")).toBe("+442079460958");
  });
  it("refuses to guess a country for a bare local number outside NANP", () => {
    expect(normalizePhone("020 7946 0958", "GB")).toBeNull();
    expect(normalizePhone("12")).toBeNull();
    expect(normalizePhone("")).toBeNull();
  });
});

describe("quiet hours", () => {
  it("is 21:00 to 08:00", () => {
    expect([20, 21, 23, 0, 7, 8].map(isQuietHour)).toEqual([false, true, true, true, true, false]);
  });
  it("uses the recipient's zone", () => {
    const at = t("2026-12-09T03:00:00Z");
    expect(localHour(at, "America/Los_Angeles")).toBe(19);
    expect(localHour(at, "Europe/London")).toBe(3);
    expect(localHour(at, "Not/AZone")).toBeNull();
  });
});

describe("latestConsent", () => {
  it("lets a revoke after a grant win, and a revoke win an exact tie", () => {
    const grant = { state: "granted", createdAt: t("2026-01-01T00:00:00Z") };
    const revoke = { state: "revoked", createdAt: t("2026-02-01T00:00:00Z") };
    expect(latestConsent([revoke, grant])?.state).toBe("revoked");
    const regrant = { state: "granted", createdAt: t("2026-03-01T00:00:00Z") };
    expect(latestConsent([grant, revoke, regrant])?.state).toBe("granted");
    const tieGrant = { state: "granted", createdAt: t("2026-04-01T00:00:00Z") };
    const tieRevoke = { state: "revoked", createdAt: t("2026-04-01T00:00:00Z") };
    expect(latestConsent([tieGrant, tieRevoke])?.state).toBe("revoked");
    expect(latestConsent([tieRevoke, tieGrant])?.state).toBe("revoked");
    expect(latestConsent([])).toBeNull();
  });
});

describe("evaluateConsent", () => {
  const granted = [{ state: "granted", createdAt: t("2026-11-01T00:00:00Z") }];

  it("allows a granted, unsuppressed number in the daytime", () => {
    const d = evaluateConsent({ records: granted, suppressed: false, now: NOON_NY, timeZone: "America/New_York" });
    expect(d.allowed).toBe(true);
    expect(d.localHour).toBe(10);
  });

  it("blocks with no consent on file", () => {
    const d = evaluateConsent({ records: [], suppressed: false, now: NOON_NY, timeZone: "America/New_York" });
    expect(d.blocks.map((b) => b.code)).toEqual(["no_consent"]);
  });

  it("blocks after a STOP even though a grant exists", () => {
    const records = [...granted, { state: "revoked", createdAt: t("2026-11-05T00:00:00Z") }];
    const d = evaluateConsent({ records, suppressed: false, now: NOON_NY, timeZone: "America/New_York" });
    expect(d.allowed).toBe(false);
    expect(d.consent).toBe("revoked");
  });

  it("blocks a suppressed number even with consent", () => {
    const d = evaluateConsent({ records: granted, suppressed: true, now: NOON_NY, timeZone: "America/New_York" });
    expect(d.blocks.map((b) => b.code)).toEqual(["suppressed"]);
  });

  it("blocks at night in the recipient's zone, not the server's", () => {
    // 15:00 UTC is 00:00 in Tokyo.
    const d = evaluateConsent({ records: granted, suppressed: false, now: NOON_NY, timeZone: "Asia/Tokyo" });
    expect(d.blocks.map((b) => b.code)).toEqual(["quiet_hours"]);
  });

  it("blocks when the zone is unknown rather than guessing", () => {
    const d = evaluateConsent({ records: granted, suppressed: false, now: NOON_NY, timeZone: "Mars/Olympus" });
    expect(d.blocks.map((b) => b.code)).toEqual(["unknown_timezone"]);
  });
});
