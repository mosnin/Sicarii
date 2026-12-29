"use client";

import { workspaceFetch } from "@/lib/workspace-fetch";

/*
 * The CRM lists as one grouped list per tab: a group per pipeline stage, in
 * pipeline order, each with a sticky header that folds. Rows carry one
 * title, one meta line of outlined pills and the last-updated date on the
 * right. Adapted from yoji (Apache-2.0); the grammar is in group-list.tsx and
 * the `.glist-*` rules in globals.css.
 */

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import { Checkmark, ChevronDown, Dismiss, Search, SpinnerArc, Target } from "@/components/jiggicons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { inputClear } from "@/lib/transitions";
import { BulkEnrichModal } from "@/components/dashboard/bulk-enrich-modal";
import { CrmAvatar } from "@/components/dashboard/crm-avatar";
import { Group, GroupList, HiddenGroups } from "@/components/dashboard/group-list";

/* ---------- Types passed in from the server ---------- */

export type CrmContact = {
  id: string;
  name: string | null;
  email: string | null;
  title: string | null;
  status: string;
  imageUrl: string | null;
  updatedAt: string;
  entity: { id: string; name: string } | null;
};

export type CrmEntity = {
  id: string;
  name: string;
  status: string;
  industry: string | null;
  domain: string | null;
  location: string | null;
  logoUrl: string | null;
  updatedAt: string;
  _count: { contacts: number };
};

/* -------- Status helpers -------- */

function statusColor(status: string) {
  switch (status) {
    case "CONTACTED":
    case "REPLIED":
      return "orange";
    case "QUALIFIED":
    case "WON":
      return "success";
    case "LOST":
      return "destructive";
    default:
      return "secondary";
  }
}

function statusLabel(status: string) {
  const map: Record<string, string> = {
    NEW: "New", ENRICHED: "Enriched", LEAD: "Lead", CONTACTED: "Contacted",
    REPLIED: "Replied", QUALIFIED: "Qualified", WON: "Won", LOST: "Lost", ARCHIVED: "Archived",
  };
  return map[status] ?? status;
}

const STATUS_RANK: Record<string, number> = {
  NEW: 0, ENRICHED: 1, CONTACTED: 2, REPLIED: 3, QUALIFIED: 4, WON: 5, LOST: 6, ARCHIVED: 7,
};

// Fit score chip (0-100) vs. saved product context.
function FitChip({ score }: { score?: number }) {
  if (score == null) return null;
  const tone =
    score >= 70 ? "bg-green-500/10 text-green-600 dark:text-green-400"
    : score >= 40 ? "bg-primary/10 text-primary"
    : "bg-muted text-muted-foreground";
  return (
    <span className={cn("inline-flex h-5 shrink-0 items-center gap-1 rounded-[4px] px-1.5 text-xs font-medium tabular-nums", tone)}>
      <Target animate="none" className="size-3" />
      {score}
    </span>
  );
}

/* -------- primitives -------- */

function RowCheckbox({ checked, onToggle, label }: { checked: boolean; onToggle: () => void; label: string }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      onClick={onToggle}
      className={cn(
        "flex size-4 shrink-0 items-center justify-center rounded-[3px] border transition-colors",
        checked ? "border-primary bg-primary text-primary-foreground" : "border-input bg-background hover:border-primary"
      )}
    >
      {checked && <Checkmark animate="none" className="size-3" />}
    </button>
  );
}

/* -------- row parts -------- */

// An outlined meta pill; `wide` pills only show from 640px.
function Pill({ children, wide }: { children: React.ReactNode; wide?: boolean }) {
  return <span className={cn("glist-pill", wide && "is-wide")}>{children}</span>;
}

// The company a contact belongs to, with its square avatar.
function RecordChip({ label }: { label: string }) {
  return (
    <span className="glist-pill">
      <CrmAvatar label={label} shape="square" size={14} />
      <span>{label}</span>
    </span>
  );
}

function updatedLabel(iso: string) {
  return new Date(iso).toLocaleDateString();
}

type SortOption<T> = { id: string; label: string; cmp: (a: T, b: T) => number };

/* ================= generic browser ================= */

// Rows shown per group before "Show more", so a long stage stays light.
const GROUP_LIMIT = 50;

