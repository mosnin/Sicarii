"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { useLiveVersion } from "@/components/dashboard/use-live-version";
import { rows as schema, type Row } from "@/lib/sales/workbook/contract";
import type { CatalogItem } from "@/lib/sales/records/contract";
import { starters } from "@/lib/sales/workbook/templates";
import { useData, viewLink, type Session } from "../views/client";
import { Check, Panel, Problem } from "../views/panel";
import { Desk } from "./desk";
import { Editor } from "./editor";
import { bookUrl, plural, time, audience, usePages, type Books, type Data, type Content } from "./shared";
import ui from "./workbook.module.css";

type ListProps = Data & { ids: string[]; openBook: (id: string) => void };
function Library({ kind, ids, version, openBook, ...other }: ListProps) {
  const cursor = usePages<string>();
  const [archived, include] = useState(false);
  const [draft, create] = useState<Content>();
  const current = useData<Books>(other.session, "workbooks/list", version, {
    kind,
    archived,
    before: cursor.value,
    take: 15,
  });
  const templates = starters(kind);
  function start(key: string) {
    const template = templates.find((x) => x.key === key)!;
    create({
      name: template.key === "blank" ? "" : template.name,
      visibility: "PRIVATE",
      definition: template.definition,
    });
  }
  return (
    <div className={ui.stack}>
      <header className={ui.apart}>
        <div className={ui.line}>
          <h1>Workbooks</h1>
          <nav aria-label="Record type" className={ui.tabs}>
            {(["contact", "company"] as const).map((k) => (
              <Link
                key={k}
                href={bookUrl(k, undefined, k === kind ? ids : [])}
                aria-current={k === kind ? "page" : undefined}
              >
                {k === "company" ? "Companies" : "Contacts"}
              </Link>
            ))}
          </nav>
        </div>
        <Button size="sm" onClick={() => start("blank")}>
          New workbook
        </Button>
      </header>
      {ids.length > 0 && (
        <div className={ui.banner}>
          <strong>{plural(ids.length, "selected record")}</strong>
          <p>Choose a workbook or start from a template to use this selection.</p>
          <Link className={ui.link} href={bookUrl(kind)}>
            Clear
          </Link>
        </div>
      )}
      <div className={ui.apart}>
        <h2>Saved workbooks</h2>
        <Check
          id="include-archived"
          checked={archived}
          onChange={(on) => {
            cursor.reset();
            include(on);
          }}
        >
          Show archived
        </Check>
      </div>
      <Problem text={current.error} />
      {!current.value && current.busy && <p role="status">Loading workbooks...</p>}
      {current.value?.items.length === 0 && (
        <div className={ui.empty}>
          <strong>No saved workbooks for {kind === "contact" ? "contacts" : "companies"}</strong>
          <p>Start from a template below. Choose CRM records after saving the columns.</p>
        </div>
      )}
      {!!current.value?.items.length && (
        <ul className={ui.library}>
          {current.value.items.map((b) => (
            <li key={b.id}>
              <Link href={bookUrl(kind, b.id, ids)}>
                <strong>{b.name}</strong>
                <span>
                  {b.archived ? "Archived" : audience(b)} · Revision {b.revision}
                </span>
                <span>{time(b.updatedAt)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {cursor.pager(current.value?.next, current.busy)}
      <h2>Start from a template</h2>
      <ul className={ui.library}>
        {templates.slice(1).map((t) => (
          <li key={t.key} className={ui.recipe}>
            <div>
              <strong>{t.name}</strong>
              <p>{t.detail}</p>
            </div>
            <Button variant="outline" size="sm" aria-label={"Use " + t.name} onClick={() => start(t.key)}>
              Use template
            </Button>
          </li>
        ))}
      </ul>
      {draft && (
        <Panel close={() => create(undefined)}>
          <Editor {...other} kind={kind} version={version} initial={draft} done={(id) => openBook(id)} />
        </Panel>
      )}
    </div>
  );
}
export function Workbooks({ session }: { session: Session }) {
  const p = useSearchParams();
  const kind = p.get("kind") === "company" ? "company" : "contact";
  const id = p.get("book") ?? undefined;
  const raw = p.get("records");
  const ids = raw?.split(",") ?? [];
  const selection = raw ? schema.safeParse(ids.map((id) => ({ id }))) : undefined;
  const { version: eventVersion, refresh } = useLiveVersion(session.stream, 6000);
  const [revision, update] = useState(0);
  const version = eventVersion + "/" + revision;
  const fields = useData<{ admin: boolean; items: CatalogItem[] }>(
    session,
    "fields?kind=" + kind + "&archived=true&take=100",
    eventVersion,
  );
  const books = useData<Books>(session, id ? "workbooks/list" : undefined, version, { kind, id });
  const book = books.value?.items[0];
  const data: Data = {
    session: { ...session, admin: session.admin && !!fields.value?.admin },
    kind,
    catalog: new Map(fields.value?.items.map((f) => [f.fieldId, f])),
    version,
  };
  const invalid = (selection && !selection.success) || ids.length !== new Set(ids).size;
  const problem = invalid
    ? "Check the selection. Use up to 50 distinct CRM IDs."
    : fields.error || books.error;
  const scope = session.marker + ":" + kind + ":" + (id ?? "") + ":" + (raw ?? "");
  const loading = !fields.value || (id && !book?.version);
  function openBook(id: string, records?: Row[]) {
    window.history.pushState(null, "", bookUrl(kind, id, records ? records.map((r) => r.id) : ids));
  }
  return (
    <div className={ui.page}>
      {problem && !invalid && !loading && (
        <div className={ui.banner}>
          <Problem text={problem + " Showing the last loaded version."} />
          <Button variant="outline" size="sm" onClick={refresh}>
            Retry
          </Button>
        </div>
      )}
      {problem && (invalid || loading) ? (
        <div className={ui.stack}>
          <Problem text={problem} />
          <div className={ui.line}>
            <Link className={ui.link} href={bookUrl(kind)}>
              All workbooks
            </Link>
            <Button variant="outline" size="sm" onClick={refresh}>
              Retry
            </Button>
          </div>
        </div>
      ) : loading ? (
        <p role="status">Loading workbook data...</p>
      ) : book?.version ? (
        <Desk
          key={scope}
          {...data}
          book={{ ...book, version: book.version }}
          initial={selection?.success ? selection.data : []}
          reload={() => update((n) => n + 1)}
          openBook={openBook}
        />
      ) : (
        <Library key={scope} {...data} ids={ids} openBook={openBook} />
      )}
      <nav className={ui.foot} aria-label="Related tools">
        <Link className={ui.link} href={viewLink(kind)}>
          CRM views
        </Link>
        <Link className={ui.link} href="/sales?view=research">
          Treg research
        </Link>
        <Link className={ui.link} href="/sales?view=projects">
          Sales projects
        </Link>
      </nav>
    </div>
  );
}
