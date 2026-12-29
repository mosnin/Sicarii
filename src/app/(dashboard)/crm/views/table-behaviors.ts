"use client";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { local } from "./client";

// The Product Pro table-behaviors runtime, adapted to React-owned rows and
// widths. Source revision and the interaction contract are in the blueprint.
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const scale = (el: HTMLElement) => (el.offsetWidth ? el.getBoundingClientRect().width / el.offsetWidth : 1);
function stuck(scroller: HTMLElement) {
  const set = () => {
    scroller.style.setProperty("--tb-top", clamp(scroller.scrollTop / 12, 0, 1).toFixed(3));
    scroller.style.setProperty("--tb-left", clamp(scroller.scrollLeft / 12, 0, 1).toFixed(3));
  };
  scroller.addEventListener("scroll", set, { passive: true });
  let narrow = scroller.clientWidth <= 640;
  const layout = new ResizeObserver(() => {
    const next = scroller.clientWidth <= 640;
    if (next !== narrow) {
      const focused = document.activeElement;
      scroller.scrollLeft = 0;
      if (focused instanceof HTMLElement && scroller.contains(focused)) {
        focused.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    }
    narrow = next;
    set();
  });
  layout.observe(scroller);
  set();
  return () => {
    layout.disconnect();
    scroller.removeEventListener("scroll", set);
  };
}

export const min = 96,
  max = 480;
export type Widths = Record<string, number>;
export function useColumnWidths(key: string) {
  // The parent mounts after the catalog loads and is keyed by workspace, actor and kind.
  const [widths, set] = useState<Widths>(() => {
    try {
      const values = JSON.parse(local(key) ?? "{}");
      const stored: Widths = {};
      for (const [k, n] of Object.entries(values)) {
        if (
          /^[a-zA-Z0-9_-]{1,48}$/.test(k) &&
          !Object.hasOwn(Object.prototype, k) &&
          k !== "prototype" &&
          typeof n === "number" &&
          Number.isFinite(n)
        )
          stored[k] = clamp(n, min, max);
      }
      return stored;
    } catch {
      return {};
    }
  });
  function update(name: string, w: number, save: boolean) {
    const next = { ...widths, [name]: clamp(Math.round(w), min, max) };
    set(next);
    if (save) local(key, JSON.stringify(next));
  }
  return { widths, update };
}
export function fit(head: HTMLElement) {
  const th = head.closest("th"),
    table = head.closest("table");
  if (!th || !table) return min;
  let w = min;
  for (const r of table.rows) {
    const label = r.cells[th.cellIndex]?.querySelector<HTMLElement>("[data-value]");
    if (!label) continue;
    const range = document.createRange();
    range.selectNodeContents(label);
    w = Math.max(w, range.getBoundingClientRect().width / scale(table) + (r.rowIndex ? 24 : 44));
  }
  return Math.ceil(w);
}
export function useTableMotion(ref: RefObject<HTMLTableElement | null>, order: string, offset: number) {
  const before = useRef(new Map<string, number>());
  useEffect(() => {
    const sc = ref.current?.parentElement;
    if (sc) return stuck(sc);
  }, [ref]);
  useLayoutEffect(() => {
    const sc = ref.current?.parentElement;
    sc?.scrollTo({ top: 0, behavior: "instant" });
    before.current.clear();
  }, [ref, offset]);
  useLayoutEffect(() => {
    const t = ref.current;
    if (!t || !t.parentElement) return;
    const sc = t.parentElement;
    const rows = Array.from(t.tBodies[0]?.rows ?? []).filter((r) => r.dataset.key);
    const next = new Map(rows.map((r) => [r.dataset.key!, r.offsetTop]));
    const animations: Animation[] = [];
    if (!reduced() && before.current.size) {
      const box = sc.getBoundingClientRect();
      for (const row of rows) {
        const y = before.current.get(row.dataset.key!);
        if (y === undefined || y === row.offsetTop) continue;
        const rect = row.getBoundingClientRect();
        if (rect.bottom < box.top || rect.top > box.bottom) continue;
        const dy = y - row.offsetTop;
        animations.push(
          row.animate(
            Math.abs(dy) < sc.clientHeight
              ? [{ transform: "translateY(" + dy + "px)" }, { transform: "none" }]
              : [{ opacity: 0 }, { opacity: 1 }],
            { duration: 280, easing: "cubic-bezier(.65,0,.25,1)" },
          ),
        );
      }
    }
    before.current = next;
    return () => animations.forEach((a) => a.cancel());
  }, [ref, order]);
}

export function move(e: KeyboardEvent<HTMLTableElement>, announce: (s: string) => void, first = 1) {
  const target = e.target as HTMLElement;
  const cell = target.closest<HTMLTableCellElement>("td");
  if (!cell || !cell.hasAttribute("data-grid") || target.closest("input,select,textarea,[role=combobox]"))
    return;
  const row = cell.parentElement as HTMLTableRowElement;
  const body = e.currentTarget.tBodies[0];
  if (!body?.rows.length) return;
  const page = Math.max(
    1,
    Math.floor((e.currentTarget.parentElement?.clientHeight ?? 0) / row.offsetHeight) - 1,
  );
  const meta = e.ctrlKey || e.metaKey;
  let x = cell.cellIndex,
    y = row.sectionRowIndex;
  switch (e.key) {
    case "ArrowLeft":
      x--;
      break;
    case "ArrowRight":
      x++;
      break;
    case "ArrowUp":
      y--;
      break;
    case "ArrowDown":
      y++;
      break;
    case "Home":
      x = first;
      if (meta) y = 0;
      break;
    case "End":
      x = Infinity;
      if (meta) y = Infinity;
      break;
    case "PageUp":
      y -= page;
      break;
    case "PageDown":
      y += page;
      break;
    case "Enter":
      if (target === cell) {
        e.preventDefault();
        const field = cell.querySelector<HTMLElement>("input:not([type=hidden]),textarea");
        if (field) field.focus();
        else cell.querySelector<HTMLElement>("a,button")?.click();
      }
      return;
    case "c":
    case "C":
      if (meta && !window.getSelection()?.toString()) {
        e.preventDefault();
        const text = cell.dataset.copy;
        if (text !== undefined)
          if (!navigator.clipboard) announce("Clipboard unavailable.");
          else
            void navigator.clipboard.writeText(text).then(
              () => announce("Cell copied."),
              () => announce("Clipboard unavailable."),
            );
      }
      return;
    default:
      return;
  }
  e.preventDefault();
  const next = body.rows[clamp(y, 0, body.rows.length - 1)];
  const el = next.cells[clamp(x, first, next.cells.length - 1)];
  el?.focus({ preventScroll: true });
  el?.scrollIntoView({ block: "nearest", inline: "nearest" });
}