function CrmBrowser<T extends { id: string }>({
  items,
  kind,
  noun,
  deleteEndpoint,
  enrichEndpoint,
  searchText,
  sortOptions,
  hrefFor,
  renderRow,
  searchPlaceholder,
  stageOf,
  addHref,
}: {
  items: T[];
  kind: "contact" | "entity";
  noun: string;
  deleteEndpoint: string;
  enrichEndpoint: string;
  searchText: (i: T) => string;
  sortOptions: SortOption<T>[];
  hrefFor: (i: T) => string;
  renderRow: (i: T, score: number | undefined, ranked: boolean) => React.ReactNode;
  searchPlaceholder: string;
  /** Pipeline stage of an item; groups follow STAGE_ORDER. */
  stageOf: (i: T) => string;
  /** Where a group's add control goes. */
  addHref: string;
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();

  const [query, setQuery] = useState("");
  const [sortId, setSortId] = useState(sortOptions[0].id);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [smart, setSmart] = useState<string[] | null>(null);
  const [smartLoading, setSmartLoading] = useState(false);
  const [smartErr, setSmartErr] = useState<string | null>(null);
  // Clearing the search dissolves the query (Transitions.dev input clear).
  // The controller empties the field; onCleared resets what the query drove.
  const searchRef = useRef<HTMLDivElement>(null);
  const searchClear = useRef<ReturnType<typeof inputClear> | null>(null);
  useEffect(() => {
    if (!searchRef.current) return;
    const ctl = inputClear(searchRef.current, {
      onCleared: () => {
        setQuery("");
        setSmart(null);
      },
    });
    searchClear.current = ctl;
    return () => ctl.destroy();
  }, []);

  // Fit scoring vs. saved product context
  const [scores, setScores] = useState<Record<string, number> | null>(null);
  const [fitActive, setFitActive] = useState(false);
  const [fitLoading, setFitLoading] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);

  // selection
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState(false);

  // enrich modal
  const [modalOpen, setModalOpen] = useState(false);
  const [modalState, setModalState] = useState<"confirm" | "running" | "done">("confirm");
  const [resultText, setResultText] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? items.filter((i) => searchText(i).toLowerCase().includes(q)) : items;
  }, [items, query, searchText]);

  const sorted = useMemo(() => {
    if (smart) {
      const rank = new Map(smart.map((id, idx) => [id, idx] as const));
      return [...filtered].sort((a, b) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9));
    }
    if (fitActive && scores) {
      return [...filtered].sort((a, b) => (scores[b.id] ?? -1) - (scores[a.id] ?? -1));
    }
    const opt = sortOptions.find((o) => o.id === sortId) ?? sortOptions[0];
    return [...filtered].sort(opt.cmp);
  }, [filtered, sortId, smart, fitActive, scores, sortOptions]);

  // A ranked order (smart sort or fit) is one list; otherwise one group per
  // pipeline stage, in pipeline order, keeping the chosen sort inside each.
  const ranked = Boolean(smart) || (fitActive && Boolean(scores));
  const groups = useMemo(() => {
    if (ranked) {
      return [{ key: "ranked", title: smart ? "Best match first" : "Best fit first", items: sorted }];
    }
    const byStage = new Map<string, T[]>();
    for (const item of sorted) {
      const stage = stageOf(item);
      const list = byStage.get(stage);
      if (list) list.push(item);
      else byStage.set(stage, [item]);
    }
    return [...byStage.entries()]
      .sort(([a], [b]) => (STATUS_RANK[a] ?? 9) - (STATUS_RANK[b] ?? 9))
      .map(([key, items]) => ({ key, title: statusLabel(key), items }));
  }, [ranked, smart, sorted, stageOf]);
  const shownGroups = groups.filter((g) => !hidden.has(g.key));
  const hiddenGroups = groups
    .filter((g) => hidden.has(g.key))
    .map((g) => ({ key: g.key, title: g.title, count: g.items.length }));
  const activeModifiers = [Boolean(smart), fitActive, sortId !== sortOptions[0].id].filter(Boolean).length;

  const filteredIds = filtered.map((i) => i.id);
  const allSelected = filteredIds.length > 0 && filteredIds.every((id) => selected.has(id));

  const toggle = (id: string) =>
    setSelected((p) => {
      const n = new Set(p);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(filteredIds));
  const exitSelect = () => { setSelectMode(false); setSelected(new Set()); };

  async function runSmart() {
    const q = query.trim();
    if (!q) { setSmartErr("Type what you're looking for, then Smart sort."); return; }
    setSmartLoading(true); setSmartErr(null);
    try {
      const res = await workspaceFetch("/api/crm/semantic-sort", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind, query: q,
          items: filtered.slice(0, 120).map((i) => ({ id: i.id, text: searchText(i).slice(0, 280) })),
        }),
      });
      const d = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(d.orderedIds)) { setSmart(d.orderedIds); setFilterOpen(false); }
      else setSmartErr(d.error ?? "Smart sort failed.");
    } catch { setSmartErr("Network error."); }
    finally { setSmartLoading(false); }
  }

  async function runFit() {
    setFitLoading(true); setSmartErr(null);
    try {
      const res = await workspaceFetch("/api/crm/fit-score", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind,
          items: filtered.slice(0, 120).map((i) => ({ id: i.id, text: searchText(i).slice(0, 280) })),
        }),
      });
      const d = await res.json().catch(() => ({}));
      if (res.ok && d.scores) { setScores(d.scores); setFitActive(true); setSmart(null); setFilterOpen(false); }
      else setSmartErr(d.error ?? "Fit scoring failed.");
    } catch { setSmartErr("Network error."); }
    finally { setFitLoading(false); }
  }

  async function remove() {
    if (selected.size === 0) return;
    setDeleting(true);
    try {
      const res = await workspaceFetch(deleteEndpoint, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [...selected] }),
      });
      if (res.ok) { exitSelect(); startTransition(() => router.refresh()); }
    } finally { setDeleting(false); }
  }

  async function confirmEnrich() {
    const count = selected.size;
    setModalState("running");
    try {
      const res = await workspaceFetch(enrichEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [...selected] }),
      });
      const d = (await res.json().catch(() => ({}))) as { enriched?: number; skipped?: number; fieldsFilled?: number; error?: string };
      if (res.ok) {
        const parts = [`Enriched ${d.enriched ?? 0} of ${count} ${noun}${count === 1 ? "" : "s"}.`];
        if (d.fieldsFilled) parts.push(`${d.fieldsFilled} fields filled.`);
        if (d.skipped) parts.push(`${d.skipped} skipped.`);
        setResultText(parts.join(" "));
        exitSelect();
        startTransition(() => router.refresh());
      } else setResultText(d.error ?? "Enrichment failed.");
    } catch { setResultText("Network error."); }
    finally { setModalState("done"); }
  }

  return (
    <div className="space-y-2">
      {/* Toolbar */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div ref={searchRef} className="t-clear relative flex-1 text-foreground sm:max-w-md">
          <Search animate="none" className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => { setQuery(e.target.value); if (smart) setSmart(null); }}
            onKeyDown={(e) => { if (e.key === "Enter") runSmart(); }}
            placeholder={searchPlaceholder}
            className="pl-8 pr-8"
          />
          {smartLoading ? (
            <SpinnerArc animate="none" className="absolute right-2.5 top-1/2 size-4 -translate-y-1/2 animate-spin text-muted-foreground" />
          ) : query ? (
            <button
              type="button"
              aria-label="Clear search"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => searchClear.current?.clear()}
              className="absolute right-1.5 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded-[4px] text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <Dismiss className="size-3.5" />
            </button>
          ) : null}
          <div className="t-clear-mirror" aria-hidden="true" />
          <div className="t-clear-placeholder" aria-hidden="true">{searchPlaceholder}</div>
          <div className="t-clear-glow" aria-hidden="true" />
        </div>
        <div className="flex items-center gap-1 sm:ml-auto">
          <div className="relative">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setFilterOpen((o) => !o)}
              className={cn(filterOpen && "bg-muted text-foreground")}
            >
              Filter
              {activeModifiers > 0 && (
                <span className="tabular-nums text-primary">{activeModifiers}</span>
              )}
              <ChevronDown className={cn("size-3.5 transition-transform", filterOpen && "rotate-180")} />
            </Button>
            <AnimatePresence>
              {filterOpen && (
                <>
                  <button
                    type="button"
                    aria-hidden
                    onClick={() => setFilterOpen(false)}
                    className="fixed inset-0 z-40 cursor-default bg-transparent"
                  />
                  <motion.div
                    initial={{ opacity: 0, y: -4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={{ duration: 0.15 }}
                    className="absolute right-0 z-50 mt-1 w-60 overflow-hidden rounded-[8px] border border-border bg-background p-1 shadow-lg"
                  >
                    <p className="text-xs font-medium text-muted-foreground px-2 pb-1 pt-1.5">Sort by</p>
                    {sortOptions.map((o) => {
                      const active = !smart && !fitActive && sortId === o.id;
                      return (
                        <button
                          key={o.id}
                          type="button"
                          onClick={() => { setSmart(null); setFitActive(false); setSortId(o.id); setFilterOpen(false); }}
                          className={cn(
                            "flex h-8 w-full items-center justify-between rounded-[4px] px-2 text-left text-sm transition-colors hover:bg-muted",
                            active ? "text-foreground" : "text-muted-foreground"
                          )}
                        >
                          {o.label}
                          {active && <Checkmark animate="none" className="size-3.5 text-primary" />}
                        </button>
                      );
                    })}

                    <div className="-mx-1 my-1 h-px bg-border" />
                    <button
                      type="button"
                      onClick={runFit}
                      disabled={fitLoading}
                      className="flex h-8 w-full items-center justify-between rounded-[4px] px-2 text-left text-sm text-muted-foreground transition-colors hover:bg-muted disabled:opacity-60"
                    >
                      <span>Score fit vs product</span>
                      {fitLoading ? <SpinnerArc animate="none" className="size-3.5 animate-spin" /> : fitActive ? <span className="text-xs font-medium text-primary">On</span> : null}
                    </button>
                  </motion.div>
                </>
              )}
            </AnimatePresence>
          </div>
          {!selectMode ? (
            <Button variant="ghost" size="sm" onClick={() => setSelectMode(true)}>
              Select
            </Button>
          ) : (
            <Button variant="ghost" size="sm" onClick={exitSelect} className="bg-muted text-foreground">Cancel</Button>
          )}
        </div>
      </div>
      {smartErr && <p className="text-xs text-destructive">{smartErr}</p>}

      {/* Select-mode action bar */}
      <AnimatePresence>
        {selectMode && (
          <motion.div
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.15 }}
            className="flex h-10 items-center justify-between gap-3 rounded-[8px] border border-border bg-muted/30 px-3"
          >
            <button type="button" onClick={toggleAll} className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
              <RowCheckbox checked={allSelected} onToggle={toggleAll} label="Select all" />
              {selected.size > 0 ? `${selected.size} selected` : "Select all"}
            </button>
            {selected.size > 0 && (
              <div className="flex items-center gap-1.5">
                <Button size="sm" onClick={() => { setResultText(null); setModalState("confirm"); setModalOpen(true); }}>
                  Enrich {selected.size}
                </Button>
                <Button variant="destructive" size="sm" onClick={remove} disabled={deleting}>
                  {deleting ? <SpinnerArc animate="none" className="size-4 animate-spin" /> : null}
                  Delete {selected.size}
                </Button>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* One grouped list, edge to edge in the card */}
      <div className="-mx-3 sm:-mx-6 lg:-mx-8">
        {sorted.length === 0 ? (
          <p className="glist-empty">
            {query ? `Nothing matches "${query}".` : "Nothing here yet."}
          </p>
        ) : (
          <GroupList label={`${noun[0].toUpperCase()}${noun.slice(1)}s by stage`}>
            {shownGroups.map((g) => {
              const all = expanded.has(g.key);
              const visible = all ? g.items : g.items.slice(0, GROUP_LIMIT);
              return (
                <Group
                  key={g.key}
                  title={g.title}
                  count={g.items.length}
                  addHref={ranked ? undefined : addHref}
                  addLabel={`Add a ${noun}`}
                  onHide={ranked ? undefined : () => setHidden((h) => new Set(h).add(g.key))}
                >
                  {visible.map((item) => (
                    <GroupRow
                      key={item.id}
                      href={hrefFor(item)}
                      selectMode={selectMode}
                      selected={selected.has(item.id)}
                      onToggle={() => toggle(item.id)}
                    >
                      {renderRow(item, scores?.[item.id], ranked)}
                    </GroupRow>
                  ))}
                  {g.items.length > visible.length && (
                    <Button
                      type="button"
                      variant="group-more"
                      size="bare"
                      onClick={() => setExpanded((e) => new Set(e).add(g.key))}
                    >
                      Show {(g.items.length - visible.length).toLocaleString("en-US")} more
                    </Button>
                  )}
                </Group>
              );
            })}
            <HiddenGroups
              groups={hiddenGroups}
              onShow={(key) =>
                setHidden((h) => {
                  const n = new Set(h);
                  n.delete(key);
                  return n;
                })
              }
            />
          </GroupList>
        )}
      </div>

      <BulkEnrichModal
        open={modalOpen}
        count={selected.size}
        noun={noun}
        state={modalState}
        resultText={resultText}
        onConfirm={confirmEnrich}
        onClose={() => { if (modalState !== "running") setModalOpen(false); }}
      />
    </div>
  );
}

function GroupRow({
  href, selectMode, selected, onToggle, children,
}: {
  href: string; selectMode: boolean; selected: boolean; onToggle: () => void; children: React.ReactNode;
}) {
  return (
    <div className="glist-item" data-picked={selected}>
      {selectMode && (
        <span className="glist-pickbox">
          <RowCheckbox checked={selected} onToggle={onToggle} label="Select row" />
        </span>
      )}
      <Link href={href} className="glist-row">
        {children}
      </Link>
    </div>
  );
}

/* ================= Contacts ================= */

export function ContactRows({ contacts }: { contacts: CrmContact[] }) {
  const sortOptions: SortOption<CrmContact>[] = [
    { id: "recent", label: "Recently updated", cmp: (a, b) => b.updatedAt.localeCompare(a.updatedAt) },
    { id: "name", label: "Name A-Z", cmp: (a, b) => (a.name ?? a.email ?? "").localeCompare(b.name ?? b.email ?? "") },
    { id: "company", label: "Company A-Z", cmp: (a, b) => (a.entity?.name ?? "~").localeCompare(b.entity?.name ?? "~") },
    { id: "status", label: "Pipeline stage", cmp: (a, b) => (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9) },
  ];

  return (
    <CrmBrowser
      items={contacts}
      kind="contact"
      noun="contact"
      deleteEndpoint="/api/contacts"
      enrichEndpoint="/api/contacts/bulk-enrich"
      searchPlaceholder="Smart search, describe who you want, then Enter…"
      searchText={(c) => [c.name, c.email, c.title, c.entity?.name, statusLabel(c.status)].filter(Boolean).join(" ")}
      sortOptions={sortOptions}
      hrefFor={(c) => `/crm/${c.id}`}
      stageOf={(c) => c.status}
      addHref="/crm/new"
      renderRow={(c, score, ranked) => (
        <>
          <CrmAvatar src={c.imageUrl} label={c.name || c.email} shape="circle" size={20} />
          <span className="glist-main">
            <span className="glist-line">
              <span className="glist-name">{c.name || c.email || "Unnamed contact"}</span>
              <FitChip score={score} />
            </span>
            <span className="glist-meta">
              {ranked && (
                <Badge variant={statusColor(c.status) as Parameters<typeof Badge>[0]["variant"]}>{statusLabel(c.status)}</Badge>
              )}
              {c.entity?.name && <RecordChip label={c.entity.name} />}
              {c.title && <Pill><span>{c.title}</span></Pill>}
              {c.email && c.name && <Pill wide><span>{c.email}</span></Pill>}
            </span>
          </span>
          <span className="glist-value">{updatedLabel(c.updatedAt)}</span>
        </>
      )}
    />
  );
}

/* ================= Entities ================= */

export function EntityRows({ entities }: { entities: CrmEntity[] }) {
  const sortOptions: SortOption<CrmEntity>[] = [
    { id: "recent", label: "Recently updated", cmp: (a, b) => b.updatedAt.localeCompare(a.updatedAt) },
    { id: "name", label: "Name A-Z", cmp: (a, b) => a.name.localeCompare(b.name) },
    { id: "industry", label: "Industry A-Z", cmp: (a, b) => (a.industry ?? "~").localeCompare(b.industry ?? "~") },
    { id: "location", label: "Location A-Z", cmp: (a, b) => (a.location ?? "~").localeCompare(b.location ?? "~") },
    { id: "contacts", label: "Most contacts", cmp: (a, b) => b._count.contacts - a._count.contacts },
    { id: "status", label: "Stage", cmp: (a, b) => (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9) },
  ];

  return (
    <CrmBrowser
      items={entities}
      kind="entity"
      noun="company"
      deleteEndpoint="/api/entities"
      enrichEndpoint="/api/entities/bulk-enrich"
      searchPlaceholder="Smart search, describe the companies you want, then Enter…"
      searchText={(e) => [e.name, e.industry, e.domain, statusLabel(e.status)].filter(Boolean).join(" ")}
      sortOptions={sortOptions}
      hrefFor={(e) => `/crm/entity/${e.id}`}
      stageOf={(e) => e.status}
      addHref="/crm/entity/new"
      renderRow={(e, score, ranked) => (
        <>
          <CrmAvatar src={e.logoUrl} label={e.name} shape="square" size={20} />
          <span className="glist-main">
            <span className="glist-line">
              <span className="glist-name">{e.name}</span>
              <FitChip score={score} />
            </span>
            <span className="glist-meta">
              {ranked && (
                <Badge variant={statusColor(e.status) as Parameters<typeof Badge>[0]["variant"]}>{statusLabel(e.status)}</Badge>
              )}
              {e.industry && <Pill><span>{e.industry}</span></Pill>}
              {e.domain && <Pill wide><span>{e.domain}</span></Pill>}
              <Pill>
                <span>
                  {e._count.contacts} contact{e._count.contacts === 1 ? "" : "s"}
                </span>
              </Pill>
            </span>
          </span>
          <span className="glist-value">{updatedLabel(e.updatedAt)}</span>
        </>
      )}
    />
  );
}
