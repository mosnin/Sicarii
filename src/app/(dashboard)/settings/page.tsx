import Link from "next/link";
import { headers } from "next/headers";
import { ApiKeysManager } from "./api-keys";
import { AgentMailKeyForm } from "@/components/dashboard/agentmail-key-form";
import { AgentPhoneKeyForm } from "@/components/dashboard/agentphone-key-form";
import { VoiceSettingsForm } from "@/components/dashboard/voice-settings-form";
import { AutoRadarToggle } from "@/components/dashboard/auto-radar-toggle";
import { TaskWebhookForm } from "@/components/dashboard/task-webhook-form";
import { WebhookUrl } from "@/components/dashboard/webhook-url";
import { BillingUpgrade } from "@/components/dashboard/billing-upgrade";
import { SoundsToggle } from "@/components/sounds/sounds-toggle";
import { Button } from "@/components/ui/button";
import { SettingsNav, SETTINGS_TABS, isSettingsTab, type SettingsTab } from "@/components/settings/settings-nav";
import { InboxesSection } from "@/components/settings/inboxes";
import { SendingSection } from "@/components/settings/sending";
import { OfferSection } from "@/components/settings/offer";
import { NeverEmailSection } from "@/components/settings/never-email";
import { WorkGraph } from "@/components/settings/work-graph";
import { AgentAccessSection } from "@/components/settings/agent-access";
import { WebhooksSection } from "@/components/settings/webhooks";
import { TextingSection } from "@/components/settings/texting";
import { SignalsSection } from "@/components/settings/signals";
import { getAuthContextOrNull } from "@/lib/auth-utils";
import { isAdmetosEnabled } from "@/lib/admetos/config";
import { getBilling } from "@/lib/credits";
import { getOutreachSettings } from "@/lib/outreach/settings";

export const dynamic = "force-dynamic";

const PAID_PLANS = ["starter", "pro", "business"];

/** Twenty settings section: a heading and a muted description over a bordered
 *  panel. Purely presentational. */
function SettingsSection({
  title,
  description,
  children,
  flush = false,
}: {
  title: string;
  description: React.ReactNode;
  children: React.ReactNode;
  flush?: boolean;
}) {
  return (
    <section>
      <h2 className="text-base font-semibold text-foreground">{title}</h2>
      <p className="mt-1 text-sm text-fg-tertiary">{description}</p>
      <div
        className={
          flush
            ? "mt-3 rounded-2xl border border-border bg-card"
            : "mt-3 rounded-2xl border border-border bg-card p-3"
        }
      >
        {children}
      </div>
    </section>
  );
}

/** One label/value row inside a settings panel. */
function FieldRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-10 items-center gap-2 px-3 text-sm">
      <span className="w-36 shrink-0 text-fg-tertiary">{label}</span>
      <span className="min-w-0 truncate text-foreground">{children}</span>
    </div>
  );
}

type Search = { tab?: string; connected?: string; error?: string; email?: string };

