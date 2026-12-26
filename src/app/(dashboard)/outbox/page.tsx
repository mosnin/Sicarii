import { getDbUser } from "@/lib/server-user";
import { gmailComposeUrl, listOutbox } from "@/lib/outreach/outbox-operations";
import { startOfLocalDay } from "@/lib/outreach/send-window";
import { FloatIn } from "@/components/ui/float-in";
import { SendingBar } from "@/components/outreach/sending-bar";
import { loadSendingSnapshot } from "@/components/outreach/sending-bar-data";
import { OutboxQueue, type OutboxRow } from "@/components/outreach/outbox-queue";
import { holdReasonList } from "@/components/outreach/outbox-format";

export const dynamic = "force-dynamic";

type Row = Awaited<ReturnType<typeof listOutbox>>[number];

function toRow(r: Row): OutboxRow {
  return {
    id: r.id,
    kind: r.kind,
    status: r.status,
    toAddr: r.toAddr,
    subject: r.subject,
    body: r.body,
    whyPicked: r.whyPicked,
    holdReasons: holdReasonList(r.holdReasons),
    approvedBy: r.approvedBy,
    notBefore: r.notBefore?.toISOString() ?? null,
    sentAt: r.sentAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
    error: r.error,
    composeUrl: gmailComposeUrl(r, r.mailbox?.email ?? null),
    contact: { id: r.contact.id, name: r.contact.name, email: r.contact.email, company: r.contact.company, title: r.contact.title },
  };
}

// Server component: reads the Outbox and the sending state through the ops
// layer. Decisions happen in the client queue, which calls the human-only
// REST routes and refreshes this page.
export default async function OutboxPage({ searchParams }: { searchParams: Promise<{ focus?: string }> }) {
  const { focus } = await searchParams;
  const user = await getDbUser();
  if (!user) {
    return <p className="text-sm text-fg-tertiary">Your account is being set up. Refresh in a moment.</p>;
  }

  const now = new Date();
  const [snapshot, open, sent] = await Promise.all([
    loadSendingSnapshot(user.id, now),
    listOutbox(user.id, { status: ["PENDING_APPROVAL", "HELD", "APPROVED", "SENDING", "FAILED", "MAYBE_SENT"], limit: 200 }),
    listOutbox(user.id, { status: "SENT", limit: 100 }),
  ]);
  const since = startOfLocalDay(now, snapshot.window.timezone);
  const sentToday = sent.filter((r) => r.sentAt && r.sentAt >= since);

  return (
    <div className="space-y-4">
      <h1 className="sr-only">Outbox</h1>
      <FloatIn>
        <SendingBar snapshot={snapshot} />
      </FloatIn>
      <FloatIn delay={0.04}>
        <OutboxQueue rows={[...open, ...sentToday].map(toRow)} focusId={focus ?? null} autopilot={snapshot.autopilot} />
      </FloatIn>
    </div>
  );
}
