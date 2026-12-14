"use client";

/**
 * GroupList and Group: one list in named groups. Adapted from yoji
 * (Apache-2.0). Each group has a sticky 36px header that is a real
 * `<button aria-expanded>` (chevron, title, count), plus add and hide
 * controls that appear on hover or focus. Folding animates the rows' grid
 * track from 1fr to 0fr on Scalar's ease; reduced motion turns it off.
 * Geometry lives in globals.css (`.glist-*`).
 */

import { useId, useState, type ReactNode } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Add, ChevronDown, EyeOff } from "@/components/jiggicons";

export function GroupList({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section aria-label={label} className="glist">
      {children}
    </section>
  );
}

export function Group({
  title,
  count,
  addHref,
  addLabel,
  onHide,
  defaultOpen = true,
  children,
}: {
  title: string;
  count: number;
  /** Where the hover-only add control goes, when the group takes new items. */
  addHref?: string;
  addLabel?: string;
  /** Moves the group to the hidden tray under the list. */
  onHide?: () => void;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const rowsId = useId();

  return (
    <div className="glist-group" data-open={open}>
      <h2 className="glist-head">
        <Button
          type="button"
          variant="group"
          size="bare"
          aria-expanded={open}
          aria-controls={rowsId}
          onClick={() => setOpen((o) => !o)}
        >
          <ChevronDown className="glist-chev" />
          <span className="glist-title">{title}</span>
          <span className="glist-count">{count.toLocaleString("en-US")}</span>
        </Button>
        {addHref && (
          <Link href={addHref} className="glist-act" aria-label={addLabel ?? `Add to ${title}`} title={addLabel}>
            <Add />
          </Link>
        )}
        {onHide && (
          <Button type="button" variant="group-action" size="bare" onClick={onHide} aria-label={`Hide ${title}`} title="Hide group">
            <EyeOff />
          </Button>
        )}
      </h2>
      <div className="glist-rows" id={rowsId}>
        <div inert={!open}>{children}</div>
      </div>
    </div>
  );
}

/** Groups someone hid, as chips under the list that bring them back. */
export function HiddenGroups({
  groups,
  onShow,
}: {
  groups: { key: string; title: string; count: number }[];
  onShow: (key: string) => void;
}) {
  if (groups.length === 0) return null;
  return (
    <div className="glist-tray">
      <span>Hidden</span>
      {groups.map((g) => (
        <Button key={g.key} type="button" variant="group-chip" size="bare" onClick={() => onShow(g.key)}>
          {g.title}
          <span className="tabular-nums text-fg-tertiary">{g.count.toLocaleString("en-US")}</span>
        </Button>
      ))}
    </div>
  );
}

/** Skeleton in the list's own geometry: two groups of row-height bars. */
export function GroupListSkeleton({ groups = 2, rows = 5 }: { groups?: number; rows?: number }) {
  return (
    <div className="glist glist-skel" aria-busy="true" aria-label="Loading">
      {Array.from({ length: groups }, (_, g) => (
        <div key={g} className="glist-group">
          <div className="glist-head">
            <i className="sk-head" />
          </div>
          {Array.from({ length: rows }, (_, r) => (
            <div key={r} className="glist-row">
              <i className="sk-avatar" />
              <i className="sk-line" />
              <i className="sk-value" />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