export default async function SettingsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const tab: SettingsTab = isSettingsTab(sp.tab) ? sp.tab : "general";
  const ctx = await getAuthContextOrNull();
  // The account the page configures (the workspace row in team context) and
  // the person signed in. The profile is always the person's, from whichever
  // sign-in is active: getAuthContext is the one resolver for both.
  const user = ctx?.account ?? null;
  const person = ctx?.actor ?? null;

  const h = await headers();
  const host = h.get("host") ?? "www.tryscalar.xyz";
  const proto = host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https";
  const mcpUrl = `${proto}://${host}/api/mcp/mcp`;
  const voiceWebhookBase = `${proto}://${host}/api/webhooks/agentphone`;
  const current = SETTINGS_TABS.find((t) => t.id === tab)!;

  let body: React.ReactNode;
  switch (tab) {
    case "inboxes":
      body = <InboxesSection oauth={{ connected: sp.connected ?? null, error: sp.error ?? null, email: sp.email ?? null }} />;
      break;
    case "sending":
      body = <SendingSection />;
      break;
    case "offer": {
      const outreach = user ? await getOutreachSettings(user.id).catch(() => null) : null;
      body = (
        <OfferSection
          productContext={user?.productContext ?? ""}
          trainedFromUrl={outreach?.trainedFromUrl ?? null}
          trainedAt={outreach?.trainedAt ? outreach.trainedAt.toISOString() : null}
        />
      );
      break;
    }
    case "never-email":
      body = <NeverEmailSection />;
      break;
    case "agent":
      body = (
        <div className="space-y-8">
          <AgentAccessSection />
          {ctx?.workspaceRole === "admin" && isAdmetosEnabled() && <WorkGraph />}
          <ApiKeysManager mcpUrl={mcpUrl} />
          <SettingsSection
            title="Connect your agent (MCP)"
            description="Add Scalar as a remote MCP connector in Claude or any MCP client. It authorizes over OAuth (you sign in to approve), or your agent passes an API key above as a Bearer token."
          >
            <WebhookUrl url={mcpUrl} />
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-fg-tertiary">Step by step for Claude Code, Claude desktop, Codex and Cursor.</p>
              <Button variant="outline" size="sm" asChild>
                <Link href="/connect">Open the connect guide</Link>
              </Button>
            </div>
          </SettingsSection>
        </div>
      );
      break;
    case "webhooks":
      body = <WebhooksSection />;
      break;
    case "texting":
      body = <TextingSection />;
      break;
    case "signals":
      body = <SignalsSection />;
      break;
    case "connections":
      body = (
        <div className="space-y-8">
          <SettingsSection title="AgentMail" description="Connect your AgentMail account to send and sync email onto contacts.">
            <AgentMailKeyForm initialConnected={Boolean(user?.agentMailApiKey)} />
          </SettingsSection>
          <SettingsSection
            title="AgentPhone"
            description="Connect your AgentPhone account so agents can call leads and track every call on the contact."
          >
            <AgentPhoneKeyForm initialLast4={user?.agentPhoneApiKey ? user.agentPhoneApiKey.slice(-4) : null} />
          </SettingsSection>
          {/* Voice-native CRM: call your AgentPhone number and ask out loud */}
          <SettingsSection title="Voice" description="Call in and ask Scalar what needs your attention. Requires AgentPhone.">
            <VoiceSettingsForm
              initialEnabled={user?.voiceEnabled ?? false}
              connected={Boolean(user?.agentPhoneApiKey)}
              initialSecret={user?.voiceInboundSecret ?? null}
              webhookBase={voiceWebhookBase}
            />
          </SettingsSection>
          {/* Outbound webhook: notify your agent when a scheduled task completes */}
          <SettingsSection
            title="Agent notifications webhook"
            description="When a scheduled task finishes (intent monitor or background research), Scalar POSTs the new results to this URL so your agent (e.g. openclaw or Hermes) can wake up and act on them."
          >
            <TaskWebhookForm initialUrl={user?.taskWebhookUrl ?? null} />
          </SettingsSection>
        </div>
      );
      break;
    default: {
      const personName = [person?.firstName, person?.lastName].filter(Boolean).join(" ");
      const billing = user ? await getBilling(user.id) : null;
      const planLabel = billing ? billing.plan.charAt(0).toUpperCase() + billing.plan.slice(1) : null;
      body = (
        <div className="space-y-8">
          <SettingsSection
            title="Account"
            description={isAdmetosEnabled() ? "Managed in your Admetos account." : "The name and email you sign in with."}
            flush
          >
            <div className="divide-y divide-border">
              <FieldRow label="Name">{personName || <span className="text-fg-tertiary">Not set</span>}</FieldRow>
              <FieldRow label="Email">{person?.email || <span className="text-fg-tertiary">Not set</span>}</FieldRow>
              <FieldRow label="Admetos workspace"><a className="text-primary-ink underline" href="/api/auth/admetos/login?switch=1&redirect_url=%2Fdashboard">Switch workspace</a></FieldRow>
              <FieldRow label="Research limits"><Link className="underline" href="/sales?view=research&edit=limits">Spending and receipts</Link></FieldRow>
              <FieldRow label="Sales desk"><Link className="underline" href="/sales?view=domains">Domains and mailboxes</Link></FieldRow>
            </div>
          </SettingsSection>

          {/* Sounds: a personal preference, kept in this browser like the theme */}
          <section className="rounded-2xl border border-border bg-card">
            <SoundsToggle />
          </section>

          <SettingsSection
            title="Billing"
            description="Your plan and credit meter. Credits are spent only when an agent pulls real data from the outside world; CRM reads and writes are free, and a miss is never charged."
            flush
          >
            <div className="divide-y divide-border">
              <FieldRow label="Plan">{planLabel ?? "Free"}</FieldRow>
              <FieldRow label="Credits remaining">
                <span className="font-medium tabular-nums text-primary">{billing ? billing.creditsRemaining.toLocaleString() : "0"}</span>
              </FieldRow>
              <FieldRow label="Resets">
                {billing?.creditsResetAt
                  ? new Date(billing.creditsResetAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
                  : "On your first metered action"}
              </FieldRow>
            </div>
            {billing && !PAID_PLANS.includes(billing.plan) && (
              <div className="border-t border-border p-3">
                <p className="mb-3 text-sm text-fg-tertiary">Upgrade for a bigger monthly allotment and scheduled monitors.</p>
                <BillingUpgrade />
              </div>
            )}
          </SettingsSection>

          <SettingsSection title="Automation" description={<>What your agent does on its own while you&apos;re away.</>}>
            <AutoRadarToggle initialOn={user?.autoRadar ?? true} />
          </SettingsSection>
        </div>
      );
    }
  }

  return (
    <div className="pb-12">
      {/* The view header shows the title; kept here for assistive tech. */}
      <div className="sr-only">
        <h1>Settings</h1>
        <p>Your account, agent access, sending and connections.</p>
      </div>
      <div className="flex flex-col gap-5 lg:flex-row lg:gap-8">
        <SettingsNav active={tab} />
        <div className="min-w-0 max-w-3xl flex-1">
          <p className="mb-4 text-sm text-fg-tertiary lg:hidden">{current.hint}</p>
          {body}
        </div>
      </div>
    </div>
  );
}
