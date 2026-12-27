import { getAuthContextOrNull } from "@/lib/auth-utils";
import { workspaceMarker } from "@/lib/admetos/scope";
import { choices } from "@/lib/sales/outcomes/choices";
import { NumbersView } from "@/components/outreach/numbers-view";
import { Outcomes } from "@/components/outreach/outcomes/desk";

export const dynamic = "force-dynamic";

type Params = Record<string, string | string[] | undefined>;

export default async function NumbersPage({ searchParams }: { searchParams: Promise<Params> }) {
  const [ctx, q] = await Promise.all([getAuthContextOrNull(), searchParams]);
  if (!ctx) return <p className="text-sm text-fg-tertiary">Sign in to Admetos to review this workspace.</p>;
  const { account, actor } = ctx;
  const marker = workspaceMarker(account.id, actor.id);
  const value = (v: Params[string]) =>
    typeof v === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(v) ? v : undefined;
  const selected = value(q.campaign),
    box = value(q.mailbox);
  const [campaigns, mailboxes] = await Promise.all([
    choices(account.id, { kind: "campaign", selected }),
    choices(account.id, { kind: "mailbox", selected: box }),
  ]);
  const valid = (id: string | undefined, list: typeof campaigns, raw: Params[string]) =>
    raw === undefined || (id && list.items.some((c) => c.id === id));
  if (!valid(selected, campaigns, q.campaign) || !valid(box, mailboxes, q.mailbox)) {
    return (
      <section className="space-y-2">
        <h1 className="text-base font-semibold">Selection unavailable</h1>
        <p>Check the active workspace, campaign and inbox.</p>
        <a className="underline" href="/numbers">
          Return to Numbers
        </a>
      </section>
    );
  }
  const outcomes = q.view === "outcomes";
  const campaign = selected ?? (outcomes ? campaigns.items[0]?.id : "") ?? "";
  const session = {
    campaigns,
    mailboxes,
    marker,
    campaign,
    mailbox: box ?? "",
    stream: !!process.env.SCALAR_LIVE_POSTGRES_URL,
    today: new Date().toISOString().slice(0, 10),
  };
  const key = JSON.stringify([marker, campaign, box, outcomes]);
  return outcomes ? <Outcomes key={key} session={session} /> : <NumbersView key={key} session={session} />;
}
