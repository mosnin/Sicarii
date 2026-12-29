import Link from "next/link";
import { workspaceDisplayName } from "@/lib/workspace";
import { ApiKeysManager } from "./api-keys";
import { WorkspaceSetup } from "@/components/settings/workspace-setup";
import { ProviderConnections } from "@/components/settings/provider-connections";
import { AutoRadarToggle } from "@/components/dashboard/auto-radar-toggle";
import { TaskWebhookForm } from "@/components/dashboard/task-webhook-form";
import { agentPhoneLast4 } from "@/lib/agentphone";
import { CopyField } from "@/components/settings/kit";
import { BillingUpgrade } from "@/components/dashboard/billing-upgrade";
import { SoundsToggle } from "@/components/sounds/sounds-toggle";
import { Button } from "@/components/ui/button";
import {
  SettingsNav,
  SETTINGS_TABS,
  isSettingsTab,
  type SettingsTab,
} from "@/components/settings/settings-nav";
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
import { isAdmetosEnabled, siteOrigin } from "@/lib/admetos/config";
import { displayBalance } from "@/lib/wallet/status";
import { WalletSettings } from "@/components/settings/wallet";
import { getOutreachSettings } from "@/lib/outreach/settings";

export const dynamic = "force-dynamic";

const PAID_PLANS = ["starter", "pro", "business","team"];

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
    <div className="flex min-h-10 flex-col gap-0.5 px-3 py-2 text-sm sm:flex-row sm:items-center sm:gap-2">
      <span className="shrink-0 text-fg-tertiary sm:w-36">{label}</span>
      <span className="min-w-0 break-words text-foreground [overflow-wrap:anywhere]">{children}</span>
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
  const admin = ctx?.workspaceRole === "admin";

  // Use the registered public origin for addresses an operator will copy.
  const mcpUrl = siteOrigin() + "/api/mcp/mcp";
  const voiceWebhookBase = siteOrigin() + "/api/webhooks/agentphone";
  const current = SETTINGS_TABS.find((t) => t.id === tab)!;

  let body: React.ReactNode;
  if (!admin && (tab === "webhooks" || tab === "texting" || tab === "connections")) {
    body = (
      <SettingsSection title={current.label} description="Managed by your Admetos workspace admin.">
        <p className="text-sm text-fg-secondary">
          Ask an admin to manage shared connections and provider credentials for this workspace.
        </p>
        <Link href="/settings?tab=general" className="mt-2 inline-block text-sm text-primary-ink underline">
          View workspace settings
        </Link>
      </SettingsSection>
    );
  } else
    switch (tab) {
      case "wallet":
        body=<WalletSettings/>;
        break;
      case "inboxes":
        body = (
          <InboxesSection
            admin={admin}
            oauth={{ connected: sp.connected ?? null, error: sp.error ?? null, email: sp.email ?? null }}
          />
        );
        break;
      case "sending":
        body = <SendingSection admin={admin} />;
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
            <AgentAccessSection admin={admin} personalOnly={ctx?.account.id === ctx?.actor.id} />
            {ctx?.workspaceRole === "admin" && isAdmetosEnabled() && <WorkGraph />}
            <ApiKeysManager admin={admin} />
            <SettingsSection
              title="Connect your agent (MCP)"
              description="Use the Admetos gateway to discover Scalar tools and request approval. Direct MCP clients can use the Scalar endpoint below with OAuth or a workspace key."
            >
              <CopyField label="Scalar MCP endpoint" value={mcpUrl} />
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-fg-tertiary">
                  Step by step for Claude Code, Claude desktop, Codex and Cursor.
                </p>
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
            {user && person && isAdmetosEnabled() && <WorkspaceSetup userId={user.id} actorId={person.id} />}
            <ProviderConnections
              mail={Boolean(user?.agentMailApiKey)}
              phone={agentPhoneLast4(user?.agentPhoneApiKey)}
              voice={Boolean(user?.voiceEnabled)}
              webhookBase={voiceWebhookBase}
            />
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
        const billing = user ? await displayBalance(user.id) : null;
        const planLabel = billing ? billing.plan.charAt(0).toUpperCase() + billing.plan.slice(1) : null;
        body = (
          <div className="space-y-8">
            <SettingsSection
              title="Account"
              description={
                isAdmetosEnabled()
                  ? "Managed in your Admetos account."
                  : "The name and email you sign in with."
              }
              flush
            >
              <div className="divide-y divide-border">
                <FieldRow label="Name">
                  {personName || <span className="text-fg-tertiary">Not set</span>}
                </FieldRow>
                <FieldRow label="Email">
                  {person?.email || <span className="text-fg-tertiary">Not set</span>}
                </FieldRow>
                <FieldRow label="Workspace role">{admin ? "Admin" : "Member"}</FieldRow>
                <FieldRow label="Admetos workspace">
                  <span className="mr-2">{user && workspaceDisplayName(user)}</span>
                  <a
                    className="text-primary-ink underline"
                    href="/api/auth/admetos/login?switch=1&redirect_url=%2Fsettings"
                  >
                    Switch workspace
                  </a>
                </FieldRow>
                <FieldRow label="Research limits">
                  <Link
                    className="underline"
                    href={admin ? "/sales?view=research&edit=limits" : "/sales?view=research"}
                  >
                    {admin ? "Spending and receipts" : "View research allowance"}
                  </Link>
                </FieldRow>
                <FieldRow label="Sales desk">
                  <Link className="underline" href="/sales?view=domains">
                    Domains and mailboxes
                  </Link>
                </FieldRow>
              </div>
            </SettingsSection>

            {/* Sounds: a personal preference, kept in this browser like the theme */}
            <section className="rounded-2xl border border-border bg-card">
              <SoundsToggle />
            </section>

            <SettingsSection
              title="Billing"
              description="Basic CRM reads and edits are free. Paid lookups reserve their maximum cost before starting."
              flush
            >
              <div className="divide-y divide-border">
                <FieldRow label="Plan">{planLabel ?? user?.plan ?? "Unavailable"}</FieldRow>
                <FieldRow label="Credits remaining">
                  <span className="font-medium tabular-nums text-primary">
                    {billing ? billing.creditsRemaining.toLocaleString("en-US") : user?.walletState==="frozen"?"Frozen":"Unavailable"}
                  </span>
                </FieldRow>
                <FieldRow label="Wallet">
                  <Link className="underline" href="/settings?tab=wallet">{user?.walletState==="shared"?"Admetos balance and receipts":"Balance and receipts"}</Link>
                </FieldRow>
                {billing?.creditsResetAt&&<FieldRow label="Resets">
                  {billing.creditsResetAt.toLocaleDateString("en-US",{month:"short",day:"numeric",year:"numeric"})}
                </FieldRow>}
              </div>
              {admin && billing?.wallet==="local" && !PAID_PLANS.includes(billing.plan) && (
                <div className="border-t border-border p-3">
                  <p className="mb-3 text-sm text-fg-tertiary">
                    Upgrade for a bigger monthly allotment and scheduled monitors.
                  </p>
                  <BillingUpgrade />
                </div>
              )}
            </SettingsSection>

            <SettingsSection
              title="Automation"
              description={<>What your agent does on its own while you&apos;re away.</>}
            >
              {admin ? (
                <AutoRadarToggle initialOn={user?.autoRadar ?? true} />
              ) : (
                <p className="text-sm">
                  Automatic radar is {user?.autoRadar ? "on" : "off"}. A workspace admin can change this.
                </p>
              )}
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
