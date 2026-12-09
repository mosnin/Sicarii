import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { parseBounce } from "@/lib/outreach/bounce";
import { detectAutoReply } from "@/lib/outreach/auto-reply";
import { detectBooking, parseMeetingDate } from "@/lib/outreach/booking-detect";
import { proposeTimes, bookingInstruction, capWords, noDashes } from "@/lib/outreach/classify";

describe("parseBounce", () => {
  it("reads a Gmail-style DSN with a permanent failure", () => {
    const b = parseBounce({
      from: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>".match(/<(.+)>/)![1],
      subject: "Delivery Status Notification (Failure)",
      text: "Address not found\n\nYour message wasn't delivered to jordan@acme.com because the address couldn't be found.\n\nThe response was:\n550 5.1.1 The email account that you tried to reach does not exist.",
      headers: {},
    });
    expect(b).not.toBeNull();
    expect(b!.hard).toBe(true);
    expect(b!.recipient).toBe("jordan@acme.com");
    expect(b!.code).toBe("5.1.1");
  });

  it("reads a multipart/report with Final-Recipient and Status", () => {
    const b = parseBounce({
      from: "postmaster@outlook.com",
      subject: "Undeliverable: Quick question",
      text: "Reporting-MTA: dns; mx.outlook.com\nFinal-Recipient: rfc822; Sam@Example.org\nAction: failed\nStatus: 5.4.1\nDiagnostic-Code: smtp; 550 5.4.1 Recipient address rejected: Access denied",
      headers: { "Content-Type": 'multipart/report; report-type=delivery-status; boundary="x"' },
    });
    expect(b!.hard).toBe(true);
    expect(b!.recipient).toBe("sam@example.org");
  });

  it("treats a 4.x.x or mailbox-full report as soft", () => {
    const b = parseBounce({
      from: "mailer-daemon@mx.example.com",
      subject: "Delivery delayed",
      text: "Final-Recipient: rfc822; a@b.com\nStatus: 4.2.2\nMailbox full, will retry",
    });
    expect(b!.hard).toBe(false);
  });

  it("uses X-Failed-Recipients and ignores our own address in the fallback", () => {
    const b = parseBounce({
      from: "MAILER-DAEMON@mail.example.net",
      subject: "Mail delivery failed",
      text: "This message was created automatically.\nA message that you sent could not be delivered. 550 user unknown",
      headers: { "X-Failed-Recipients": "lee@target.io" },
      ownAddresses: ["me@scalar.dev"],
    });
    expect(b!.recipient).toBe("lee@target.io");
    expect(b!.hard).toBe(true);
  });

  it("does not take an ordinary reply for a bounce", () => {
    expect(parseBounce({ from: "jordan@acme.com", subject: "Re: Quick question", text: "Sounds good, call me at 5." })).toBeNull();
    // A DSN-looking subject from a person, with no status codes, is not a bounce either.
    expect(parseBounce({ from: "jordan@acme.com", subject: "Re: undeliverable package", text: "We had an issue with the courier." })).toBeNull();
  });
});

describe("detectAutoReply", () => {
  it("labels out-of-office from headers and subject", () => {
    expect(detectAutoReply({ headers: { "Auto-Submitted": "auto-replied" }, subject: "Out of Office: back Monday" })?.kind).toBe("ooo");
    expect(detectAutoReply({ headers: { "X-Autoreply": "yes" }, subject: "Automatic reply: Quick question", text: "I am on vacation until Jan 4." })?.kind).toBe("ooo");
  });

  it("recognizes out-of-office subjects in several languages without headers", () => {
    for (const s of ["Respuesta automática: fuera de la oficina", "Réponse automatique : absence du bureau", "Abwesenheitsnotiz", "Fora do escritório", "Fuori ufficio", "מחוץ למשרד"]) {
      expect(detectAutoReply({ subject: s })?.kind, s).toBe("ooo");
    }
  });

  it("labels other machine mail as auto_reply", () => {
    expect(detectAutoReply({ headers: { Precedence: "bulk" }, subject: "Our newsletter" })?.kind).toBe("auto_reply");
    expect(detectAutoReply({ headers: { "List-Unsubscribe": "<mailto:x@y>" }, subject: "Weekly digest" })?.kind).toBe("auto_reply");
    expect(detectAutoReply({ headers: { "Auto-Submitted": "auto-generated" }, subject: "Ticket #123 received" })?.kind).toBe("auto_reply");
  });

  it("leaves human replies alone", () => {
    expect(detectAutoReply({ headers: { "Auto-Submitted": "no" }, subject: "Re: Quick question", text: "Yes, let's talk" })).toBeNull();
    expect(detectAutoReply({ subject: "Re: pricing", text: "What does it cost?" })).toBeNull();
  });
});

describe("booking detection", () => {
  const now = new Date(Date.UTC(2026, 11, 9, 12)); // Wednesday
  it("detects a booking and reads a weekday and time", () => {
    const b = detectBooking("Great, I booked a time for Friday at 2pm.", now);
    expect(b?.matched).toContain("booked");
    expect(b?.startsAt?.toISOString()).toBe("2026-12-11T14:00:00.000Z");
  });

  it("reads month-name dates and leaves startsAt null when none is given", () => {
    expect(parseMeetingDate("see you on December 15 at 10:30 am", now)?.toISOString()).toBe("2026-12-15T10:30:00.000Z");
    expect(detectBooking("Calendar invite accepted, thanks", now)?.startsAt).toBeNull();
  });

  it("does not fire on a negated or future booking", () => {
    expect(detectBooking("I haven't booked yet, will do", now)).toBeNull();
    expect(detectBooking("I'll book something next week", now)).toBeNull();
  });
});

describe("writer helpers", () => {
  it("proposes three weekday times within 14 days in the sender's zone", () => {
    const times = proposeTimes(new Date(Date.UTC(2026, 11, 11, 15)), "America/New_York"); // Friday
    expect(times).toHaveLength(3);
    for (const t of times) {
      expect(t).toMatch(/^(Monday|Tuesday|Wednesday|Thursday|Friday), December \d+ at .+\(America\/New_York\)$/);
    }
    expect(times[0]).toContain("December 14"); // the Monday, two days out skips the weekend
  });

  it("uses the booking link when the offer has one", () => {
    expect(bookingInstruction({ goal: "book_call", bookingUrl: "https://cal.com/dana" }, new Date(), "UTC")).toContain("https://cal.com/dana");
    expect(bookingInstruction({ goal: "book_call" }, new Date(Date.UTC(2026, 11, 9)), "UTC")).toContain("Offer these three times");
  });

  it("caps words and removes long dashes", () => {
    const long = Array.from({ length: 200 }, (_, i) => `word${i}.`).join(" ");
    expect(capWords(long).split(/\s+/).length).toBeLessThanOrEqual(120);
    expect(noDashes("Hi \u2014 thanks \u2013 talk soon")).toBe("Hi, thanks, talk soon");
  });
});
