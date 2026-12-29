"use client";
import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useLiveVersion } from "@/components/dashboard/use-live-version";
import {
  keyOf,
  selectorOf,
  maxRefs,
  type Selector,
  type Kind,
  type CatalogItem,
  type Column,
} from "@/lib/sales/records/contract";
import { exportPage } from "@/lib/sales/records/file";
import { RecordGrid, type Edit } from "./record-grid";
import { CellEditor } from "./editor";
import { Filters, Columns, SaveView, sentence } from "./controls";
import { Fields } from "./catalog";
import { Contents, Panel, Problem } from "./panel";
import { ImportReview } from "./imports";
import {
  label,
  columnFor,
  columnKey,
  initial,
  viewLink,
  readable,
  columnsEqual,
  local,
  widthKey,
  useData,
  type Session,
  type Draft,
  type Page,
  type Catalog,
  type View,
} from "./client";
import ui from "./views.module.css";

type PanelState = "columns" | "filters" | "save" | "fields" | "import" | "review" | Edit;
type ViewResult = { items: View[]; next?: string };
const viewId = (id?: string) => (id ? "&id=" + encodeURIComponent(id) : "");
export function Views({ session }: { session: Session }) {
  const params = useSearchParams();
  const kind = params.get("kind") === "company" ? "company" : "contact";
  const record = params.get("record") ?? undefined;
  const id = record ? undefined : (params.get("view") ?? undefined);
  const { version, refresh } = useLiveVersion(session.stream, 6000);
  const [reload, reset] = useState(0);
  const [notice, say] = useState("");
  const catalog = useData<{ admin: boolean; items: CatalogItem[] }>(
    session,
    "fields?kind=" + kind + "&archived=true&take=100",
    version,
  );
  const info = useData<ViewResult>(
    session,
    id ? "views?kind=" + kind + viewId(id) : undefined,
    version,
    undefined,
    false,
    reload,
  );
  const active = info.value?.items[0];
  const scope = [session.marker, kind, id, record, reload].join("/");
  function browse(id?: string, message = "") {
    say(message);
    const path = viewLink(kind, id);
    if (path !== location.pathname + location.search) window.history.pushState(null, "", path);
    // Changing the workspace key already remounts the table and saved
    // views. Its field catalog is unchanged when switching between views.
    reset((n) => n + 1);
  }
  const blocked = catalog.error || info.error;
  const destination = kind === "contact" ? "/crm" : "/crm?tab=entities";
  return (
    <div className={ui.page}>
      <div className={ui.top}>
        <div className={ui.inline}>
          <h1>CRM views</h1>
          <Link href={destination} className={ui.under}>
            Grouped list
          </Link>
          <Link href={"/crm/research?kind=" + kind} className={ui.under}>
            Workbooks
          </Link>
          <span role="status" className={ui.notice}>
            {notice}
          </span>
        </div>
        <nav aria-label="Record type" className={ui.inline}>
          {(["contact", "company"] as const).map((k) => (
            <Link
              aria-current={k === kind ? "page" : undefined}
              key={k}
              href={viewLink(k)}
              onClick={() => say("")}
            >
              {k === "contact" ? "Contacts" : "Companies"}
            </Link>
          ))}
        </nav>
      </div>
      {blocked ? (
        <div className={ui.empty}>
          <Problem text={blocked} />
          <div className={ui.inline}>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                refresh();
                reset((n) => n + 1);
              }}
            >
              Retry
            </Button>
            <Button size="sm" variant="outline" onClick={() => browse()}>
              All records
            </Button>
          </div>
        </div>
      ) : catalog.value && (!id || active?.content) ? (
        <Workspace
          key={scope}
          session={{ ...session, admin: Boolean(catalog.value.admin) }}
          kind={kind}
          record={record}
          catalog={new Map(catalog.value.items.map((f) => [f.fieldId, f]))}
          view={active}
          version={catalog.version}
          refresh={refresh}
          browse={browse}
          notify={say}
        />
      ) : (
        <p>Loading workspace views</p>
      )}
    </div>
  );
}

type Base = {
  session: Session;
  kind: Kind;
  record?: string;
  catalog: Catalog;
  view?: View;
  version: string;
  refresh: () => void;
  browse: (id?: string, message?: string) => void;
  notify: (s: string) => void;
};

function references(draft: Draft) {
  const items = draft.presentation.columns.map(selectorOf);
  const { sort, filters } = draft.definition;
  if (sort) items.push(sort.field);
  for (const f of filters ?? []) items.push(f.field);
  return new Map(items.filter((s) => s.kind === "custom").map((s) => [s.fieldId, s]));
}

