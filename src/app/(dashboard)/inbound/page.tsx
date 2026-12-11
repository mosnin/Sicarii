import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { FloatIn } from "@/components/ui/float-in";
import { InboundLeads, type LeadItem } from "@/components/outreach/inbound-leads";
import { InboundTexts, type TextItem } from "@/components/outreach/inbound-texts";
import { InboundMentions, type MentionItem, type WatchItem } from "@/components/outreach/inbound-mentions";
import { InboundSocial, type Playbook, type SocialDraftItem } from "@/components/outreach/inbound-social";
import { getDbUser } from "@/lib/server-user";
import { prisma } from "@/lib/prisma";
import { listLeads } from "@/lib/outreach/form-leads";
import { getTwilioStatus, listTexts } from "@/lib/channels/texting";
import { MAX_WATCHES, activeSources, listMentions, listWatches } from "@/lib/channels/mentions";
import { PLATFORM_LIMITS, SOCIAL_PLAYBOOKS, listSocialDrafts } from "@/lib/channels/social";

export const dynamic = "force-dynamic";

const TABS = ["leads", "texts", "mentions", "social"] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Record<Tab, string> = { leads: "Leads", texts: "Texts", mentions: "Mentions", social: "Social" };

// JSON round trip so Dates reach the client components as strings.
const plain = <T,>(v: unknown): T => JSON.parse(JSON.stringify(v)) as T;

export default async function InboundPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab: raw } = await searchParams;
  const tab: Tab = (TABS as readonly string[]).includes(raw ?? "") ? (raw as Tab) : "leads";
  const user = await getDbUser();

  if (!user) {
    return (
      <div className="space-y-2">
        <h1 className="sr-only">Inbound</h1>
        <p className="text-sm text-fg-tertiary">Your account is being set up. Refresh in a moment.</p>
      </div>
    );
  }

  // Waiting work per section, so the tabs say where a person is needed.
  const [newLeads, textDrafts, newMentions, socialWaiting] = await Promise.all([
    prisma.inboundLead.count({ where: { userId: user.id, status: "new" } }),
    prisma.textMessage.count({ where: { userId: user.id, direction: "OUTBOUND", status: "draft" } }),
    prisma.mention.count({ where: { userId: user.id, status: "new" } }),
    prisma.socialDraft.count({ where: { userId: user.id, status: "draft" } }),
  ]);
  const counts: Record<Tab, number> = { leads: newLeads, texts: textDrafts, mentions: newMentions, social: socialWaiting };

  return (
    <div className="space-y-4 pb-8">
      <h1 className="sr-only">Inbound</h1>
      <FloatIn delay={0}>
        <nav aria-label="Inbound sections" className="flex gap-1 overflow-x-auto border-b border-border">
          {TABS.map((t) => (
            <TabLink key={t} href={`/inbound?tab=${t}`} active={tab === t}>
              {TAB_LABEL[t]}
              {counts[t] > 0 ? <span className="tabular-nums text-fg-light">{counts[t]}</span> : null}
            </TabLink>
          ))}
        </nav>
      </FloatIn>
      <FloatIn delay={0.04}>
        <Section tab={tab} userId={user.id} />
      </FloatIn>
    </div>
  );
}

async function Section({ tab, userId }: { tab: Tab; userId: string }) {
  if (tab === "leads") {
    const leads = await listLeads(userId, { limit: 200 });
    const contactIds = [...new Set(leads.map((l) => l.contactId).filter((x): x is string => !!x))];
    const drafts = contactIds.length
      ? await prisma.outboundEmail.findMany({
          where: { userId, kind: "LEAD_ANSWER", contactId: { in: contactIds } },
          select: { id: true, contactId: true, createdAt: true },
          orderBy: { createdAt: "desc" },
          take: 500,
        })
      : [];
    // The draft written for a lead is the newest LEAD_ANSWER to its contact made after the lead arrived.
    const items: LeadItem[] = leads.map((l) => {
      const d = l.contactId ? drafts.find((x) => x.contactId === l.contactId && x.createdAt.getTime() >= l.createdAt.getTime() - 60_000) : undefined;
      return plain<LeadItem>({ ...l, fields: undefined, sourceMessageId: undefined, userId: undefined, draftId: d?.id ?? null });
    });
    return <InboundLeads initialLeads={items} />;
  }

  if (tab === "texts") {
    const status = await getTwilioStatus(userId);
    const texts = status.configured ? await listTexts(userId, { limit: 200 }) : [];
    return (
      <InboundTexts
        configured={status.configured}
        fromNumber={status.configured ? status.fromNumber : null}
        initialTexts={plain<TextItem[]>(texts)}
      />
    );
  }

  if (tab === "mentions") {
    const [watches, mentions] = await Promise.all([listWatches(userId), listMentions(userId, { limit: 200 })]);
    return (
      <InboundMentions
        initialWatches={plain<WatchItem[]>(watches)}
        maxWatches={MAX_WATCHES}
        initialMentions={plain<MentionItem[]>(mentions)}
        sources={activeSources()}
      />
    );
  }

  const drafts = await listSocialDrafts(userId, { limit: 200 });
  return (
    <InboundSocial
      initialDrafts={plain<SocialDraftItem[]>(drafts)}
      playbooks={plain<Playbook[]>(SOCIAL_PLAYBOOKS)}
      limits={{ ...PLATFORM_LIMITS }}
    />
  );
}

function TabLink({ href, active, children }: { href: string; active: boolean; children: ReactNode }) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "-mb-px flex h-9 shrink-0 items-center gap-1.5 border-b-2 px-2 text-sm transition-colors",
        active ? "border-foreground font-medium text-foreground" : "border-transparent text-fg-tertiary hover:text-foreground",
      )}
    >
      {children}
    </Link>
  );
}
