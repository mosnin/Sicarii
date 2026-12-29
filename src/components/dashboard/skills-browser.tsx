"use client";

import { useRef, useState } from "react";
import { GuideReader } from "@/components/skills/guide-reader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Resizable, ResizablePanel, ResizableResizeTrigger } from "@/components/ui/resizable";
import { useMediaQuery } from "@/hooks/use-media-query";
import { findSkills, SKILLS } from "@/lib/skills";

const groups = [...new Set(SKILLS.map((s) => s.group))];
const panels = [
  { id: "skills", minSize: 29, maxSize: 50 },
  { id: "reader", minSize: 50 },
];

export function SkillsBrowser() {
  const split = useMediaQuery("(min-width: 1080px)", { initializeWithValue: false });
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("");
  const [slug, setSlug] = useState("");
  const [open, setOpen] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const results = findSkills(query, group);
  const selected = results.find((s) => s.slug === slug) ?? results[0];

  function back() {
    setOpen(false);
    requestAnimationFrame(() => {
      const row = list.current?.querySelector<HTMLButtonElement>("[data-id='" + selected?.slug + "']");
      (row ?? search.current)?.focus();
    });
  }
  function reset() {
    setSlug("");
    setQuery("");
    setGroup("");
    search.current?.focus();
  }

  const catalog = (
    <div className="flex h-full flex-col">
      <div className="space-y-2 border-b border-border p-3">
        <Input
          ref={search}
          type="search"
          value={query}
          maxLength={120}
          placeholder="Search skills or tool names"
          aria-label="Search skills"
          onChange={(e) => {
            setQuery(e.target.value);
            setSlug("");
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") reset();
            if (e.key === "ArrowDown" || e.key === "Enter") {
              e.preventDefault();
              const first = list.current?.querySelector("button");
              first?.focus();
              if (e.key === "Enter" && selected && results.length) first?.click();
            }
          }}
        />
        <div className="flex items-center gap-3">
          <select
            aria-label="Filter skills"
            value={group}
            className="h-8 min-w-0 flex-1 rounded-lg border border-input bg-background px-2 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-primary"
            onChange={(e) => {
              setGroup(e.target.value);
              setSlug("");
            }}
          >
            <option value="">All workflows</option>
            {groups.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          <span role="status" className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {results.length} of {SKILLS.length}
          </span>
        </div>
      </div>
      <div
        key={JSON.stringify([query, group])}
        ref={list}
        role="group"
        aria-label="Agent skill library"
        className="min-h-0 overflow-y-auto"
        onKeyDown={(e) => {
          const keys = ["ArrowUp", "ArrowDown", "Home", "End", "Escape"];
          if (!keys.includes(e.key)) return;
          e.preventDefault();
          if (e.key === "Escape") {
            search.current?.focus();
            return;
          }
          const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-id]")];
          const i = buttons.indexOf(e.target as HTMLButtonElement);
          const next =
            e.key === "Home"
              ? 0
              : e.key === "End"
                ? buttons.length - 1
                : i + (e.key === "ArrowDown" ? 1 : -1);
          if (next < 0) search.current?.focus();
          else buttons[next]?.focus();
        }}
      >
        {results.map((item) => (
          <Button
            key={item.slug}
            variant="list-row"
            size="bare"
            data-id={item.slug}
            aria-current={split && selected === item ? "true" : undefined}
            aria-label={item.name}
            onClick={() => {
              setSlug(item.slug);
              setOpen(!split);
            }}
          >
            <span className="block font-medium leading-5 text-foreground">{item.name}</span>
            <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
              {item.description}
            </span>
          </Button>
        ))}
        {results.length === 0 && (
          <div className="space-y-2 p-4 text-sm">
            <p>No skills match these filters.</p>
            <Button size="sm" variant="outline" onClick={reset}>
              Clear filters
            </Button>
          </div>
        )}
      </div>
    </div>
  );

  const reader = selected ? (
    <GuideReader key={selected.slug} skill={selected} back={split ? undefined : back} />
  ) : (
    <p className="p-5 text-sm text-muted-foreground">
      Search by task or tool name, or choose another workflow.
    </p>
  );

  return (
    <section aria-label="Skills" className="min-w-0 overflow-hidden rounded-2xl border border-border bg-card">
      {split ? (
        <div className="h-[max(28rem,calc(100dvh-202px))] min-w-0">
          <Resizable panels={panels} defaultSize={[35, 65]}>
            <ResizablePanel id="skills" className="min-w-0">
              {catalog}
            </ResizablePanel>
            <ResizableResizeTrigger id="skills:reader" aria-label="Resize skills list" />
            <ResizablePanel id="reader" className="min-w-0">
              <div className="h-full min-w-0 overflow-y-auto" key={selected?.slug}>
                {reader}
              </div>
            </ResizablePanel>
          </Resizable>
        </div>
      ) : open && selected ? (
        reader
      ) : (
        catalog
      )}
    </section>
  );
}
