import type { ReactNode } from "react";

import type { PanelAnswer } from "@/lib/panels/resolve";
import { dimensionName, measureName, type PanelDefinition } from "@/lib/panels/vocabulary";

/**
 * The one renderer for BI panels: any definition's answer, drawn as a metric,
 * bars or a table in the Twenty panel (DESIGN.md). Presentational only, so
 * the Insights page and anything else can draw a panel the same way.
 */

/**
 * 1234 as "1.2K". Written out rather than Intl's compact notation, whose output
 * differs between the server's and the browser's ICU and so breaks hydration.
 */
function compactNumber(v: number): string {
  const abs = Math.abs(v);
  for (const [size, suffix] of [[1e9, "B"], [1e6, "M"], [1e3, "K"]] as const) {
    if (abs >= size) {
      const n = v / size;
      return `${Number(n.toFixed(Math.abs(n) >= 100 ? 0 : 1))}${suffix}`;
    }
  }
  return Number(v.toFixed(1)).toLocaleString("en-US");
}

export function formatValue(answer: PanelAnswer, value: number, compact = false): string {
  if (answer.unit === "currency") {
    const money = new Intl.NumberFormat("en-US", { style: "currency", currency: answer.currency ?? "USD", maximumFractionDigits: 0 });
    if (!compact || Math.abs(value / 100) < 1000) return money.format(value / 100);
    const symbol = money.formatToParts(0).find((p) => p.type === "currency")?.value ?? "";
    return `${value < 0 ? "-" : ""}${symbol}${compactNumber(Math.abs(value / 100))}`;
  }
  if (answer.unit === "days") return `${value.toLocaleString("en-US", { maximumFractionDigits: 1 })} days`;
  return compact ? compactNumber(value) : value.toLocaleString("en-US", { maximumFractionDigits: 1 });
}

function Metric({ answer }: { answer: PanelAnswer }) {
  return (
    <div className="flex flex-col gap-1 p-3">
      <p className="text-xl font-semibold tabular-nums text-foreground">{answer.total === 0 ? "None yet" : formatValue(answer, answer.scalar)}</p>
      {answer.total > 0 && answer.unit !== "count" && (
        <p className="twenty-label tabular-nums">
          {answer.total.toLocaleString("en-US")} {answer.total === 1 ? "record" : "records"}
        </p>
      )}
    </div>
  );
}

function Bars({ answer }: { answer: PanelAnswer }) {
  const max = Math.max(...answer.points.map((p) => p.value), 0);
  return (
    <ul className="space-y-1.5 p-3">
      {answer.points.map((p) => (
        <li key={p.key} className="grid grid-cols-[minmax(0,7.5rem)_minmax(0,1fr)_auto] items-center gap-2 text-sm">
          <span className="truncate text-fg-secondary" title={p.label}>
            {p.label}
          </span>
          <span className="h-2 overflow-hidden rounded-[2px] bg-surface-2" aria-hidden>
            <span className="block h-full rounded-[2px] bg-primary" style={{ width: `${max > 0 ? Math.max(2, (p.value / max) * 100) : 0}%` }} />
          </span>
          <span className="text-right tabular-nums text-foreground">{formatValue(answer, p.value, true)}</span>
        </li>
      ))}
    </ul>
  );
}

function Table({ answer, dimensionLabel, measureLabel }: { answer: PanelAnswer; dimensionLabel: string; measureLabel: string }) {
  return (
    <div className="overflow-x-auto">
      <table className="twenty-table">
        <thead>
          <tr>
            <th>{dimensionLabel}</th>
            <th style={{ textAlign: "right" }}>{measureLabel}</th>
          </tr>
        </thead>
        <tbody>
          {answer.points.map((p) => (
            <tr key={p.key}>
              <td className="truncate">{p.label}</td>
              <td className="text-right tabular-nums">{formatValue(answer, p.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function InsightPanel({
  title,
  describes,
  definition,
  answer,
  action,
}: {
  title: string;
  describes: string;
  definition: PanelDefinition;
  answer: PanelAnswer;
  /** A control for the header, such as removing a saved panel. */
  action?: ReactNode;
}) {
  const grouped = definition.dimension !== "none" && definition.shape !== "metric";
  const empty = grouped ? answer.points.length === 0 : false;
  return (
    <section className="flex flex-col rounded-[8px] border border-border bg-background">
      <header className="flex h-10 items-center justify-between gap-2 border-b border-border px-3">
        <h2 className="truncate text-sm font-medium text-foreground">{title}</h2>
        {action}
      </header>
      <div className="flex-1">
        {empty ? (
          <p className="p-3 text-sm text-fg-tertiary">Nothing yet</p>
        ) : !grouped ? (
          <Metric answer={answer} />
        ) : definition.shape === "table" ? (
          <Table answer={answer} dimensionLabel={dimensionName(definition.dimension)} measureLabel={measureName(definition.measure)} />
        ) : (
          <Bars answer={answer} />
        )}
      </div>
      <footer className="flex min-h-8 items-center justify-between gap-2 border-t border-border px-3 text-xs text-fg-tertiary">
        <span className="truncate">{describes}</span>
        {grouped && !empty && answer.unit !== "days" && answer.unit !== "score" && (
          <span className="shrink-0 tabular-nums">{formatValue(answer, answer.scalar, true)} total</span>
        )}
      </footer>
    </section>
  );
}
