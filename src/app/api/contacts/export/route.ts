import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthenticatedUser } from "@/lib/auth-utils";
import { checkRateLimit, refusal } from "@/lib/rate-limit";
import { toCsv } from "@/lib/csv";

const COLUMNS = [
  "name",
  "email",
  "phone",
  "company",
  "title",
  "website",
  "linkedin",
  "twitter",
  "instagram",
  "facebook",
  "location",
  "status",
  "source",
  "tags",
  "notes",
  "entity_name",
  "createdAt",
];

// ?ready=1 adds deliverability and fit so the file can go straight into a
// sequencer.
const READY_COLUMNS = [...COLUMNS, "emailStatus", "emailCheckedAt", "fit_score", "fit_reasons"];

function fitReasonsText(reasons: unknown): string {
  if (!Array.isArray(reasons)) return "";
  return (reasons as { label?: string; points?: number }[])
    .filter((r) => (r.points ?? 0) > 0)
    .map((r) => `${r.label} (+${r.points})`)
    .join("; ");
}

// GET /api/contacts/export - download all the user's contacts as CSV.
// ?ready=1 is the sequencer-ready file: only verified or risky addresses,
// never suppressed (opted out, bounced, by hand) or archived contacts, never
// invalid, unknown or guessed addresses; adds emailStatus and fit columns.
export async function GET(req: NextRequest) {
  try {
    const user = await getAuthenticatedUser();
    const ready = req.nextUrl.searchParams.get("ready") === "1";

    const rate = await checkRateLimit(`export:${user.id}`, 5, 60_000);
    if (!rate.success) {
      return refusal(rate, { message: "Too many requests" });
    }

    const contacts = await prisma.contact.findMany({
      where: ready
        ? { userId: user.id, email: { not: null }, emailStatus: { in: ["verified", "risky"] }, status: { not: "ARCHIVED" } }
        : { userId: user.id },
      orderBy: { createdAt: "asc" },
      select: {
        name: true,
        email: true,
        phone: true,
        company: true,
        title: true,
        website: true,
        linkedin: true,
        twitter: true,
        instagram: true,
        facebook: true,
        location: true,
        status: true,
        source: true,
        tags: true,
        notes: true,
        createdAt: true,
        emailStatus: true,
        emailCheckedAt: true,
        entity: { select: { name: true, fitScore: true, fitReasons: true } },
      },
    });

    // Suppressed addresses and domains (opt-outs, bounces, manual) never ship.
    let kept = contacts;
    if (ready) {
      const supp = await prisma.suppression.findMany({
        where: { userId: user.id, undoneAt: null, kind: { in: ["EMAIL", "DOMAIN"] } },
        select: { kind: true, value: true },
      });
      const emails = new Set(supp.filter((s) => s.kind === "EMAIL").map((s) => s.value));
      const domains = new Set(supp.filter((s) => s.kind === "DOMAIN").map((s) => s.value));
      kept = contacts.filter((c) => {
        const email = (c.email ?? "").trim().toLowerCase();
        const domain = email.slice(email.lastIndexOf("@") + 1);
        return Boolean(email) && !emails.has(email) && !domains.has(domain);
      });
    }

    const rows = kept.map(({ entity, tags, emailStatus, emailCheckedAt, ...rest }) => ({
      ...rest,
      tags: tags.join(";"),
      entity_name: entity?.name ?? "",
      ...(ready
        ? { emailStatus, emailCheckedAt, fit_score: entity?.fitScore ?? "", fit_reasons: fitReasonsText(entity?.fitReasons) }
        : {}),
    }));

    const csv = toCsv(rows, ready ? READY_COLUMNS : COLUMNS);
    const date = new Date().toISOString().slice(0, 10);

    return new NextResponse(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="scalar-contacts${ready ? "-ready" : ""}-${date}.csv"`,
      },
    });
  } catch (e) {
    if (e instanceof NextResponse) return e;
    console.error("GET /api/contacts/export", e);
    return NextResponse.json({ error: "Failed to export contacts" }, { status: 500 });
  }
}
