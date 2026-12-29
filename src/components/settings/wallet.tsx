"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { SlidingTabs } from "@/components/ui/sliding-tabs";
import { Input } from "@/components/ui/input";
import { CheckmarkCircle } from "@/components/jiggicons";
import { playIconSound } from "@/lib/sounds";
import type { WalletStatus } from "@/lib/wallet/status";
import { cn } from "@/lib/utils";
import { api, ConfirmDialog, CopyField, Section, useLoad } from "./kit";

const path = "/api/billing/wallet";
const queues = ["All", "Pending", "Paid", "Review"] as const;
const copy = {
  freeze: ["Freeze balance", "Pause new purchases and spending. You can cancel before the import starts."],
  transfer: [
    "Transfer to Admetos",
    "This moves the approved balance once. After the import starts you cannot switch back to local billing.",
  ],
  cancel: ["Cancel freeze", "Restore local billing without moving any funds."],
} as const;
const states: Record<string, string> = {
  held: "Reserved",
  placing: "Reserving",
  declined: "Declined",
  unconfirmed: "Unconfirmed",
  unstarted: "Never started",
  review: "Needs review",
  capturing: "Settling",
  releasing: "Releasing",
  paid: "Paid",
  released: "Released",
};
type Change = keyof typeof copy;
type Receipt = NonNullable<WalletStatus["charges"]>["items"][number];
type Challenge = {
  accepts: [{ resource: string; network: string; extra: { displayAmount: string; credits: number } }];
};
const date = (v: string) =>
  new Date(v).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  });
const number = (n: number) => n.toLocaleString("en-US");
const money = (micros: number) => {
  const whole = Math.floor(micros / 1_000_000);
  const fraction = String(micros % 1_000_000)
    .padStart(6, "0")
    .replace(/0+$/, "")
    .padEnd(2, "0");
  return "$" + number(whole) + "." + fraction;
};

