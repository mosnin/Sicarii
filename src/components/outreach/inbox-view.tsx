"use client";

/**
 * InboxView: Conversations. Four views (Needs you, Replies, Awaiting reply,
 * All) over synced mail and the Outbox, and one thread at a time: a right
 * pane on desktop, the whole card on a phone. Inbound messages carry the
 * intent Scalar read and why, plus the opt-out rule and the words it matched.
 * Hand back, Close and Reopen are human actions (REST only). When Scalar has
 * drafted a reply, the thread links to it in the Outbox.
 */

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Bot, Checkmark, MailInbox, Open, SpinnerArc } from "@/components/jiggicons";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { CrmAvatar } from "@/components/dashboard/crm-avatar";
import { KIND_LABEL, api, contactName, fmtDateTime, intentMeta, type BadgeVariant } from "@/components/outreach/outbox-format";

export type InboxTab = "needs_you" | "replies" | "awaiting" | "all";

type Contact = { id: string; name: string | null; email: string | null; company: string | null; status: string };

export type InboxRow = {
  key: string;
  contactId: string | null;
  contact: Contact | null;
  lastMessage: { id: string; direction: string; from: string; subject: string | null; excerpt: string; at: string; intent: string | null; intentReason: string | null };
  needsHuman: boolean;
  state: string;
};

export type InboxThreadItem = {
  id: string;
  source: "outbox" | "mailbox";
  direction: "INBOUND" | "OUTBOUND";
  kind?: string;
  status?: string;
  from: string | null;
  to: string | null;
  subject: string | null;
  body: string;
  at: string;
  intent?: string | null;
  intentReason?: string | null;
  optOutRule?: string | null;
  optOutMatch?: string | null;
};

export type InboxThread = {
  contact: Contact & { entityId?: string | null };
  state: string;
  needsHuman: boolean;
  items: InboxThreadItem[];
};

const TABS: { key: InboxTab; label: string; empty: { title: string; body: string } }[] = [
  {
    key: "needs_you",
    label: "Needs you",
    empty: { title: "Nothing needs you", body: "Scalar handles what it can. Replies it can't answer on its own, escalations and form leads land here." },
  },
  { key: "replies", label: "Replies", empty: { title: "No replies yet", body: "When someone answers one of your emails, the reply shows here with what Scalar read in it." } },
  {
    key: "awaiting",
    label: "Awaiting reply",
    empty: { title: "No one to wait on", body: "Sent emails with no answer yet show here. Approve emails in the Outbox to start conversations." },
  },
  { key: "all", label: "All", empty: { title: "No mail yet", body: "Connect an inbox in Settings and Scalar reads your replies here." } },
];

const OUTBOX_STATUS: Record<string, { label: string; variant: BadgeVariant }> = {
  PENDING_APPROVAL: { label: "Draft waiting for you", variant: "primary" },
  HELD: { label: "Draft held", variant: "warning" },
  APPROVED: { label: "Approved, not sent", variant: "secondary" },
  SENDING: { label: "Sending", variant: "secondary" },
  SENT: { label: "Sent", variant: "outline" },
  MAYBE_SENT: { label: "Maybe sent", variant: "warning" },
  FAILED: { label: "Failed", variant: "destructive" },
  CANCELLED: { label: "Cancelled", variant: "secondary" },
  REJECTED: { label: "Rejected", variant: "secondary" },
};

function stateBadge(state: string, needsHuman: boolean): { label: string; variant: BadgeVariant } {
  if (state === "closed") return { label: "Closed", variant: "secondary" };
  if (state === "handed_back") return { label: "Scalar has it", variant: "outline" };
  if (needsHuman) return { label: "Needs you", variant: "warning" };
  return { label: "Open", variant: "outline" };
}

