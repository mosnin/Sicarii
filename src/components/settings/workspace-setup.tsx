import Link from "next/link";
import type { Requirement } from "@/lib/deployment";
import { workspaceSetup } from "@/lib/sales/setup";
import { ServiceChecks } from "./service-checks";
import { Section } from "./kit";
import { CheckEvents, RefreshChecks } from "./check-events";

const names: Record<Requirement, string> = {
  database: "Database",
  limits: "Shared rate limits",
  identity: "Accounts",
  origin: "Public address",
  isolation: "Deployment isolation",
  events: "Events",
  jobs: "Scheduled work",
  oauth: "Direct MCP",
  billing: "Shared wallets",
  research: "Treg research",
  delivery: "Mailbox access",
  assistant: "Assistant",
  traces: "Trace collection",
  graph: "Work graph",
  live: "Live updates",
  registrar: "Domain purchases",
};

const link = "text-primary-ink underline underline-offset-2";
const disclosure =
  "scroll-mt-16 cursor-pointer px-3 py-3 font-medium hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-ring";

type Report = Awaited<ReturnType<typeof workspaceSetup>>;
type Row = [string, string, string];

function activity({ signals: s, graphConfigured }: Report): Row[] {
  const agent = "/settings?tab=agent";
  const operations = "/sales?view=operations";
  const research = "/sales?view=research";
  return [
    ["Event intake", s.incoming ? "Received an event." : "No events received.", operations],
    [
      "Event publishing",
      [
        s.outgoing ? "The bus accepted a publication." : "No confirmed publication.",
        s.dropped ? "Failed events need review." : "",
        s.overdue ? "An event has waited over five minutes." : "",
      ]
        .filter(Boolean)
        .join(" "),
      operations,
    ],
    [
      "Admetos agents",
      !s.agentAccess
        ? "Agent access is off."
        : s.gateway
          ? "An Admetos agent completed an MCP call."
          : "No completed Admetos agent call.",
      agent,
    ],
    [
      "Assistant",
      !s.agentAccess
        ? "Agent access is off."
        : s.assistant
          ? "Completed a tool call."
          : "No completed tool call.",
      agent,
    ],
    [
      "Sales wallet",
      [
        s.wallet === "frozen"
          ? "Transfer in progress."
          : s.wallet !== "shared"
            ? "Using Scalar credits."
            : s.captured
              ? "Shared charge confirmed."
              : "Shared wallet. No charge confirmed.",
        !s.mayBuy ? "Agent purchases are off." : "",
        s.manual ? "A charge needs review." : "",
      ]
        .filter(Boolean)
        .join(" "),
      "/settings?tab=wallet",
    ],
    [
      "Treg research",
      [
        s.delegated ? "Agent receipt recorded." : s.research ? "Receipt recorded." : "No confirmed receipt.",
        !s.allowance ? "No agent allowance." : "",
        s.researchReview ? "Check unresolved requests." : "",
      ]
        .filter(Boolean)
        .join(" "),
      research,
    ],
    [
      "Inbox sync",
      [
        !s.mail ? "No active mailbox." : s.sync ? "Completed a read in the past 30 minutes." : "No completed read in the past 30 minutes.",
        s.mailFailure ? "Check inbox read failures." : "",
        s.mailPending ? "A mailbox is catching up." : "",
        s.unclassified ? "Outreach is waiting for reply checks." : "",
        s.paused ? "Sending is paused." : "",
      ]
        .filter(Boolean)
        .join(" "),
      "/settings?tab=inboxes",
    ],
    [
      "Work graph",
      !s.graph
        ? "Sharing is off."
        : !graphConfigured
          ? "Neo4j is not configured."
          : s.mirrored
            ? "Sync recorded."
            : "No recent sync.",
      agent,
    ],
  ];
}

export async function WorkspaceSetup({ userId, actorId }: { userId: string; actorId: string }) {
  const report = await workspaceSetup({ userId, actorId }).catch(() => null);
  if (!report)
    return (
      <Section title="Workspace checks">
        <p role="status" className="text-sm text-fg-secondary">
          Could not verify access or read the workspace. <RefreshChecks />
        </p>
      </Section>
    );
  const { local, asOf, issues } = report;
  return (
    <Section
      title="Workspace checks"
      description="Review this organization’s activity and the services it depends on."
      flush
      id="workspace-checks"
    >
      <div className="divide-y divide-border text-sm">
        <div className="grid items-start gap-3 p-3 sm:grid-cols-[minmax(0,1fr)_auto]">
          <div className="min-w-0 space-y-0.5">
            <h3 className="font-medium">Admetos Events</h3>
            <p className="text-fg-secondary">
              {local.configured
                ? `Readable local keys for ${local.readable} of ${local.required} event types.`
                : "The event connection is not configured."}
            </p>
            {local.extra > 0 && (
              <p className="text-fg-secondary">
                Check {local.extra} additional {local.extra === 1 ? "record" : "records"} for a duplicate or
                an outdated key.
              </p>
            )}
            <p className="text-fg-tertiary">
              A live check reads subscription status without changing delivery.
            </p>
          </div>
          {local.configured && <CheckEvents />}
        </div>
        <details>
          <summary className={disclosure}>
            Activity and permissions <span className="ml-1 font-normal text-fg-tertiary">Last 24 hours</span>
          </summary>
          <dl className="divide-y divide-border border-t border-border px-3">
            {activity(report).map(([label, description, href]) => (
              <div key={label} className="grid gap-1 py-2 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-3">
                <dt>
                  <Link
                    className="font-medium text-foreground underline decoration-border underline-offset-4 hover:text-primary-ink hover:decoration-current focus-visible:text-primary-ink"
                    href={href}
                  >
                    {label}
                  </Link>
                </dt>
                <dd className="text-fg-secondary">{description}</dd>
              </div>
            ))}
          </dl>
        </details>
        <ServiceChecks summaryStyle={disclosure} />
        <details>
          <summary className={disclosure}>
            Deployment settings{" "}
            <span className="ml-1 font-normal text-fg-tertiary">
              {issues.length ? issues.length + " to review" : "Configured"}
            </span>
          </summary>
          <div className="border-t border-border px-3 pb-1">
            <p className="py-2 text-fg-secondary">
              Checks the full platform configuration against the published app. Some features are optional.
              Verify each live connection separately.
            </p>
            <dl className="divide-y divide-border">
              {issues.map((issue, i) => (
                <div className="space-y-1 border-border py-2 first:border-t" key={i}>
                  <dt className="font-medium">{names[issue.id]}</dt>
                  <dd className="text-fg-secondary">{issue.guidance}</dd>
                  <dd className="break-words font-mono text-xs text-fg-tertiary [overflow-wrap:anywhere]">
                    {issue.variables.join(", ")}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </details>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-1.5 text-xs text-fg-tertiary">
          <time dateTime={asOf.toISOString()} title={asOf.toUTCString()} aria-live="polite">
            Snapshot at {asOf.toISOString().slice(11, 19)} UTC
          </time>
          <RefreshChecks />
          <a className={link} href="https://docs.admetos.si/scalar/integrations">
            Integration guide
          </a>
        </div>
      </div>
    </Section>
  );
}
