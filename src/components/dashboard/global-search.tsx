"use client";

import { workspaceFetch } from "@/lib/workspace-fetch";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { motion, AnimatePresence, useReducedMotion } from "motion/react";

type EntityHit = { id: string; name: string; domain: string | null; industry: string | null };
type ContactHit = { id: string; name: string | null; email: string | null; company: string | null };

export function GlobalSearch() {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const reduceMotion = useReducedMotion();
  // The last answer and the term it answers. Loading is derived from it, so
  // the effect below only ever sets state from the fetch callback.
  const [result, setResult] = useState<{ term: string; entities: EntityHit[]; contacts: ContactHit[] } | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const term = q.trim();
  const entities = term.length >= 2 ? (result?.entities ?? []) : [];
  const contacts = term.length >= 2 ? (result?.contacts ?? []) : [];
  const loading = term.length >= 2 && result?.term !== term;

  // Debounced search.
  useEffect(() => {
    if (term.length < 2) return;
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const res = await workspaceFetch(`/api/search?q=${encodeURIComponent(term)}`, {
          signal: ctrl.signal,
        });
        const data = await res.json().catch(() => ({}));
        setResult({ term, entities: data.entities ?? [], contacts: data.contacts ?? [] });
      } catch {
        // Aborted by the next keystroke, or failed: settle on what is shown.
        if (!ctrl.signal.aborted) setResult((prev) => ({ term, entities: prev?.entities ?? [], contacts: prev?.contacts ?? [] }));
      }
    }, 220);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [term]);

  // Close on outside click / Escape.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  function go(href: string) {
    setOpen(false);
    setQ("");
    router.push(href);
  }

  const hasResults = entities.length > 0 || contacts.length > 0;
  const showPanel = open && term.length >= 2;

  const status = !showPanel
    ? ""
    : loading && !hasResults
      ? "Searching"
      : `${entities.length + contacts.length} ${entities.length + contacts.length === 1 ? "match" : "matches"}`;

  return (
    <div ref={boxRef} className="relative w-full">
      <p role="status" className="sr-only">
        {status}
      </p>
      <input
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        type="search"
        aria-label="Search contacts and companies"
        placeholder="Search contacts & companies…"
        className="h-8 w-full rounded-[4px] border border-input bg-background px-2.5 text-sm text-foreground placeholder:text-fg-light focus:border-primary focus:outline-none focus:ring-3 focus:ring-primary/15"
      />

      <AnimatePresence>
        {showPanel && (
          <motion.div
            initial={{ opacity: 0, y: reduceMotion ? 0 : 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: reduceMotion ? 0 : 2 }}
            transition={{ duration: 0.15, ease: "easeOut" }}
            className="absolute left-0 right-0 top-full z-50 mt-1 overflow-hidden rounded-[8px] border border-border bg-background shadow-lg"
          >
            {loading && !hasResults ? (
              <p className="px-3 py-2.5 text-sm text-fg-tertiary">Searching…</p>
            ) : !hasResults ? (
              <p className="px-3 py-2.5 text-sm text-fg-tertiary">
                No matches for &ldquo;{term}&rdquo;
              </p>
            ) : (
              <div className="max-h-80 overflow-y-auto py-1">
                {entities.length > 0 && (
                  <div className="px-1 py-1">
                    <p className="twenty-label px-2 pb-1 pt-1.5">
                      Companies
                    </p>
                    {entities.map((e) => (
                      <button
                        key={e.id}
                        type="button"
                        onClick={() => go(`/crm/entity/${e.id}`)}
                        className="flex w-full flex-col rounded-[4px] px-2 py-1.5 text-left transition-colors hover:bg-hover"
                      >
                        <span className="text-sm font-medium text-foreground">{e.name}</span>
                        <span className="text-xs text-fg-tertiary">
                          {[e.industry, e.domain].filter(Boolean).join(" · ") || "Company"}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
                {contacts.length > 0 && (
                  <div className="px-1 py-1">
                    <p className="twenty-label px-2 pb-1 pt-1.5">
                      Contacts
                    </p>
                    {contacts.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => go(`/crm/${c.id}`)}
                        className="flex w-full flex-col rounded-[4px] px-2 py-1.5 text-left transition-colors hover:bg-hover"
                      >
                        <span className="text-sm font-medium text-foreground">
                          {c.name || c.email || "Contact"}
                        </span>
                        <span className="text-xs text-fg-tertiary">
                          {[c.company, c.email].filter(Boolean).join(" · ") || "Contact"}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
