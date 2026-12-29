import { adminRoute } from "@/lib/outreach/send-routes";
import { testMailbox } from "@/lib/outreach/mailbox-operations";

// POST /api/outreach/mailboxes/[id]/test - "Test connection": { ok, error? }.
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  return adminRoute("POST /api/outreach/mailboxes/[id]/test", "mailboxes-test", 10, async (_, ctx) =>
    testMailbox(ctx, (await params).id),
  );
}