export function WalletSettings() {
  const [queue, setQueue] = useState<(typeof queues)[number]>("All");
  const [history, setHistory] = useState<string[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ action: Change; credits: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const router = useRouter();
  const before = history.at(-1);
  const url =
    path + "?queue=" + queue.toLowerCase() + (before ? "&before=" + encodeURIComponent(before) : "");
  const { data, error, loading, reload } = useLoad<WalletStatus>(url);
  const pending = useRef(false);
  useEffect(() => {
    if (confirm || busy || before || loading) return;
    function check() {
      if (document.visibilityState === "visible") void reload();
    }
    const timer = setInterval(check, data?.pending ? 15000 : 60000);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [confirm, busy, before, loading, data?.pending, reload]);
  const transfer = data?.transfer;
  const b = data?.balance;
  const shared = data?.mode === "shared";
  const frozen = data?.mode === "frozen";
  const page = data?.charges;
  const current = page?.queue === queue.toLowerCase() && (page.before ?? undefined) === before;
  const toggle = (action: Change) => transfer && setConfirm({ action, credits: transfer.credits });
  const change = (q: typeof queue, cursors: string[]) => {
    setQueue(q);
    setHistory(cursors);
    setSelected(null);
    setFeedback("");
  };
  async function submit(cmd: { action: Change; credits: number } | { action: "reconcile"; id: string }) {
    if (pending.current) return "A request is in progress.";
    pending.current = true;
    setBusy(true);
    setFeedback("");
    try {
      const result = await api(path, {
        method: "POST",
        json: cmd.action === "reconcile" ? cmd : { ...cmd, confirmed: true },
      });
      await reload();
      router.refresh();
      if (!result.ok) {
        setFeedback(result.error);
        return result.error;
      }
      playIconSound(CheckmarkCircle);
      setFeedback(
        cmd.action === "reconcile"
          ? "Receipt checked."
          : cmd.action === "transfer"
            ? "Shared wallet active."
            : cmd.action === "freeze"
              ? "Local spending paused."
              : "Local spending restored.",
      );
    } finally {
      setBusy(false);
      pending.current = false;
    }
  }
  return (
    <div className="min-w-0 space-y-4 text-sm sm:space-y-6">
      <Section
        title="Workspace wallet"
        flush
        description={
          data
            ? `${shared ? "Admetos" : frozen ? "Spending paused" : "Scalar"} · Updated ${date(data.asOf)}`
            : "Balance and charge history"
        }
        action={
          <Button variant="outline" size="sm" disabled={loading || busy} onClick={() => void reload()}>
            Refresh
          </Button>
        }
      >
        {error ? (
          <p role="alert" className="p-3 text-destructive">
            {error}
          </p>
        ) : !data ? (
          <p className="p-3 text-fg-tertiary" role="status">
            Checking balance…
          </p>
        ) : (
          <>
            {b ? (
              <div
                className={cn(
                  "grid gap-x-2 gap-y-3 p-3 tabular-nums sm:grid-cols-3",
                  money(b.balanceMicros).length <= 9 ? "grid-cols-3" : "grid-cols-2",
                )}
              >
                {(
                  [
                    ["Available", money(b.availableMicros)],
                    ["On hold", money(b.heldMicros)],
                    ["Total", money(b.balanceMicros)],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label} className="min-w-0">
                    <div className="text-fg-secondary">{label}</div>
                    <div className="mt-1 break-all font-semibold sm:text-base">{value}</div>
                  </div>
                ))}
                <p className="col-span-full text-fg-secondary">
                  {number(b.creditsRemaining)} whole Scalar credits
                  {b.admetosCredits !== null && " · " + number(b.admetosCredits) + " Admetos credits"}
                  {b.reset && " · Resets " + date(b.reset)}. One Scalar credit costs $0.01.
                </p>
              </div>
            ) : (
              <p className="p-3 text-fg-secondary" role="status">
                {frozen
                  ? "Spending paused for transfer."
                  : "The balance could not be verified. Paid operations require a live reservation."}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-2 text-fg-secondary">
              <span>
                {shared
                  ? "The balance includes all products in this organization."
                  : "Research uses the Admetos wallet separately."}
              </span>
              <Link href="/sales?view=research" className="underline">
                Treg receipts
              </Link>
            </div>
          </>
        )}
      </Section>
      <div role="status" aria-live="polite" className="empty:hidden">
        {feedback}
      </div>
      {!error && transfer && shared && (
        <details className="group border-y border-border py-3">
          <summary className="cursor-pointer font-medium">Funding and transfer details</summary>
          <div className="space-y-3 pt-3">
            <p className="text-fg-secondary">
              {transfer.ledgerId
                ? `Moved ${number(transfer.credits)} Scalar credits on ${date(transfer.migratedAt!)}.`
                : "This workspace started shared billing without importing funds."}
            </p>
            {transfer.ledgerId && <CopyField label="Transfer receipt" value={transfer.ledgerId} />}
            <Funding />
          </div>
        </details>
      )}
      {!error && transfer && !shared && (
        <Section
          title={frozen ? "Complete transfer" : "Move to Admetos"}
          description="Use one wallet and one set of spending limits across products."
        >
          <p className="mb-1 font-medium tabular-nums">
            {number(transfer.credits)} Scalar credits · {money(transfer.credits * 10000)}
          </p>
          <p className="text-fg-secondary">
            {transfer.issue ||
              (!transfer.connected
                ? "The operator needs to connect Admetos Billing."
                : !transfer.enabled
                  ? "An operator must verify the exact balance and open the transfer window."
                  : frozen
                    ? transfer.started
                      ? "Check the existing import again. Its receipt will be reused."
                      : "The balance is frozen. Check it before transferring."
                    : "Freeze this amount first. You will confirm the transfer separately.")}
          </p>
          {transfer.open > 0 && <p>{number(transfer.open)} unresolved purchases</p>}
          {(transfer.enabled || frozen) && (
            <div className="mt-3 flex flex-wrap gap-2">
              {transfer.enabled && (
                <Button
                  size="sm"
                  disabled={busy || loading}
                  onClick={() => toggle(frozen ? "transfer" : "freeze")}
                >
                  {frozen ? (transfer.started ? "Check transfer" : "Transfer to Admetos") : "Freeze balance"}
                </Button>
              )}
              {frozen && !transfer.started && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || loading}
                  onClick={() => toggle("cancel")}
                >
                  Cancel freeze
                </Button>
              )}
            </div>
          )}
        </Section>
      )}
      {confirm && (
        <ConfirmDialog
          open
          onOpenChange={(v) => {
            if (!v) setConfirm(null);
          }}
          title={copy[confirm.action][0] + "?"}
          description={
            number(confirm.credits) +
            " Scalar credits (" +
            money(confirm.credits * 10000) +
            "). " +
            copy[confirm.action][1]
          }
          word={confirm.action === "transfer" ? "transfer" : undefined}
          confirmLabel={copy[confirm.action][0]}
          onConfirm={() => submit(confirm)}
        />
      )}
      {!error && page && data && (
        <section aria-label="Scalar charges">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold">Scalar charges</h2>
            <div inert={busy}>
              <SlidingTabs
                value={queue}
                onChange={(q) => {
                  if (q !== queue && !busy) change(q, []);
                }}
                label="Filter charges"
                options={queues.map((q) => ({ value: q, label: q }))}
              />
            </div>
          </div>
          <p className="mb-3 mt-1 text-fg-secondary">
            {data.pending} pending · {data.review} need review. Expand a row to check its receipt.
          </p>
          <div className="divide-y divide-border border-y border-border">
            {!current ? (
              <p role="status" className="py-5 text-fg-secondary">
                Loading charges…
              </p>
            ) : (
              !page.items.length && (
                <p className="py-5 text-fg-secondary">
                  No {queue === "All" ? "charges yet" : "matching charges"}.
                </p>
              )
            )}
            {current &&
              page.items.map((m) => (
                <div key={m.id}>
                  <Button
                    variant="list-row"
                    size="bare"
                    aria-expanded={m.id === selected}
                    onClick={() => setSelected(m.id === selected ? null : m.id)}
                    className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 sm:grid-cols-[minmax(0,1fr)_8rem_6rem_6rem]"
                  >
                    <span className="min-w-0 break-words font-medium capitalize text-foreground">
                      {m.action.replaceAll("_", " ")}
                    </span>
                    <span className="order-last text-right text-xs text-fg-tertiary sm:order-none sm:text-left">
                      {date(m.createdAt)}
                    </span>
                    <span
                      className={cn("text-right sm:text-left", m.state === "review" && "text-destructive")}
                    >
                      {states[m.state] ?? m.state}
                    </span>
                    <span className="text-fg-secondary tabular-nums sm:text-right">
                      {m.credits !== null
                        ? money(m.credits * 10000)
                        : ["released", "declined", "unstarted"].includes(m.state)
                          ? money(0)
                          : "Limit " + money(m.limit * 10000)}
                    </span>
                  </Button>
                  {m.id === selected && (
                    <ReceiptDetails
                      item={m}
                      busy={busy}
                      check={() => void submit({ action: "reconcile", id: m.id })}
                    />
                  )}
                </div>
              ))}
          </div>
          {current && (before || page.next) && (
            <div className="mt-3 flex justify-end gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={!before || busy}
                onClick={() => change(queue, history.slice(0, -1))}
              >
                Newer
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!page.next || busy}
                onClick={() => change(queue, [...history, page.next!])}
              >
                Older
              </Button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function ReceiptDetails({ item: m, busy, check }: { item: Receipt; busy: boolean; check: () => void }) {
  return (
    <div className="space-y-2 bg-surface p-3 text-fg-secondary">
      <p>
        {m.surface === "mcp"
          ? "MCP"
          : m.surface === "human"
            ? "Dashboard"
            : m.surface === "job"
              ? "Scheduled"
              : m.surface === "internal"
                ? "Assistant"
                : "Scalar"}{" "}
        · {m.wallet === "admetos" ? "Admetos" : "Local"} · {m.units ?? 0} {m.units === 1 ? "unit" : "units"} ·{" "}
        {money(m.limit * 10000)} limit
      </p>
      {m.nextCheckAt && <p>Next check after {date(m.nextCheckAt)}</p>}
      {m.state === "held" && <p>Reserved until {date(m.expiresAt)}</p>}
      {m.state === "unconfirmed" && <p>No work started. Verify the balance after {date(m.expiresAt)}.</p>}
      <ReceiptCode value={m.id} label="Scalar receipt" />
      {m.holdId && <ReceiptCode value={m.holdId} label="Admetos hold" />}
      {m.ledgerId && <ReceiptCode value={m.ledgerId} label="Ledger receipt" />}
      {m.state === "review" && (
        <>
          <p>Recheck the original settlement only. The lookup or draft will not run again.</p>
          <Button variant="outline" size="sm" disabled={busy} onClick={check}>
            Recheck receipt
          </Button>
        </>
      )}
    </div>
  );
}

function ReceiptCode({ value, label }: { value: string; label: string }) {
  return (
    <div className="grid min-w-0 gap-1 sm:grid-cols-[7rem_minmax(0,1fr)] sm:items-center">
      <span className="text-xs text-fg-secondary">{label}</span>
      <CopyField value={value} label={label} />
    </div>
  );
}

function Funding() {
  const [credits, setCredits] = useState("100");
  const [quote, setQuote] = useState<Challenge | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function request() {
    if (busy) return;
    setBusy(true);
    setError("");
    setQuote(null);
    const r = await api<Challenge>(path, {
      method: "POST",
      json: { action: "fund", credits: Number(credits) },
    });
    if (r.ok) setQuote(r.data);
    else setError(r.error);
    setBusy(false);
  }
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        void request();
      }}
    >
      <p>
        Request x402 payment instructions. No money moves until you authorize payment in a compatible client.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="space-y-1">
          Scalar credits
          <Input
            type="number"
            min={100}
            step={1}
            max={100000}
            required
            value={credits}
            disabled={busy}
            onChange={(e) => {
              setCredits(e.target.value);
              setQuote(null);
            }}
          />
        </label>
        <Button size="sm" variant="outline" disabled={busy} type="submit">
          Request instructions
        </Button>
      </div>
      {error && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
      {quote && (
        <>
          <p>
            {quote.accepts[0].extra.displayAmount} · {quote.accepts[0].network} ·{" "}
            {number(quote.accepts[0].extra.credits)} Admetos credits
          </p>
          <CopyField value={quote.accepts[0].resource} label="Payment resource" />
          <CopyField value={JSON.stringify(quote)} label="Payment instructions" multiline />
        </>
      )}
    </form>
  );
}
