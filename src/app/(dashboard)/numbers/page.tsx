import { NumbersView } from "@/components/outreach/numbers-view";
import { getDbUser } from "@/lib/server-user";
import { prisma } from "@/lib/prisma";
import { listCampaigns } from "@/lib/outreach/campaign-operations";

export const dynamic = "force-dynamic";

// The filter lists come from the ops layer here; the numbers themselves are
// fetched in the browser (GET /api/numbers) so days count in local time.
export default async function NumbersPage() {
  const user = await getDbUser();
  if (!user) {
    return (
      <div className="space-y-2">
        <h1 className="sr-only">Numbers</h1>
        <p className="text-sm text-fg-tertiary">Your account is being set up. Refresh in a moment.</p>
      </div>
    );
  }
  const [campaigns, mailboxes] = await Promise.all([
    listCampaigns(user.id, { includeArchived: true }),
    prisma.mailbox.findMany({ where: { userId: user.id }, orderBy: { createdAt: "asc" }, select: { id: true, email: true } }),
  ]);
  return (
    <>
      <h1 className="sr-only">Numbers</h1>
      <NumbersView campaigns={campaigns.map((c) => ({ id: c.id, name: c.name }))} mailboxes={mailboxes} />
    </>
  );
}