function Workspace({ session, kind, record, catalog: remote, view, version, refresh, browse, notify }: Base) {
  const [created, remember] = useState<CatalogItem[]>([]);
  const catalog = new Map(remote);
  for (const f of created) if (!catalog.has(f.fieldId)) catalog.set(f.fieldId, f);
  const [saved] = useState(view);
  const [draft, setDraft] = useState<Draft>(() => {
    if (saved?.content)
      return { definition: saved.content.definition, presentation: saved.content.presentation };
    const base = initial(kind);
    if (record)
      base.presentation.columns = [
        "name",
        kind === "contact" ? "company" : "domain",
        ...[...catalog.values()]
          .filter((f) => !f.archived)
          .slice(0, 8)
          .map(columnFor),
      ];
    return base;
  });
  const { definition, presentation } = draft;
  const { columns, density } = presentation;
  const [selected, select] = useState<string[]>([]);
  const [announcement, announce] = useState("");
  const [search, type] = useState(definition.search ?? "");
  const [panel, open] = useState<PanelState | null>(null);
  const [more, expand] = useState(false);
  const [problem, fail] = useState("");
  const [pages, setPages] = useState<{ cursor: string; offset: number }[]>([]);
  const current = pages.at(-1);
  const pageSizeKey = widthKey(session, kind) + ":size";
  const [take, show] = useState(() => (local(pageSizeKey) === "25" ? 25 : 50));
  const refs = references(draft);
  const stale = [...refs.values()].filter((f) => {
    const now = catalog.get(f.fieldId);
    return !now || now.archived || now.revision !== f.definitionRevision;
  });
  const active = [...catalog.values()].filter((f) => !f.archived);
  const changed = view?.revision !== saved?.revision;
  const locked = changed || !!stale.length;
  const [rowVersion, reloadRows] = useState(0);
  const result = useData<Page>(
    session,
    locked ? undefined : "query/v2",
    version + "/" + rowVersion,
    { query: definition, columns, take, cursor: current?.cursor, ...(record && { ids: [record] }) },
    true,
  );
  const compatible = result.value && columnsEqual(columns, result.value.columns);
  const rows = compatible ? result.value!.rows : [];
  const disabled = !result.current || !!result.error || locked;
  const chosen = rows.filter((r) => selected.includes(r.id));
  const edited =
    !!saved?.content &&
    JSON.stringify(draft) !==
      JSON.stringify({ definition: saved.content.definition, presentation: saved.content.presentation });
  const custom = columns
    .flatMap((c) => (typeof c === "string" ? [] : (catalog.get(c.fieldId) ?? [])))
    .filter((f) => !f.archived);
  function reset() {
    select([]);
    setPages([]);
    fail("");
  }
  function apply(next: Draft, msg = "") {
    const fields = references(next);
    if (fields.size > maxRefs) {
      open(null);
      fail("This view uses more than eight custom fields. Remove a column, sort or filter first.");
      return;
    }
    setDraft(next);
    type(next.definition.search ?? "");
    reset();
    open(null);
    notify(msg);
  }
  function savedChange(message: string) {
    open(null);
    select([]);
    notify(message);
    reloadRows((n) => n + 1);
  }
  function fieldChanged(message: string, f?: CatalogItem) {
    if (f && !f.archived && !catalog.has(f.fieldId) && columns.length < 12 && refs.size < maxRefs) {
      remember((list) => [...list, f]);
      apply({ ...draft, presentation: { ...presentation, columns: [...columns, columnFor(f)] } }, message);
      refresh();
    } else {
      open(null);
      select([]);
      notify(message);
      refresh();
    }
  }
  function searchFor(e: FormEvent) {
    e.preventDefault();
    apply({ ...draft, definition: { ...definition, search: search.trim() || undefined } });
  }
  function sortBy(field: Selector) {
    const prev = definition.sort;
    const dir = prev && keyOf(prev.field) === keyOf(field) ? prev.direction : undefined;
    const sort =
      dir === "desc" ? undefined : { field, direction: dir === "asc" ? ("desc" as const) : ("asc" as const) };
    apply({ ...draft, definition: { ...definition, sort } });
    announce(
      sort
        ? "Sorted by " + label(field, catalog) + (sort.direction === "asc" ? ", ascending." : ", descending.")
        : "Default order restored.",
    );
  }
  function exportRows() {
    try {
      const batch = chosen.length ? chosen : rows;
      const csv = exportPage(columns, batch, catalog);
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = "scalar-" + kind + "-values.csv";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      notify(batch.length + (batch.length === 1 ? " record exported." : " records exported."));
    } catch (err) {
      fail(readable(err));
    }
  }
  function toPage(where: { cursor: string; offset: number }[]) {
    setPages(where);
    select([]);
    notify("");
  }
  const scopeText = record ? "Selected record" : kind === "contact" ? "All contacts" : "All companies";
  const filters = definition.filters ?? [];
  const chips = !!(filters.length || definition.search || definition.tags?.length || definition.sort);
  return (
    <>
      <div className={ui.apart}>
        <div className={ui.inline}>
          <Picker
            record={record}
            session={session}
            version={version}
            kind={kind}
            saved={saved}
            browse={browse}
          />
          {saved && edited && <small>Edited</small>}
          {record && (
            <Button variant="outline" size="sm" onClick={() => browse()}>
              Show all
            </Button>
          )}
          {!record && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => open("save")}
              disabled={changed || (locked && !saved)}
            >
              {saved ? "Manage view" : "Save view"}
            </Button>
          )}
          <span className={ui.more}>
            <Button
              size="sm"
              variant="outline"
              aria-controls="record-actions"
              aria-expanded={more}
              onClick={() => expand(!more)}
            >
              Actions
            </Button>
          </span>
        </div>
        <div className={ui.inline + " " + ui.actions} id="record-actions" data-open={more}>
          <Button size="sm" variant="ghost" onClick={refresh}>
            Refresh
          </Button>
          <Button size="sm" variant="outline" onClick={() => open("fields")}>
            Fields
          </Button>
          {session.admin && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => open("import")}
              disabled={!active.length}
              title={!active.length ? "Create an active field to import values" : undefined}
            >
              Import CSV
            </Button>
          )}
          <Button size="sm" variant="outline" disabled={disabled || !rows.length} onClick={exportRows}>
            {chosen.length ? "Export selected" : "Export page"}
          </Button>
        </div>
      </div>
      {locked ? (
        <section className={ui.empty}>
          <strong>{changed ? "This saved view has changed." : "Review changes to your fields"}</strong>
          <p>
            {changed
              ? "Reload the current revision before continuing."
              : "A referenced field was changed or archived. Your saved view still refers to the older definition."}
          </p>
          <div className={ui.inline}>
            {changed ? (
              <Button size="sm" onClick={() => browse(saved?.id)}>
                Reload view
              </Button>
            ) : (
              <Button size="sm" onClick={() => open("review")}>
                Review definitions
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={() => browse()}>
              All records
            </Button>
          </div>
        </section>
      ) : (
        <>
          {!chosen.length && (
            <div className={ui.apart}>
              <form onSubmit={searchFor} className={ui.search}>
                <Input
                  type="search"
                  size="sm"
                  aria-label="Search records"
                  placeholder={
                    kind === "contact" ? "Name, company, title or email" : "Name, domain or industry"
                  }
                  maxLength={120}
                  value={search}
                  onChange={(e) => type(e.target.value)}
                />
                <Button type="submit" variant="outline" size="sm">
                  Search
                </Button>
              </form>
              <div className={ui.inline}>
                <Button size="sm" variant="outline" onClick={() => open("filters")}>
                  Filters{filters.length > 0 ? " (" + filters.length + ")" : ""}
                </Button>
                <Button size="sm" variant="outline" onClick={() => open("columns")}>
                  Columns
                </Button>
                {edited && (
                  <Button size="sm" variant="ghost" onClick={() => browse(saved?.id)}>
                    Revert
                  </Button>
                )}
              </div>
            </div>
          )}
          {chips && (
            <div className={ui.chips}>
              {definition.search && <span>Search · {definition.search}</span>}
              {definition.tags?.map((t) => (
                <span key={t}>Tag · {t}</span>
              ))}
              {filters.map((f, i) => (
                <span key={i}>
                  {i ? (definition.logic === "any" ? "or " : "and ") : ""}
                  {sentence(f, catalog)}
                </span>
              ))}
              {definition.sort && (
                <span>
                  {label(definition.sort.field, catalog)} ·{" "}
                  {definition.sort.direction === "asc" ? "Ascending" : "Descending"}
                </span>
              )}
              <Button
                size="sm"
                variant="ghost"
                onClick={() => apply({ ...draft, definition: initial(kind).definition })}
              >
                Clear all
              </Button>
            </div>
          )}
          {chosen.length > 0 && (
            <div className={ui.bulk}>
              <strong>{chosen.length} selected on this page</strong>
              <Button size="sm" variant="outline" asChild>
                <Link
                  href={
                    "/crm/research?" +
                    new URLSearchParams({ kind, records: chosen.map((r) => r.id).join(",") })
                  }
                >
                  Use in workbook
                </Link>
              </Button>
              {custom.length > 0 ? (
                <select
                  disabled={disabled}
                  aria-label="Edit selected records"
                  value=""
                  onChange={(e) => {
                    const field = catalog.get(e.target.value);
                    if (field) open({ field, rows: chosen, columns });
                  }}
                >
                  <option value="">Edit field</option>
                  {custom.map((f) => (
                    <option key={f.fieldId} value={f.fieldId}>
                      {f.label}
                    </option>
                  ))}
                </select>
              ) : (
                <Button size="sm" variant="outline" onClick={() => open("columns")}>
                  Show a custom field
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => select([])}>
                Clear selection
              </Button>
            </div>
          )}
          <div className={ui.frame}>
            <span role="status" className="sr-only">
              {announcement}
            </span>
            <RecordGrid
              session={session}
              catalog={catalog}
              kind={kind}
              columns={columns}
              rows={rows}
              sort={definition.sort}
              density={density}
              selected={chosen.map((r) => r.id)}
              select={(ids) => {
                select(ids);
                notify("");
                announce(ids.length ? ids.length + " selected." : "Selection cleared.");
              }}
              sortBy={sortBy}
              edit={open}
              announce={notify}
              loading={result.busy && !compatible}
              busy={result.busy}
              disabled={disabled}
              offset={current?.offset ?? 0}
            />
            {result.error ? (
              <div className={ui.empty}>
                <Problem text={result.error} />
                <div className={ui.inline}>
                  <Button size="sm" variant="outline" onClick={refresh}>
                    Retry
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => apply(initial(kind))}>
                    Reset table
                  </Button>
                  {current && (
                    <Button size="sm" variant="outline" onClick={() => toPage([])}>
                      First page
                    </Button>
                  )}
                </div>
              </div>
            ) : (
              result.current &&
              !rows.length && (
                <div className={ui.empty}>
                  <strong>
                    {current
                      ? "No more records."
                      : chips
                        ? "No matching records."
                        : record
                          ? "This record is unavailable."
                          : "No records yet."}
                  </strong>
                  <div className={ui.inline}>
                    {chips ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => apply({ ...draft, definition: initial(kind).definition })}
                      >
                        Reset filters
                      </Button>
                    ) : (
                      <Button asChild size="sm" variant="outline">
                        <Link href={kind === "contact" ? "/crm/new" : "/crm/entity/new"}>Add {kind}</Link>
                      </Button>
                    )}
                  </div>
                </div>
              )
            )}
          </div>
          <div className={ui.apart}>
            <span className={ui.count} aria-live="polite" aria-atomic="true">
              {scopeText} ·{" "}
              {result.busy && !result.current
                ? "Refreshing"
                : rows.length
                  ? (current?.offset ?? 0) + 1 + " to " + ((current?.offset ?? 0) + rows.length)
                  : "0 shown"}
            </span>
            <div className={ui.inline}>
              <select
                aria-label="Rows per page"
                value={take}
                onChange={(e) => {
                  local(pageSizeKey, e.target.value);
                  show(Number(e.target.value));
                  toPage([]);
                }}
              >
                <option value="25">25 rows</option>
                <option value="50">50 rows</option>
              </select>
              <Button
                size="sm"
                variant="outline"
                disabled={!pages.length}
                onClick={() => toPage(pages.slice(0, -1))}
              >
                Previous
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={disabled || !result.value?.next}
                onClick={() =>
                  toPage([
                    ...pages,
                    { cursor: result.value!.next!, offset: (current?.offset ?? 0) + rows.length },
                  ])
                }
              >
                Next
              </Button>
            </div>
          </div>
          <Problem text={problem} />
        </>
      )}
      {panel && (
        <Panel close={() => open(null)}>
          {panel === "columns" ? (
            <Columns
              catalog={catalog}
              kind={kind}
              display={presentation}
              done={(v) => apply({ ...draft, presentation: v })}
            />
          ) : panel === "filters" ? (
            <Filters
              catalog={catalog}
              definition={definition}
              done={(v) => apply({ ...draft, definition: v })}
            />
          ) : panel === "fields" ? (
            <Fields catalog={catalog} session={session} kind={kind} done={fieldChanged} />
          ) : panel === "review" ? (
            <Rebind
              catalog={catalog}
              draft={draft}
              done={(next) => apply(next, "Updated the table. Save to keep this revision.")}
            />
          ) : panel === "save" ? (
            <SaveView session={session} draft={draft} locked={locked} view={saved} finish={browse} />
          ) : panel === "import" ? (
            <ImportReview catalog={catalog} session={session} kind={kind} done={savedChange} />
          ) : (
            <CellEditor session={session} selection={panel} done={savedChange} />
          )}
        </Panel>
      )}
    </>
  );
}

