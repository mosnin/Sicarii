"use client";

import { useEffect, useMemo, useState } from "react";
import { useSalesRead } from "@/components/dashboard/use-sales-read";
import { Button } from "@/components/ui/button";
import {
  Combobox,
  createListCollection,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox";
import { LoadError } from "./kit";

export type ProjectChoice = { id: string; name: string; paused: boolean };
type Results = { projects: ProjectChoice[]; next: string | null };

export function KeyProject({
  choice,
  pick,
  disabled,
}: {
  choice: ProjectChoice | null;
  pick: (value: ProjectChoice | null) => void;
  disabled: boolean;
}) {
  if (choice)
    return (
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-input px-3 py-2">
        <div className="min-w-0 text-sm">
          <p className="break-words font-medium [overflow-wrap:anywhere]">{choice.name}</p>
          <p className="text-xs text-fg-tertiary">
            <code>{choice.id.slice(0, 8)}</code>
            {choice.paused && " · Paused"}
          </p>
        </div>
        <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => pick(null)}>
          Change project
        </Button>
      </div>
    );
  return <ProjectSearch disabled={disabled} pick={pick} />;
}

function ProjectSearch({ pick, disabled }: { pick: (choice: ProjectChoice) => void; disabled: boolean }) {
  const [input, setInput] = useState("");
  const [q, setQuery] = useState("");
  const [cursor, setCursor] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQuery(input.trim()), 220);
    return () => clearTimeout(timer);
  }, [input]);
  const params = new URLSearchParams({ ...(q ? { q } : {}), ...(cursor ? { cursor } : {}) });
  const { row, problem, refresh } = useSalesRead<Results>(params.toString(), "keys");
  const pending = input.trim() !== q || !row;
  const collection = useMemo(
    () =>
      createListCollection({
        items: pending ? [] : row.projects,
        itemToValue: (item) => item.id,
        itemToString: (item) => item.name,
      }),
    [row, pending],
  );

  return (
    <div className="min-w-0 space-y-1">
      <Combobox
        disabled={disabled}
        collection={collection}
        inputValue={input}
        allowCustomValue={false}
        positioning={{ sameWidth: true, placement: "bottom-start", gutter: 4 }}
        onInputValueChange={({ inputValue, reason }) => {
          if (reason === "input-change" || reason === "clear-trigger") {
            setInput(inputValue);
            setCursor("");
          }
        }}
        onValueChange={({ items }) => {
          const chosen = !pending && row.projects.find((p) => p.id === items[0]?.id);
          if (chosen) pick(chosen);
        }}
      >
        <ComboboxInput aria-label="Project" placeholder="Find a project" maxLength={80} autoComplete="off" />
        <ComboboxContent className="max-h-60 min-w-0">
          <ComboboxList>
            {collection.items.map((project) => (
              <ComboboxItem key={project.id} item={project}>
                <div className="min-w-0">
                  <p className="truncate">{project.name}</p>
                  <p className="text-xs text-fg-tertiary">
                    <code>{project.id.slice(0, 8)}</code>
                    {project.paused && " · Paused"}
                  </p>
                </div>
              </ComboboxItem>
            ))}
          </ComboboxList>
          {!collection.items.length && (
            <p className="px-2 py-1.5 text-xs text-fg-secondary" role="status">
              {problem
                ? "Could not load projects."
                : pending
                  ? "Finding projects…"
                  : q
                    ? "No projects found."
                    : "Create a project in Sales desk first."}
            </p>
          )}
        </ComboboxContent>
      </Combobox>
      {problem && <LoadError message={problem} onRetry={refresh} />}
      {!pending && (cursor || row.next) && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-fg-tertiary">
          <span>Refine your search or change page.</span>
          {cursor && (
            <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => setCursor("")}>
              First page
            </Button>
          )}
          {row.next && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled}
              onClick={() => setCursor(row.next!)}
            >
              Next page
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
