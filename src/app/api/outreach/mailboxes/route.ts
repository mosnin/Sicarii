import { z } from "zod";
import { adminRoute, humanRoute, parseBody } from "@/lib/outreach/send-routes";
import { connectSmtpMailbox, listMailboxes } from "@/lib/outreach/mailbox-operations";

// GET /api/outreach/mailboxes - connected inboxes (never credentials), with today's sends and cap.
export async function GET() {
  return humanRoute("GET /api/outreach/mailboxes", "mailboxes-read", 60, async ({ userId }) => ({
    mailboxes: await listMailboxes(userId),
  }));
}

const smtpSchema = z.object({
  email: z.string().trim().email().max(320),
  displayName: z.string().trim().max(200).nullable().optional(),
  smtpHost: z.string().trim().min(1).max(255),
  smtpPort: z.number().int().min(1).max(65535),
  imapHost: z.string().trim().min(1).max(255),
  imapPort: z.number().int().min(1).max(65535),
  user: z.string().min(1).max(320),
  pass: z.string().min(1).max(1000),
  secure: z.boolean().default(true),
});

// POST /api/outreach/mailboxes - connect an SMTP/IMAP inbox (login is verified before saving).
export async function POST(req: Request) {
  return adminRoute("POST /api/outreach/mailboxes", "mailboxes-connect", 10, async (_, ctx) => {
    const input = await parseBody(req, smtpSchema);
    return { mailbox: await connectSmtpMailbox(ctx, input) };
  });
}
