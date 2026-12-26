import { getDbUser } from "@/lib/server-user";
import { getConversation, listConversations, type ConversationFilter, type ConversationRow } from "@/lib/outreach/conversation-operations";
import { OpError } from "@/lib/op-error";
import { InboxView, type InboxRow, type InboxThread, type InboxTab } from "@/components/outreach/inbox-view";

export const dynamic = "force-dynamic";

const TABS: InboxTab[] = ["needs_you", "replies", "awaiting", "all"];

function toRow(r: ConversationRow): InboxRow {
  return {
    key: r.contactId ?? `addr:${r.lastMessage.from}`,
    contactId: r.contactId,
    contact: r.contact,
    lastMessage: { ...r.lastMessage, at: r.lastMessage.at.toISOString() },
    needsHuman: r.needsHuman,
    state: r.state,
  };
}

async function loadThread(userId: string, contactId: string): Promise<InboxThread | null> {
  try {
    const t = await getConversation(userId, contactId);
    return { ...t, items: t.items.map((i) => ({ ...i, at: i.at.toISOString() })) };
  } catch (e) {
    if (e instanceof OpError) return null;
    throw e;
  }
}

// Server component: all four views load through the ops layer at once so the
// tabs switch instantly; a thread named in ?c= opens with the page.
export default async function InboxPage({ searchParams }: { searchParams: Promise<{ view?: string; c?: string }> }) {
  const { view, c } = await searchParams;
  const user = await getDbUser();
  if (!user) {
    return <p className="text-sm text-fg-tertiary">Your account is being set up. Refresh in a moment.</p>;
  }
  const [lists, thread] = await Promise.all([
    Promise.all(TABS.map((filter: ConversationFilter) => listConversations(user.id, { filter, limit: 100 }))),
    c ? loadThread(user.id, c) : Promise.resolve(null),
  ]);
  const [needsYou, replies, awaiting, all] = lists.map((l) => l.map(toRow));
  const initialTab: InboxTab = TABS.includes(view as InboxTab) ? (view as InboxTab) : "needs_you";

  return (
    <>
      <h1 className="sr-only">Conversations</h1>
      <InboxView
        lists={{
          needs_you: needsYou,
          replies,
          awaiting,
          all,
        }}
        initialTab={initialTab}
        initialThread={thread}
        initialContactId={thread ? (c ?? null) : null}
      />
    </>
  );
}