export function InboxView({
  lists,
  initialTab,
  initialThread,
  initialContactId,
}: {
  lists: Record<InboxTab, InboxRow[]>;
  initialTab: InboxTab;
  initialThread: InboxThread | null;
  initialContactId: string | null;
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [tab, setTab] = useState<InboxTab>(initialTab);
  const [selectedKey, setSelectedKey] = useState<string | null>(initialContactId);
  const [thread, setThread] = useState<InboxThread | null>(initialThread);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rows = lists[tab];
  const selectedRow = selectedKey ? (Object.values(lists).flat().find((r) => r.key === selectedKey) ?? null) : null;
  const current = TABS.find((t) => t.key === tab)!;

  function syncUrl(nextTab: InboxTab, contactId: string | null) {
    const q = new URLSearchParams();
    if (nextTab !== "needs_you") q.set("view", nextTab);
    if (contactId) q.set("c", contactId);
    const qs = q.toString();
    window.history.replaceState(null, "", qs ? `/inbox?${qs}` : "/inbox");
  }

  async function open(row: InboxRow) {
    setSelectedKey(row.key);
    setError(null);
    syncUrl(tab, row.contactId);
    if (!row.contactId) {
      setThread(null);
      return;
    }
    setLoading(true);
    const r = await api<InboxThread>(`/api/outreach/conversations/${row.contactId}`);
    setLoading(false);
    if (!r.ok || !r.data) {
      setThread(null);
      setError(r.error ?? "Couldn't load this conversation.");
      return;
    }
    setThread(r.data);
  }

  function close() {
    setSelectedKey(null);
    setThread(null);
    setError(null);
    syncUrl(tab, null);
  }

  return (
    <div className="-mx-3 -mt-5 sm:-mx-6 lg:-mx-8">
      <div className="lg:grid lg:h-[calc(100svh-3.5rem-18px)] lg:grid-cols-[minmax(300px,380px)_minmax(0,1fr)]">
        {/* List */}
        <div className={cn("min-w-0 lg:flex lg:flex-col lg:overflow-hidden lg:border-r lg:border-border", selectedKey && "max-lg:hidden")}>
          <div role="tablist" aria-label="Conversation views" className="flex gap-1 overflow-x-auto border-b border-border px-3 sm:px-6 lg:px-3">
            {TABS.map((t) => {
              const n = lists[t.key].length;
              return (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.key}
                  onClick={() => {
                    setTab(t.key);
                    syncUrl(t.key, selectedRow?.contactId ?? null);
                  }}
                  className={cn(
                    "-mb-px flex h-10 shrink-0 items-center gap-1.5 border-b-2 px-2 text-sm font-medium transition-colors",
                    tab === t.key ? "border-foreground text-foreground" : "border-transparent text-fg-tertiary hover:text-foreground",
                  )}
                >
                  {t.label}
                  <span className="tabular-nums text-fg-light">{n >= 100 ? "100+" : n}</span>
                </button>
              );
            })}
          </div>
          <div role="tabpanel" aria-label={current.label} className="min-h-0 flex-1 lg:overflow-y-auto">
            {rows.length === 0 ? (
              <EmptyState
                icon={MailInbox}
                title={current.empty.title}
                description={current.empty.body}
                action={
                  tab === "awaiting" ? (
                    <Button size="sm" variant="outline" asChild>
                      <Link href="/outbox">Open the Outbox</Link>
                    </Button>
                  ) : tab === "all" ? (
                    <Button size="sm" variant="outline" asChild>
                      <Link href="/settings?tab=inboxes">Go to Settings</Link>
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <ul className="divide-y divide-border">
                {rows.map((r) => (
                  <li key={r.key}>
                    <ConversationButton row={r} selected={r.key === selectedKey} onOpen={() => void open(r)} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* Thread */}
        <div className={cn("min-w-0 lg:overflow-y-auto", !selectedKey && "max-lg:hidden")}>
          {!selectedKey ? (
            <div className="hidden h-full items-center justify-center lg:flex">
              <p className="text-sm text-fg-tertiary">Pick a conversation to read it.</p>
            </div>
          ) : loading ? (
            <ThreadSkeleton onBack={close} />
          ) : error ? (
            <div className="p-4 sm:p-6">
              <BackButton onBack={close} />
              <p className="mt-3 text-sm text-destructive">{error}</p>
              {selectedRow && (
                <Button size="sm" variant="outline" className="mt-2" onClick={() => void open(selectedRow)}>
                  Try again
                </Button>
              )}
            </div>
          ) : thread ? (
            <ThreadPane
              key={thread.contact.id}
              thread={thread}
              onBack={close}
              onChanged={(state, needsHuman) => {
                setThread((t) => (t ? { ...t, state, needsHuman } : t));
                startTransition(() => router.refresh());
              }}
            />
          ) : selectedRow ? (
            <div className="p-4 sm:p-6">
              <BackButton onBack={close} />
              <h2 className="mt-3 text-sm font-semibold text-foreground">{selectedRow.lastMessage.from}</h2>
              <p className="text-xs text-fg-tertiary">Not in your CRM, so Scalar left this one alone.</p>
              <p className="mt-3 whitespace-pre-wrap text-sm text-foreground">{selectedRow.lastMessage.excerpt}</p>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function ConversationButton({ row, selected, onOpen }: { row: InboxRow; selected: boolean; onOpen: () => void }) {
  const name = contactName(row.contact, row.lastMessage.from);
  const intent = intentMeta(row.lastMessage.intent);
  const outbound = row.lastMessage.direction === "OUTBOUND";
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-current={selected ? "true" : undefined}
      className={cn(
        "flex w-full cursor-pointer gap-2.5 px-3 py-2.5 text-left transition-colors sm:px-6 lg:px-3",
        selected ? "bg-pressed" : "hover:bg-hover",
        "focus-visible:bg-hover focus-visible:shadow-[inset_2px_0_0_var(--primary)] focus-visible:outline-none",
      )}
    >
      <CrmAvatar label={name} shape="circle" size={20} className="mt-0.5" />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className="min-w-0 truncate text-sm font-medium text-foreground">{name}</span>
          {row.contact?.company && <span className="min-w-0 truncate text-xs text-fg-tertiary">{row.contact.company}</span>}
          <span className="ml-auto shrink-0 text-xs tabular-nums text-fg-tertiary" suppressHydrationWarning>
            {fmtDateTime(row.lastMessage.at)}
          </span>
        </span>
        <span className="mt-1 flex min-w-0 items-center gap-1.5">
          {intent && <Badge variant={intent.variant}>{intent.label}</Badge>}
          {row.needsHuman && row.state === "open" && !intent && <Badge variant="warning">Needs you</Badge>}
          <span className="min-w-0 truncate text-xs text-fg-secondary">
            {outbound && <span className="text-fg-tertiary">You: </span>}
            {row.lastMessage.excerpt || row.lastMessage.subject || "No text"}
          </span>
        </span>
      </span>
    </button>
  );
}

function BackButton({ onBack }: { onBack: () => void }) {
  return (
    <Button size="sm" variant="ghost" onClick={onBack} className="-ml-2 lg:hidden">
      <ArrowLeft className="size-4" /> Conversations
    </Button>
  );
}

function ThreadSkeleton({ onBack }: { onBack: () => void }) {
  return (
    <div className="space-y-3 p-4 sm:p-6" aria-busy="true" aria-label="Loading conversation">
      <BackButton onBack={onBack} />
      <Skeleton className="h-5 w-48" />
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-24 w-full" />
    </div>
  );
}

function ThreadPane({
  thread,
  onBack,
  onChanged,
}: {
  thread: InboxThread;
  onBack: () => void;
  onChanged: (state: string, needsHuman: boolean) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const c = thread.contact;
  const name = contactName(c);
  const badge = stateBadge(thread.state, thread.needsHuman);
  const waitingDraft = [...thread.items].reverse().find((i) => i.source === "outbox" && (i.status === "PENDING_APPROVAL" || i.status === "HELD"));

  async function act(action: "hand_back" | "close" | "reopen") {
    setBusy(action);
    setError(null);
    const r = await api<{ state: string }>(`/api/outreach/conversations/${c.id}`, { body: { action } });
    setBusy(null);
    if (!r.ok || !r.data) return setError(r.error ?? "That didn't work. Try again.");
    onChanged(r.data.state, r.data.state === "open");
  }

  const spinner = <SpinnerArc animate="none" className="size-4 animate-spin" />;

  return (
    <article aria-label={`Conversation with ${name}`} className="pb-8">
      <header className="sticky top-[var(--sticky-top,0px)] z-10 border-b border-border bg-background/95 px-4 py-3 backdrop-blur sm:px-6 lg:top-0">
        <BackButton onBack={onBack} />
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-sm font-semibold text-foreground">{name}</h2>
              <Badge variant={badge.variant}>{badge.label}</Badge>
            </div>
            <p className="truncate text-xs text-fg-tertiary">{[c.company, c.email].filter(Boolean).join(" · ")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {thread.state === "open" ? (
              <>
                <Button size="sm" variant="outline" onClick={() => void act("hand_back")} disabled={busy !== null} title="Scalar takes this conversation over again">
                  {busy === "hand_back" ? spinner : <Bot className="size-4" />}
                  Hand back
                </Button>
                <Button size="sm" variant="outline" onClick={() => void act("close")} disabled={busy !== null}>
                  {busy === "close" ? spinner : <Checkmark className="size-4" />}
                  Close
                </Button>
              </>
            ) : (
              <Button size="sm" variant="outline" onClick={() => void act("reopen")} disabled={busy !== null}>
                {busy === "reopen" && spinner}
                Reopen
              </Button>
            )}
            <Button size="sm" variant="ghost" asChild>
              <Link href={`/crm/${c.id}`}>
                <Open className="size-4" /> Contact
              </Link>
            </Button>
          </div>
        </div>
        {error && <p className="mt-2 text-xs text-destructive">{error}</p>}
      </header>

      {waitingDraft && (
        <div className="mx-4 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border bg-surface px-3 py-2 sm:mx-6">
          <p className="text-sm text-fg-secondary">
            Scalar drafted a {waitingDraft.kind === "REPLY" ? "reply" : "next email"}.{" "}
            {waitingDraft.status === "HELD" ? "It was held and needs a look." : "It waits for your approval."}
          </p>
          <Button size="sm" asChild>
            <Link href={`/outbox?focus=${waitingDraft.id}`}>Review in Outbox</Link>
          </Button>
        </div>
      )}

      {thread.items.length === 0 ? (
        <p className="px-4 py-6 text-sm text-fg-tertiary sm:px-6">No messages with {name} yet.</p>
      ) : (
        <ol className="space-y-3 px-4 pt-3 sm:px-6">
          {thread.items.map((m) => (
            <li key={`${m.source}-${m.id}`}>
              <Message item={m} contactLabel={name} />
            </li>
          ))}
        </ol>
      )}
    </article>
  );
}

function Message({ item: m, contactLabel }: { item: InboxThreadItem; contactLabel: string }) {
  const inbound = m.direction === "INBOUND";
  const intent = inbound ? intentMeta(m.intent) : null;
  const status = m.source === "outbox" && m.status ? OUTBOX_STATUS[m.status] : null;
  return (
    <div className={cn("max-w-3xl rounded-2xl border border-border", inbound ? "bg-background" : "bg-surface lg:ml-8")}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-3 py-1.5">
        <span className="text-sm font-medium text-foreground">{inbound ? m.from || contactLabel : "You"}</span>
        {!inbound && m.kind && <span className="text-xs text-fg-tertiary">{KIND_LABEL[m.kind] ?? m.kind}</span>}
        {status && <Badge variant={status.variant}>{status.label}</Badge>}
        {intent && <Badge variant={intent.variant}>{intent.label}</Badge>}
        <span className="ml-auto text-xs tabular-nums text-fg-tertiary" suppressHydrationWarning>
          {fmtDateTime(m.at)}
        </span>
      </div>
      {(m.intentReason || m.optOutRule) && inbound && (
        <div className="space-y-0.5 border-b border-border px-3 py-1.5 text-xs text-fg-secondary">
          {m.intentReason && <p>Scalar read: {m.intentReason}</p>}
          {m.optOutRule && (
            <p>
              Opt-out rule: <span className="text-foreground">{m.optOutRule}</span>
              {m.optOutMatch && (
                <>
                  , matched <span className="text-foreground">&ldquo;{m.optOutMatch}&rdquo;</span>
                </>
              )}
              . They won&apos;t be emailed again.
            </p>
          )}
        </div>
      )}
      {m.subject && <p className="px-3 pt-2 text-sm font-medium text-foreground">{m.subject}</p>}
      <p className="whitespace-pre-wrap break-words px-3 py-2 text-sm text-foreground">{m.body || "No text"}</p>
    </div>
  );
}