function Picker({
  session,
  version,
  kind,
  saved,
  browse,
  record,
}: Pick<Base, "session" | "version" | "kind" | "browse" | "record"> & { saved?: View }) {
  const [stack, paginate] = useState<string[]>([]);
  const before = stack.at(-1);
  const { value, error, busy } = useData<ViewResult>(
    session,
    "views?kind=" + kind + "&take=50" + (before ? "&before=" + before : ""),
    version,
  );
  const options = value?.items ?? [];
  const all = saved && !options.some((v) => v.id === saved.id) ? [saved, ...options] : options;
  const next = value?.next;
  return (
    <>
      <select
        value={record ? "single" : (saved?.id ?? "")}
        aria-label="Saved views"
        title={saved?.name}
        onChange={(e) => browse(e.target.value || undefined)}
      >
        {record && (
          <option value="single" disabled>
            Selected record
          </option>
        )}
        <option value="">{kind === "contact" ? "All contacts" : "All companies"}</option>
        {all.map((v) => (
          <option key={v.id} value={v.id}>
            {v.name} · {v.visibility === "PRIVATE" ? "Private" : "Workspace"}
            {v.stale ? " (review fields)" : ""}
          </option>
        ))}
      </select>
      {!!stack.length && (
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => paginate(stack.slice(0, -1))}>
          Earlier views
        </Button>
      )}
      {next && (
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => paginate([...stack, next])}>
          More views
        </Button>
      )}
      <Problem text={error} />
    </>
  );
}

