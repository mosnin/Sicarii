"use client";

import Link from "next/link";
import { useState } from "react";
import { useWorkspaceMarker } from "@/components/dashboard/account-controls";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Book } from "@/components/jiggicons";
import { playIconSound } from "@/lib/sounds";
import { shortDate, useSetupData } from "@/components/sales/use-setup";
import ui from "@/components/sales/setup.module.css";
import { guidanceFields, knowledgeDocumentSchema, type Guidance } from "@/lib/knowledge";
import type { getKnowledgeSnapshot } from "@/lib/knowledge-store";
import { AddEvidence, EvidenceRow } from "./evidence";

type View = Awaited<ReturnType<typeof getKnowledgeSnapshot>> & { admin: boolean };
type Draft = { revision: number; document: Guidance; base: Guidance };
const tabs = ["Brief", "Evidence", "History"] as const;
type Tab = (typeof tabs)[number];
export function Knowledge({ stream }: { stream: boolean }) {
  const marker = useWorkspaceMarker();
  return <Workspace key={marker} stream={stream} />;
}

function Workspace({ stream }: { stream: boolean }) {
  const [tab, setTab] = useState<Tab>("Brief");
  const [query, filter] = useState("");
  const [draft, edit] = useState<Draft>();
  const [notice, report] = useState<{ message: string; error?: boolean }>();
  const { data, problem, refresh, busy, change, marker } = useSetupData<View>(
    "/api/knowledge",
    query,
    stream,
  );
  const [lastSaved, setLast] = useState(0);
  const loading = !!data && lastSaved > data.revision;
  const disabled = busy || !!problem || loading;
  async function save(input: Record<string, unknown>, message: string) {
    if (!data || disabled) return false;
    report(undefined);
    try {
      const receipt = await change<{ revision: number }>({ expectedRevision: data.revision, ...input });
      setLast(receipt.revision);
      report({ message: message + " Revision " + receipt.revision + "." });
      if (input.action === "publish") filter("");
      playIconSound(Book);
      return true;
    } catch (e) {
      report({ message: (e as Error).message, error: true });
      return false;
    }
  }
  const switchTab = (t: Tab) => {
    setTab(t);
    filter("");
    report(undefined);
  };
  const current =
    data &&
    knowledgeDocumentSchema.parse(
      Object.fromEntries(guidanceFields.map(([key]) => [key, data.document[key]])),
    );
  const changed = !!draft && !!current && guidanceFields.some(([key]) => draft.base[key] !== current[key]);
  const dirty = !!draft && guidanceFields.some(([key]) => draft.document[key] !== draft.base[key]);
  return (
    <div className={ui.page}>
      <header className={ui.bar}>
        <h1 className="sr-only">Knowledge</h1>
        <nav aria-label="Knowledge" className={ui.tools}>
          {tabs.map((t) => (
            <Button
              key={t}
              size="sm"
              disabled={busy}
              variant={t === tab ? "secondary" : "ghost"}
              aria-pressed={tab === t}
              onClick={() => switchTab(t)}
            >
              {t}
              {t === "Brief" && dirty ? " *" : ""}
            </Button>
          ))}
        </nav>
        <div className={ui.tools}>
          {data && (
            <span className={ui.meta}>
              {data.admin ? "" : "Read only · "}Revision {data.revision}
            </span>
          )}
          <Button size="sm" disabled={busy} variant="outline" onClick={() => refresh()}>
            Refresh
          </Button>
        </div>
      </header>
      {problem && (
        <div role="alert" className={ui.message + " " + ui.error}>
          {problem}
        </div>
      )}
      {notice && (
        <div
          role={notice.error ? "alert" : "status"}
          className={ui.message + (notice.error ? " " + ui.error : "")}
        >
          {notice.message}
        </div>
      )}
      {!data && !problem && (
        <div role="status" className={ui.message}>
          Loading knowledge...
        </div>
      )}
      {data && current && (
        <div className={ui.split}>
          {tab === "Brief" && (
            <form
              className={ui.stack}
              onSubmit={async (e) => {
                e.preventDefault();
                if (!dirty || changed || !draft || !data.admin) return;
                const parsed = knowledgeDocumentSchema.safeParse(draft.document);
                if (!parsed.success) {
                  report({ message: "Remove unsupported control characters from the brief.", error: true });
                  return;
                }
                if (await save({ action: "save", document: parsed.data }, "Brief saved.")) edit(undefined);
              }}
            >
              <div className={ui.row}>
                <div>
                  <h2>Sales brief</h2>
                  <p>Use this to guide targeting and tone. Add factual claims in Evidence.</p>
                </div>
              </div>
              {changed && dirty && (
                <div className={ui.compact} role="alert">
                  <strong>The saved brief changed while you were editing.</strong>
                  <p>
                    Compare the current wording below. Keep your edits to review them over the new version.
                  </p>
                  {guidanceFields
                    .filter(([key]) => draft.base[key] !== current[key])
                    .map(([key, label]) => (
                      <div key={key} className={ui.diff}>
                        <strong>{label}</strong>
                        {current[key] || "Cleared"}
                      </div>
                    ))}
                  <div className={ui.tools}>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        edit({
                          revision: data.revision,
                          base: current,
                          document: {
                            ...current,
                            ...Object.fromEntries(
                              guidanceFields
                                .filter(([key]) => draft.base[key] !== draft.document[key])
                                .map(([key]) => [key, draft.document[key]]),
                            ),
                          },
                        })
                      }
                    >
                      Keep my edits
                    </Button>
                    <Button type="button" variant="ghost" size="sm" onClick={() => edit(undefined)}>
                      Use saved brief
                    </Button>
                  </div>
                </div>
              )}
              <div className={ui.grid}>
                {guidanceFields.map(([key, label, limit]) => (
                  <label className={ui.field} key={key}>
                    {label}
                    <Textarea
                      name={key}
                      rows={3}
                      readOnly={!data.admin || loading}
                      maxLength={limit}
                      disabled={busy}
                      value={(dirty ? draft.document : current)[key]}
                      onChange={(event) => {
                        const value = event.currentTarget.value;
                        report(undefined);
                        const previous = dirty
                          ? draft
                          : { revision: data.revision, base: current, document: current };
                        edit({ ...previous, document: { ...previous.document, [key]: value } });
                      }}
                    />
                  </label>
                ))}
              </div>
              {data.admin && (
                <div className={ui.tools}>
                  <Button size="sm" disabled={!dirty || changed || disabled}>
                    {busy ? "Saving..." : "Save brief"}
                  </Button>
                  {dirty && (
                    <Button
                      size="sm"
                      variant="ghost"
                      type="button"
                      disabled={busy}
                      onClick={() => edit(undefined)}
                    >
                      Discard edits
                    </Button>
                  )}
                  {data.savedAt && <span className={ui.meta}>Updated {shortDate(data.savedAt)}</span>}
                </div>
              )}
            </form>
          )}
          {tab === "Evidence" && (
            <section className={ui.stack} aria-label="Current evidence">
              <div>
                <h2>Current statements</h2>
                <p>
                  Writers use up to five of the newest approved statements. Withdrawals affect future drafts.
                </p>
              </div>
              {!data.document.sources.length && (
                <p>{query ? "No more statements." : "No approved statements yet."}</p>
              )}
              <ul className={ui.list}>
                {data.document.sources.map((s) => (
                  <EvidenceRow
                    source={s}
                    key={s.id}
                    admin={data.admin}
                    revision={data.revision}
                    marker={marker}
                    busy={disabled}
                    save={save}
                  />
                ))}
              </ul>
              <div className={ui.tools}>
                {query && (
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => filter("")}>
                    Newest
                  </Button>
                )}
                {data.nextSource && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => filter("sourceBefore=" + data.nextSource)}
                  >
                    Older statements
                  </Button>
                )}
              </div>
            </section>
          )}
          {tab === "History" && (
            <section className={ui.stack}>
              <div>
                <h2>Revision history</h2>
                <p>Archived text is for review. Always check current evidence before using a claim.</p>
              </div>
              {!data.history.length && <p>Changes to the brief and evidence will appear here.</p>}
              <ol className={ui.list}>
                {data.history.map((h) => (
                  <li key={h.revision}>
                    <details>
                      <summary>
                        Revision {h.revision} ·{" "}
                        {h.action === "save"
                          ? "Edited brief"
                          : h.action === "publish"
                            ? "Approved statement"
                            : "Withdrew statement"}{" "}
                        · {h.yours ? "You" : "Workspace admin"} · {shortDate(h.savedAt)}
                      </summary>
                      <div className={ui.stack}>
                        {h.archivedStatement && <div className={ui.block}>{h.archivedStatement}</div>}
                        {h.action === "save" && !h.changes.length && <p>No wording changed.</p>}
                        {h.changes.map((item) => (
                          <div key={item.label} className={ui.diff}>
                            <strong>{item.label}</strong>
                            {item.from && <del className={ui.meta}>{item.from}</del>}
                            <span>{item.to || "Cleared"}</span>
                          </div>
                        ))}
                      </div>
                    </details>
                  </li>
                ))}
              </ol>
              <div className={ui.tools}>
                {query && (
                  <Button size="sm" variant="outline" onClick={() => filter("")}>
                    Newest
                  </Button>
                )}
                {data.next && (
                  <Button size="sm" variant="outline" onClick={() => filter("before=" + data.next)}>
                    Earlier changes
                  </Button>
                )}
              </div>
            </section>
          )}
          <aside className={ui.stack + " " + ui.aside}>
            {tab === "Evidence" && data.admin && <AddEvidence busy={disabled} save={save} />}
            {tab !== "Evidence" && (
              <div className={ui.compact}>
                <h2>Evidence</h2>
                {data.document.sources.length ? (
                  <div className={ui.compact}>
                    <div className={ui.block}>{data.document.sources[0].statement}</div>
                    <small>Latest approval · Expires {shortDate(data.document.sources[0].expiresAt)}</small>
                  </div>
                ) : (
                  <p>No current approvals. Add a dated source to support your first statement.</p>
                )}
                <div>
                  <Button
                    size="sm"
                    variant="outline"
                    type="button"
                    disabled={busy}
                    onClick={() => switchTab("Evidence")}
                  >
                    {data.admin ? "Manage evidence" : "View evidence"}
                  </Button>
                </div>
              </div>
            )}
            <div className={ui.line + " " + ui.compact}>
              <h2>Product notes</h2>
              <p>Existing website and onboarding notes are unverified. They cannot approve a claim.</p>
              {data.document.legacyContext && (
                <details>
                  <summary>Read notes</summary>
                  <div className={ui.block}>{data.document.legacyContext}</div>
                </details>
              )}
              <div>
                <Link href="/product-context">
                  {data.admin ? "Edit product notes" : "View product notes"}
                </Link>
              </div>
            </div>
            <div className={ui.line + " " + ui.compact}>
              <div>
                <Link href="/ai-sdr">Review AI SDR setup</Link>
              </div>
              <div>
                <Link href="/settings?tab=offer">Offer and writing rules</Link>
              </div>
              <div>
                <Link href="/outbox">Review existing drafts</Link>
              </div>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
