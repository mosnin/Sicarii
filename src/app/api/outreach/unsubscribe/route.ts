import { NextRequest, NextResponse } from "next/server";
import { checkRateLimit, clientAddress, refusal } from "@/lib/rate-limit";
import { verifyUnsubscribeToken } from "@/lib/outreach/footer";
import { optOutAddress } from "@/lib/outreach/outbox-operations";

// Public (no session): the link in every cold email's List-Unsubscribe header.
// GET never unsubscribes (link scanners prefetch URLs); it shows one button.
// POST unsubscribes: the button, and mail clients' RFC 8058 one-click POST.

function page(title: string, body: string, status = 200): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title>
<style>body{font:15px/1.5 system-ui,sans-serif;color:#1f2328;background:#fff;display:grid;place-items:center;min-height:100vh;margin:0}main{max-width:420px;padding:24px}button{font:inherit;background:#5AB0E8;color:#fff;border:0;border-radius:8px;padding:10px 16px;cursor:pointer}</style></head><body><main>${body}</main></body></html>`;
  return new NextResponse(html, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export async function GET(req: NextRequest) {
  const rate = await checkRateLimit(`unsubscribe:${clientAddress(req)}`, 60, 60_000);
  if (!rate.success) return refusal(rate, { message: "Too many requests" });
  const token = req.nextUrl.searchParams.get("t");
  const claim = verifyUnsubscribeToken(token);
  if (!claim) return page("Link not valid", "<p>This unsubscribe link is not valid. Reply to the email with \"stop\" and you will not hear from us again.</p>", 400);
  return page(
    "Unsubscribe",
    `<p>Stop all emails to <strong>${escapeHtml(claim.e)}</strong>?</p><form method="post" action="?t=${encodeURIComponent(token!)}"><button type="submit">Unsubscribe</button></form>`,
  );
}

export async function POST(req: NextRequest) {
  const rate = await checkRateLimit(`unsubscribe:${clientAddress(req)}`, 60, 60_000);
  if (!rate.success) return refusal(rate, { message: "Too many requests" });
  const claim = verifyUnsubscribeToken(req.nextUrl.searchParams.get("t"));
  if (!claim) return page("Link not valid", "<p>This unsubscribe link is not valid.</p>", 400);
  try {
    await optOutAddress(claim.u, claim.e);
  } catch (e) {
    console.error("POST /api/outreach/unsubscribe", e);
    return page("Try again", "<p>Something went wrong. Please try again, or reply \"stop\" to the email.</p>", 500);
  }
  return page("Unsubscribed", `<p>Done. <strong>${escapeHtml(claim.e)}</strong> will not get any more emails from this sender.</p>`);
}