function Rebind({ catalog, draft, done }: { catalog: Catalog; draft: Draft; done: (v: Draft) => void }) {
  const { definition, presentation } = draft;
  const { sort, filters } = definition;
  const refs = references(draft);
  const items = [...refs.values()].filter((s) => {
    const f = catalog.get(s.fieldId);
    return !f || f.archived || f.revision !== s.definitionRevision;
  });
  function current(s: Selector) {
    if (s.kind === "core") return s;
    const f = catalog.get(s.fieldId);
    return f && !f.archived ? columnFor(f) : null;
  }
  const columns = presentation.columns.flatMap((col): Column[] => {
    if (typeof col === "string") return [col];
    const s = current(col);
    return s?.kind === "custom" ? [s] : [];
  });
  const active = filters?.flatMap((f) => {
    const field = current(f.field);
    return field ? [{ ...f, field }] : [];
  });
  const sorted = sort && current(sort.field);
  function accept() {
    done({
      definition: {
        ...definition,
        filters: active?.length ? active : undefined,
        logic: active?.length ? definition.logic : undefined,
        sort: sorted && sort ? { field: sorted, direction: sort.direction } : undefined,
      },
      presentation: { ...presentation, columns: columns.length ? columns : ["name"] },
    });
  }
  return (
    <Contents
      title="Review definitions"
      subtitle="Changes apply to this table. Save the view separately to share changes."
    >
      <ol className={ui.list}>
        {items.map((s) => {
          const f = catalog.get(s.fieldId);
          const pin = !!f && !f.archived;
          const effects = [
            ...(presentation.columns.some((col) => columnKey(col) === s.fieldId) ? ["Column"] : []),
            ...(sort && keyOf(sort.field) === s.fieldId ? ["Sort"] : []),
            ...(filters ?? []).flatMap((cond, i) =>
              keyOf(cond.field) === s.fieldId
                ? ["Condition " + (i + 1) + " · " + sentence(cond, catalog)]
                : [],
            ),
          ];
          return (
            <li key={s.fieldId}>
              <strong>{f?.label ?? "Unavailable field"}</strong>
              <small>
                {f?.key ?? s.fieldId} · Revision {s.definitionRevision}
                {pin ? " to " + f.revision : f?.archived ? " · Archived" : " · Unavailable"}
              </small>
              {effects.map((effect) => (
                <div key={effect}>
                  {pin ? "Update" : "Remove"} · {effect}
                </div>
              ))}
            </li>
          );
        })}
      </ol>
      {active?.length !== filters?.length && (
        <p>Removing conditions may change which records appear. Check the results before editing records.</p>
      )}
      {!columns.length && <p>Name will be the only visible column.</p>}
      <div className={ui.inline}>
        <Button size="sm" onClick={accept}>
          Use current definitions
        </Button>
      </div>
    </Contents>
  );
}
