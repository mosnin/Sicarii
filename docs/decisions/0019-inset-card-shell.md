# 0019 - The inset card shell and grouped lists (supersedes 0016's shell)

**Date:** 2026-12-08 · **Status:** SHIPPED in code (full typecheck green; vitest 53 files, 692 passed, 1 skipped; eslint on changed files, `lint:arch` and `lint:ds` green; before and after screens at 390 and 1440px, light and dark, observed on a local webpack dev server, plus worst-case CRM data; no production build in the sandbox) · **Owner:** vision + the human (founder call on structure)

## The decision

Owner call, 2026-12-08: take the *structure* of the yoji dashboard
(github.com/firecrawl/yoji, Apache-2.0) into Scalar's signed-in app, while
Scalar keeps its own brand. A colour or icon pass does not count; the window,
sidebar, card, view header and lists change shape.

This supersedes the **shell** half of Card 0016 (Twenty's drawer plus a
bordered page panel with a 40px breadcrumb bar). 0016's tokens, primitives,
palette, type and the Home bento stay.

Built:

- **Window, sidebar, one inset card** (`dashboard-shell.tsx`, `.shell-*` in
  `globals.css`). The sidebar sits on the window colour with nothing behind
  it, at 236px, 200px under 1240px, and an 84px icon rail from 768 to 980px.
  Nav rows are 30px, section labels 12px/500 in tertiary gray, and the account
  row 44px. The page is one inset card, 8px from the window, 8px corners, a
  hairline and a lit top edge; nothing crosses it.
- **52px view header** inside the card: the view's title, then one line in
  tertiary gray (`VIEW_SUBTITLES`). Sub-routes read `CRM / Record`. Where a page
  had a plain h1 and description (CRM, Discover, Settings) the h1 stays for
  assistive tech only.
- **Grouped lists** (`group-list.tsx`, `.glist-*`): the CRM's Contacts and
  Entities tables become one list grouped by pipeline stage, in pipeline order.
  Sticky 36px group headers fold with a chevron, show the count, and reveal add
  and hide controls on hover or focus; hidden groups wait as chips under the
  list. Rows are 32px (44px on a phone): avatar, title, one meta line of
  outlined pills, the updated date on the right. Smart sort and fit scoring
  show one ranked group instead.
- **States**: a skeleton in row geometry (`crm/loading.tsx`), a one-line
  inline empty state, and the full empty state without a card around it.
- **Motion**: the sidebar slides out over 0.25s and the card takes its width;
  groups fold over 0.2s. Both on Scalar's curve; reduced motion turns them off.

## Where the owner's structure call overrode product law

| Written rule | What changed | Why |
|---|---|---|
| DESIGN.md 8: 220px drawer from `lg`, bordered panel, 40px breadcrumb bar | 236/200/84px sidebar from 768px, inset card, 52px view header | The owner's structure instruction is newer; DESIGN.md is updated |
| DESIGN.md 4: record tables for CRM lists | grouped list for Contacts and Entities | Same; `.twenty-table` stays for other tables |
| DESIGN.md 8: phone shell below `lg` | phone shell below 768px | The rail covers 768 to 980px |

## Where product law held

- Baby blue `#5AB0E8` stays the only accent; no pink.
- Radii stay 4px (rows, controls, pills) and 8px (card); yoji's 7px and 11px
  do not come in. Type stays Inter at 13px with 400/500/600 weights.
- Motion stays on `[0.16, 1, 0.3, 1]` at 0.25s or less.
- Icons stay Jiggicons; the empty-state icon is the existing bare one, never a
  tinted tile. No status dots: the Filter dot became a count, and the pulsing
  dots on the credits island are gone.
- The ASCII whisper stays behind the sidebar; the Home bento stays.
- The phone keeps Scalar's own shell (full-bleed card, bottom tab bar).

## Gates

| Gate | Verdict | Rung |
|---|---|---|
| Desirable | PASS - owner asked for the structure explicitly | asserted by owner; **observation owed** |
| Feasible | PASS - typecheck, eslint, arch lint and tests green | tested |
| Deliverable | PASS - geometry in one CSS block; GroupList is a primitive other lists reuse | reasoned |
| Viable | n/a (no cost change) | - |

**Tie-break (taste):** structure from yoji, everything a person recognises as
Scalar (colour, type, ASCII, bento) stays.

## Licence

Derived files carry one "Adapted from yoji (Apache-2.0)" comment and
`THIRD_PARTY_NOTICES.md` carries the NOTICE. The yoji name, marks and pink
accent are not used.

## Debts owed to reality

- Founder observes the new shell on the deployed app, light and dark, desktop
  and phone.
- Other long lists (Radar runs, Field segments) are candidates for GroupList.
- No production build was run in the sandbox (memory); CI builds it.
