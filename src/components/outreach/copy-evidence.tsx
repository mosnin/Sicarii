import Link from "next/link";
import type { OutboxRow } from "@/lib/outreach/review-queue";
import { reasons } from "@/lib/outreach/copy-evidence";

type CopyRow = Pick<OutboxRow, "evidence" | "subject" | "body">;
export function needsProof(row: CopyRow) {
  return row.evidence?.state === "needs_proof";
}

export function EvidenceText({ row, field }: { row: CopyRow; field: "subject" | "body" }) {
  const value = row[field];
  const parts = row.evidence?.findings.filter((item) => item.field === field) ?? [];
  if (!parts.length) return value;
  let cursor = 0;
  const content = [];
  for (const entry of parts) {
    if (cursor < entry.start) content.push(value.slice(cursor, entry.start));
    const problem = "issue" in entry;
    content.push(
      <mark
        key={entry.start}
        className={
          problem
            ? "bg-transparent text-foreground underline decoration-tag-red decoration-dotted underline-offset-4"
            : "bg-transparent text-foreground underline decoration-primary underline-offset-4"
        }
        title={problem ? reasons[entry.issue] : "Exact source match"}
      >
        {value.slice(entry.start, entry.end)}
      </mark>,
    );
    cursor = entry.end;
  }
  content.push(value.slice(cursor));
  return <>{content}</>;
}
function date(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}
export function EvidenceNotes({ row }: { row: CopyRow }) {
  if (!row.evidence) return null;
  const { findings } = row.evidence;
  return (
    <div className="space-y-1 border-t border-border px-3 py-2 text-xs text-fg-secondary [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className={needsProof(row) ? "font-medium text-tag-red" : "font-medium text-foreground"}>
          {needsProof(row) ? "Needs evidence" : findings.length ? "Source matches" : "No claims flagged"}
        </span>
        <Link className="underline underline-offset-2 hover:text-foreground" href="/knowledge">
          Sales knowledge
        </Link>
      </div>
      {findings.length > 0 && (
        <ul className="space-y-1">
          {findings.map((f) => (
            <li key={f.field + f.start}>
              <span className="text-fg-tertiary">{f.field === "subject" ? "Subject" : "Body"} · </span>
              {"issue" in f ? (
                reasons[f.issue]
              ) : (
                <>
                  <a
                    className="text-foreground underline underline-offset-2"
                    href={f.quote.url}
                    target="_blank"
                    referrerPolicy="no-referrer"
                    rel="noreferrer noopener"
                  >
                    {new URL(f.quote.url).hostname}
                  </a>
                  {" · Expires "}
                  <time dateTime={f.quote.expiresAt}>{date(f.quote.expiresAt)}</time>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <p>
        {needsProof(row)
          ? "Edit the claim or publish the exact statement in Sales knowledge."
          : findings.length
            ? "Only the underlined statements match approved sources. Check the rest of the message."
            : "Check the facts before approval. The automatic review can miss claims."}
      </p>
    </div>
  );
}
