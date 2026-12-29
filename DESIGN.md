# Scalar - Design System

The durable spec for how Scalar looks and feels. Source of truth so the aesthetic
stays consistent across sessions and contributors. If you change a token or
pattern here, change it everywhere it's used, and update this file.

> Companion to `AGENTS.md`. The icon rule there is part of this system.
> **Aesthetic reference: Twenty** (github.com/twentyhq/twenty, `packages/twenty-ui/src/theme`)
> for finish, and **yoji** (github.com/firecrawl/yoji, Apache-2.0) for the
> signed-in app's structure (Card 0019: a sidebar on the window, one inset
> card, a 52px view header, grouped lists). Scalar takes that structure and
> Twenty's finish (hairline borders over shadows, 4/8px radii, 13px app body,
> tags) but keeps **its own colors (baby blue `#5AB0E8` + white /
> charcoal), Space Grotesk headings, and the ASCII signature** (founder call,
> 2026-10-09). The Home dashboard keeps its bento layout. Do not reintroduce
> orange/charcoal as the brand, and do not swap in Twenty's gray/blue palette.

---

## Workspace precedence

Use the [Admetos workspace guide](docs/design/design.md) for any page mounting
`.app-shell`, including dialogs rendered outside the shell. The neutral Admetos
action, local Inter headings, compact sizes, focus outline and input radius
take precedence there. The Scalar mark, blue accents for links and selection,
Jiggicons and the navigation hierarchy remain. Keep the public wordmark,
typography, page imagery, marketing effects and brand palette independent.

## 1. Voice & posture

**The CRM your agents run.** Calm, dense, tool-like. The UI should feel like a
serious CRM you live in all day: quiet gray chrome, white work surface, data in
tables, color only where it means something (status, the one primary action).
Never "vibe-coded": no glows, gradients, hover lifts, or decorative icons.

---

## 2. Color - baby blue is the only accent

The table below records the brand palette in `src/app/globals.css`. The signed
app maps the shared roles in `src/app/workspace-theme.css` to a checked subset
of `@admetos/tokens` in `vendor/admetos/tokens.css`. Check the
[workspace role table](docs/design/colors.md) before adding a surface.

| Token (Tailwind) | Light | Dark | Use |
| --- | --- | --- | --- |
| `bg-background` | `#ffffff` | `#0A0A0A` | Work surface (page panel) |
| `bg-card` / `bg-popover` | `#ffffff` | `#141414` | Panels, menus |
| `bg-surface` | `#FAFAFA` | `#111111` | App chrome: drawer, outer frame, row hover |
| `bg-surface-2` / `-3` | `#F5F5F5` / `#EBEBEB` | `#1C1C1C` / `#2A2A2A` | Gray fills, record chips |
| `bg-hover` / `bg-pressed` | 4% / 7% charcoal | 5% / 9% white | Hover / selected rows, tabs, nav |
| `text-foreground` | `#1C1C1C` | `#F5F5F5` | Primary text |
| `text-fg-secondary` / `-tertiary` / `-light` | `#525252` / `#737373` / `#A3A3A3` | `#D4D4D4` / `#A3A3A3` / `#737373` | Secondary text, labels, placeholders |
| `border-border` / `-strong` / `-light` | `#E5E5E5` / `#D4D4D4` / `#F0F0F0` | `#2A2A2A` / `#3A3A3A` / `#1C1C1C` | Hairlines |
| **`bg-primary`** (and `border-` / `ring-primary`) | **`#5AB0E8`** | **`#5AB0E8`** | The accent fill |
| `text-primary-foreground` | `#1C1C1C` | `#1C1C1C` | Text and icons on the fill (7.2:1) |
| `text-primary` (reads `--primary-ink`) | `#1F6FA6` | `#5AB0E8` | Blue words and links on surfaces (5.4:1 on white, 4.8:1 on `primary-soft`; 8.3:1 on dark) |
| `accent` / `bg-primary-soft` | `#E6F3FC` | `#1C1C1C` / `#0F2A3D` | Tints |
| `tag-{blue,green,red,orange,purple,gray}` (+ `-bg`) | | | Status tags (`Badge`) |
| `destructive` / `success` / `warning` | `#DC2626` / `#16A34A` / `#EAB308` | same | Status only |

Rules:
- **Baby blue is a fill, never a text colour on light.** White on `#5AB0E8`
  measures 2.4:1 and `#5AB0E8` on white measures the same, so both fail WCAG
  AA. Text and icons on a baby-blue fill are charcoal (`text-primary-foreground`,
  also Clerk's `colorPrimaryForeground`); blue text on a light surface is the
  ink (`text-primary`, `.prose a`, `accent-foreground`, `tag-blue`). The ink is
  wired in the tokens: `@theme` maps `--text-color-primary` to `--primary-ink`,
  so `text-primary` is the ink while `bg-primary` stays the fill. Never put
  `text-white` on `bg-primary`, and never restyle a call site to get around
  this: change the token.
- **Switches are `Switch` (`components/ui/switch.tsx`), never a hand-built
  `role="switch"`.** On keeps the baby-blue fill inside a `primary-ink` edge
  with a charcoal thumb; off is an empty track inside an `fg-tertiary` edge.
  Measured edges: on 5.4:1 on white and 7.7:1 on the dark card, off 4.7:1 and
  7.3:1; thumbs 7.2:1 on the fill. A baby-blue track alone is 2.4:1 on white
  and fails the 3:1 non-text minimum. Keep it focusable while it saves
  (`aria-busy`, not `disabled`), so a keyboard press never drops focus.
- **Baby blue is the only accent.** Everything else is neutral; status color comes
  from the tag palette via `Badge`. The sanctioned multi-hue is the ASCII gradient (section 5).
- **Hairlines over shadows** (Twenty). In-page surfaces get `border border-border`;
  shadows (`shadow-lg`, `shadow-2xl`) only on floating layers: menus, popovers,
  modals, toasts, the island. The brand CTA (`variant="glow"`) keeps a soft glow.
- Legacy aliases: `orange` / `brand` utilities = baby blue (`orange` `#8FCCF2`,
  `orange-dark` `#5AB0E8`); `charcoal*` = `#1C1C1C` / `#2A2A2A` / `#0A0A0A`.
- Both light AND dark must read. Default (unprefixed) = light.

---

## 3. Type

- Public pages use Space Grotesk for the wordmark and headings, Inter for body
  and DM Mono for code. The workspace uses local Inter Variable for both headings
  and body and the Admetos system monospace role for code.
- **Accent word:** `.text-gradient-orange` (baby-blue gradient, bg-clip-text).
- **App scale:** any page that mounts `.app-shell` (dashboard shell, auth, OAuth
  consent) uses a 13px body via `:root:has(.app-shell)`. The app scale is
  `text-xs` 12 · `text-sm` 13 · `text-base` 14 · `text-lg` 16 · `text-xl` 18 ·
  `text-2xl` 20 · `text-3xl` 24. `text-sm` is the default body size in the app.
  Marketing pages keep the stock ramp.
- Weights: 400 body, 500 labels/nav/buttons, 600 headings. No 700+ in the app.
- **Section label:** `.twenty-label` (11px, medium, tertiary gray). Replaces the
  old tracked-uppercase eyebrow inside the app.
- **Logo:** the `λ` mark via `LogoMark` (theme-swapped PNGs), shown in a 20px
  bordered tile in the drawer header.

---

## 4. Reusable patterns

**Radius.** Use `--scalar-control-radius` for shared controls. Legacy chips and rows use `rounded-[4px]`,
`rounded-[8px]` for panels, cards, popovers, modals. `rounded-full` only for
avatars (people), spinners, progress, switches. (The global radius scale is
also shrunk, so legacy `rounded-2xl` lands near 8px.)
Every rounded corner is a squircle (the Admetos product standard, section 6):
`lib/squircles.ts` sets each element's radius to the smaller of 22% of its
shorter side and its class's radius, up to 12px, and every browser draws the
Figma squircle at smoothing 0.6 (Chromium natively with `corner-shape`,
Safari and Firefox through the engine's `border-image` paint). `rounded-full`
stays a circle. The goo filter in `squircle.md` still runs where it is applied
(`Card` and opt-ins); on a corner the engine has already drawn it changes
little.

**Page header**
```tsx
<h1 className="text-2xl font-semibold text-foreground">CRM</h1>
<p className="mt-1 text-sm text-fg-tertiary">One-line description.</p>
```

**Panel (Twenty show-page card)**
```tsx
<section className="rounded-[8px] border border-border bg-background">
  <header className="flex h-10 items-center justify-between border-b border-border px-3">
    <h2 className="text-sm font-medium">Title</h2>
  </header>
  <div className="p-3">...</div>
</section>
```

**Grouped list (the CRM lists):** `GroupList` / `Group` / `HiddenGroups` /
`GroupListSkeleton` (`components/dashboard/group-list.tsx`, `.glist-*` in
globals.css). One list in named groups, edge to edge in the card: a sticky
36px group header that is a `<button aria-expanded>` (chevron, title, count;
the chevron turns -90deg when folded), with add and hide controls that show on
hover or focus (always on touch). Folding animates the rows' grid track
1fr to 0fr over 0.2s. Rows: 32px from 640px, 44px with the meta line under
the title on a phone; avatar, title, one meta line of outlined pills (20px,
1px hairline, 4px radius), the value right-aligned in tertiary gray. Hover is
`bg-hover`; picked rows are primary at 10%. Groups past 50 rows end with
"Show N more". Empty is one inline line; loading is the skeleton in the same
geometry. No row stagger. Use it for any long list before reaching for a table.

**Record table:** `.twenty-table` (globals.css) inside `rounded-[8px] border
border-border overflow-x-auto`: 32px rows, hairline grid, tertiary-gray headers,
row hover `bg-surface`. Dense link lists use `divide-y divide-border` with h-10 rows.

**Record chip:** `inline-flex h-5 items-center gap-1 rounded-[4px] bg-surface-2
px-1.5 text-sm`, with a 14px avatar (companies square, people round).

**Tags:** `Badge` (`ui/badge.tsx`) is the Twenty tag: 20px, 4px radius, medium
weight, tinted by meaning (`primary`, `success`, `warning`, `destructive`, `secondary`).

**Buttons.** Use `ui/button.tsx` at 13px medium. The default action resolves
to the neutral Admetos action in a workspace and the Scalar accent on public
pages. Use `outline` for a secondary action, `ghost` for utility actions and
`destructive` for real consequences. Sizes `sm` 28px and `default` 32px.

**Inputs.** Shared controls use a compact 6px inner radius in the workspace.
Use `ui/input.tsx` or `ui/textarea.tsx` for text and `ui/choice.tsx` for a
keyboard-operated choice list in sheets. Preserve the focus outline, visible
labels, explicit units and the unambiguous empty option.

**Tabs:** underline tabs, `border-b-2 border-foreground` when active, counts in
`text-fg-light`.

**Stats:** `twenty-label` caption over `text-xl font-semibold tabular-nums` in a
bordered panel. `CountUp` (`ui/count-up.tsx`) still tweens the number.

---

**No dots (owner rule, checked by the `no-dots` rule in `lint/architecture.mjs`).**
The only acceptable dot shows whether a human is online, plus when they were last
online. Status, unread, live, "connected", typing, traffic-light chrome, bullets
and background dot fields all go: use a word ("Live", "Paused"), a count, the agent
mark for agents, or nothing. Nothing pings or pulses.

## 5. The ASCII signature

`AsciiField` (`src/components/dashboard/ascii-field.tsx`) is the brand's soul:
the animated canvas field, background texture only (ramp `" .·:-=+*≡#%@"`,
~30fps, one static frame under reduced motion). `gradient` paints the blue to
purple palette (`#5AB0E8 → #5B8DEF → #7C77F0 → #A78BFA`). Used behind: the
navigation drawer (whisper, `opacity-[0.14]`), the Home bento hero, preloader,
welcome, auth, and the marketing hero/CTA. Light mode needs higher opacity than
feels intuitive. Static ASCII art: box-drawing/geometric glyphs only, never emoji.

## 6. Motion (quick and quiet)

- Helper: `FloatIn` (`ui/float-in.tsx`) - opacity + 4px y over 0.25s, stagger by index. Plus raw
  `motion/react` and `AnimatePresence mode="wait"` for stage/route transitions.
  `RotatingWord`, `ScrollProgress`, `DotFlow` for accents.
- Shared easing `[0.16, 1, 0.3, 1]`; springs ≈ `{ stiffness: 260, damping: 30 }`; app durations 0.1-0.25s (Twenty: instant 75ms, fast 150ms, normal 300ms); no hover lifts or scale.
- **Always** respect `prefers-reduced-motion` (`useReducedMotion`).
- **Avoid Framer shared-layout (`layoutId`) morphs between very different layouts**
  (e.g. horizontal dock ⇄ vertical sidebar) - they glitch. Prefer clean slide/fade.

### 6b. Motion Surfaces (do not regress)

Four adapted cult-ui primitives live in `src/components/ui/` and are part of the
product's felt experience. They are installed, themed to our tokens, and in
production use. Removing or downgrading them to static UI is a regression.

| Primitive | File | In production at | Use it for |
|---|---|---|---|
| **DynamicIsland** | `ui/dynamic-island.tsx` | `dashboard/agent-island.tsx`, at the right of the view header (never floating over the card) | Ambient status HUDs: state that should be one glance away, never a page. Compact by default, expands on tap, auto-tucks after 8s. |
| **MorphSurface** | `ui/morph-surface.tsx` | `crm/[id]/quick-note.tsx` (contact Activity card) | Inline capture: a one-line dock that morphs into a small form (notes, quick inputs). Submits via `onSubmit(FormData)`, success dot animates. |
| **ExpandableScreen** | `ui/expandable-screen.tsx` | `sections/product-demo.tsx` (homepage) | A card that morphs to a full-screen immersive layer. Mount heavy content (iframes, players) only inside the expanded state so triggers stay light. Pass `bgClassName` on the trigger matching the content bg for a clean morph. |
| **SidePanel** | `ui/side-panel.tsx` | `sections/manifesto-rail.tsx` (homepage) | An edge-anchored rail that stretches open across the page for a single held moment (a statement, a highlight). One per page, maximum. |

Rules:
- Theme through tokens only (`bg-card`, `bg-foreground`, `text-background`,
  `border-border`, `bg-primary`). Never reintroduce the upstream hardcoded
  neutrals/black.
- These are moments, not wallpaper: one island per app shell, one rail per page,
  morph surfaces only where capture beats navigation.
- Icon rules from section 7 still apply inside all four surfaces.

### 6c. Marketing effect kit (do not regress)

Registry components adapted for the marketing site, all tuned to the baby-blue
system. In production use:

| Effect | File | Where | Notes |
|---|---|---|---|
| **AgentCircuit** | `sections/agent-circuit.tsx` (wraps `ui/circuit-board.tsx`) | Homepage + `/product/how-it-works` | Scalar's real data flow as an animated circuit: agent, discover/radar, verify/enrich, CRM core, email/calls. Pulses in `#5AB0E8`. Scale-to-fit via `react-use-measure`. |
| **ShimmeringText** | `shimmering-text.tsx` | CTA heading accent | Character shimmer from `--primary` to `--foreground`. Use on ONE phrase per page. |
| **Footer reveal** | pattern in `app/page.tsx` | Homepage | Content (`z-10`, opaque bg) slides up over the sticky footer (`sticky bottom-0 z-0`). Pure CSS. |
| **CompoundingSection** | `sections/compounding.tsx` (vendored chart engine) | Homepage | Single-series line chart of record growth + metric tiles, labeled "Illustrative view". Chart colors are the validated tokens: `--chart-1` is `#2E7DB3` light / `#3E96D6` dark (3:1+ contrast on both surfaces, dataviz-validated). One series, crosshair tooltip, recessive grid. |
| **Border2 corner ticks** | `pixel-perfect/border2.tsx` | Circuit + compounding containers, pricing "popular" card | Blueprint-style corner tick frame. Overlay inside a `relative` container; `pointer-events-none`. Use on technical/featured surfaces only. |
| **TextFlip** | `text-flip.tsx` | WhyScalar heading ("Scalar owns [structure / the UI / intelligence / all four]") | Cycles an array of children with a spring flip. Use on ONE phrase per section; pass `as={motion.span}` for inline headings. |
| **AspectView** | `dashboard/aspect-view.tsx` | Entity detail "Intelligence" bento grid | Turns raw enrichment blobs (firmographics/funding/tech/traffic/news) into stat tiles, chips, funding rounds, and news cards. Defensive deep-extraction + DataView fallback. |

A wider fleet (testimonials, logos carousel, metrics charts, text-flip,
carousels, gradient/blur backgrounds, shark form primitives) is installed and
compiling, staged for future waves - see the vendored ignore list in
`eslint.config.mjs`. Chart colors are theme tokens (`--chart-1..5`, baby-blue
ramp) - never orange.

Honesty rule for marketing sections: no fabricated testimonials, customer names,
or logos, ever. The testimonials and trusted-by sections ship only when the
founder supplies real quotes and real logo permissions. The AgentMarquee (real
MCP-client logos) is the only social-proof band until then.

---

## 7. Icons (mirrors `AGENTS.md`)

- **No** "icon inside a tinted rounded box/circle" badge. No decorative icons above
  headings or beside stats.
- Icons only as functional affordances **inside** buttons, nav/dock items, and
  compact list rows (send, stop, close, trash, copy, eye, plus, back, theme toggle).
- **Every icon is a Jiggicon** from `@/components/jiggicons`. The ids live in
  `jiggicons.icons.json`; `scripts/sync-jiggicons.mjs` builds the folder before
  dev, build, typecheck and test (`pnpm icons` by hand). The folder is
  gitignored: the drawings are licensed to the key holder, and without
  `JIGGICONS_LICENSE_KEY`, use the listed free Jiggicons and short text controls in `scripts/sync-jiggicons.mjs`. Keep text readable at 16px, preserve screen reader labels and use free Jiggicons audio only on confirmed actions. Never draw a substitute for a paid asset.
  Swap a lucide name through the shared Admetos icon map, never by eye
  (`check` is a bank cheque, use `checkmark`; `phone` is a smartphone, use `call`).
- **Banned:** sparkle, magic, wand and lightning icons, in any set, and the emoji
  for them. AI and agent concepts use `agents` (or `bot`); "fast" gets no icon.
- **Brand marks** (other companies) are `BrandLogo` (`components/brand-logo.tsx`),
  never an icon library. The `λ` mark is `LogoMark`, not an icon.
- **Motion:** controls keep the default `animate="hover"` (hover and keyboard
  focus on the surrounding button or link). Spinners, status glyphs, toasts,
  input adornments, breadcrumbs and dense rows use `animate="none"`. A copied
  tick plays once on mount; an empty state's icon plays once on mount.
- **Variants:** `outline`; `solid` for the active nav row and a stop square.
  Colour is `currentColor`, size is the usual `size-*` class.
- **Sound** only where the person caused something that matters: sending a
  message to Scalar, approving an autopilot plan or a breakup email, copying,
  confirming a delete, running enrichment. `playIconSound(Icon)` from
  `lib/sounds.ts`, never the `sound` prop on a hover icon. Settings has one
  **Sounds** switch (on by default, kept in this browser like the theme); off
  calls the runtime's `setVolume(0)`.
- `pnpm lint:arch` fails on another icon set, a banned icon id or name, and the
  banned emoji (`tests/icon-guard.test.ts` proves it).

---

## 8. Layout & mobile

- Marketing container: `mx-auto max-w-7xl px-4 sm:px-6 lg:px-8`; sections `py-20 sm:py-28`.
- **Theme:** light by default; dark via the drawer/header toggle (`next-themes`, class strategy).
- **Horizontal lock:** `html`/`body { overflow-x: clip }`.

### Dashboard shell - `src/components/dashboard/dashboard-shell.tsx`
A sidebar on the window and one inset card (Card 0019, superseding 0016's
drawer and page panel). Geometry is the `.shell-*` block in globals.css. Root
`div.app-shell.shell-win` on `bg-surface`.

- **Sidebar (from 768px):** sits on the window colour with no card behind it
  and a faint `AsciiField` behind it. 236px wide, 200px under 1240px, and an
  84px icon rail from 768 to 980px (glyphs only, centred; each row keeps its
  name as `aria-label` and `title`). Padding `8px 10px 10px`. Head: a 52px row
  aligned with the view header (logo tile + "Scalar" 14px/600, a hide button
  revealed on hover), then the workspace switcher. Section labels (`.side-sec`)
  12px/500 tertiary, padded `20px 8px 6px`. Nav rows (`.nav-row`) 30px, 4px
  radius, 10px gap, `0 8px` padding, 13px/500 `fg-secondary`, 16px icons;
  hover `bg-hover`, current `bg-pressed` + `text-foreground` + the solid icon.
  The Admetos picker moves to the header in rail mode or with the sidebar hidden.
  Keep the footer outside the scrolling navigation. Reduce section gaps on short screens.
  The footer holds Apps (launchpad), Settings, then the 44px account row (`.side-me`,
  8px radius: account control + `ThemeToggle`).
- **Hiding the sidebar** slides it out (`margin-left: -width`) over 0.25s on
  Scalar's curve and the card takes its width; the choice persists in
  `localStorage` (`scalar-sidebar`: `open` | `closed`), and the view header
  shows a show-sidebar button.
- **The card:** `bg-background`, 1px `border-border`, 8px radius, 8px from the
  window on every side it does not share with the sidebar, and a lit top edge
  (`box-shadow: inset 0 1px 0 var(--shell-highlight)`). Nothing crosses it; it
  scrolls on its own (`.shell-scroll`). Content column: `mx-auto max-w-7xl
  px-3 sm:px-6 lg:px-8 pt-5`; grouped lists bleed back to the card's edges.
- **View header (`.view-head`):** 52px, padded `0 14px 0 24px` (`0 10px 0 16px`
  under 980px), hairline under it. Title 14px/600 at -0.02em; one subtitle
  line in 13px tertiary (`VIEW_SUBTITLES`, hidden under 640px); sub-routes
  read `CRM / Record`. Pages do not repeat the title visually.
- **Phone (< 768px):** no sidebar. The card is full-bleed with window scroll;
  the view header is sticky and carries the logo, workspace switcher, theme
  toggle and account menu; a flat bottom tab bar (`bg-surface/95 border-t`)
  carries every nav item + Apps. Sticky group headers sit under the view
  header (`--sticky-top`). `MobileNavContext` is still exported for the agent
  composer.
- **Launchpad ("Apps"):** a command-menu style modal (max-w-2xl, 8px radius,
  `shadow-2xl`, `bg-black/30` overlay): a numbered list of every area with its
  one-line description. Escape / overlay click closes it.


## 9. Engineering spine (so design survives reality)

- **Next 16, not vanilla:** middleware is `src/proxy.ts` (wraps `clerkMiddleware`);
  dynamic params are `Promise` (`await params`); `export const viewport` for
  theme-color; file-convention `app/manifest.ts` + `app/apple-icon.tsx` (PNG via
  `next/og` `ImageResponse`). Verify APIs against installed Next; don't assume ≤14.
- **DB:** Prisma on Supabase. Datasource reads the **Supabase Vercel integration**
  names - `POSTGRES_PRISMA_URL` (pooled) + `POSTGRES_URL_NON_POOLING` (direct) - not a
  custom `DATABASE_URL`. The build no longer pushes schema - run `pnpm db:deploy`
  deliberately before releasing a schema-dependent feature; prefer
  additive/idempotent schema changes.
- **Auth** uses Admetos Accounts. The callback verifies membership claims before
  opening a Scalar session. A switch always goes through the issuer. Preserve the
  link to the full Accounts chooser even when local membership suggestions fail.
  Never copy sales record identifiers into another workspace.
- **Sales records** use flat grouped lists and tables, opaque sticky headers,
  right-aligned tabular decimal values, user-selectable density, and expanded
  rows for the complete evidence. On phones keep the amount intact and move
  secondary fields into the expanded row.
- **Degrade gracefully:** optional integrations (Synthoz, Tavily, OpenAI, AgentMail)
  must no-op cleanly when their env keys are unset.
- **Per-user settings** on `User`: `productContext` (injected into the agent's system
  prompt) and `agentMailApiKey` (stored, shown masked in Settings).
- **Verify before commit:** `./node_modules/.bin/eslint <files>` and
  `./node_modules/.bin/next build` (plain `pnpm build` runs a DB push preflight).

## 10. Public site

The Astro project in `website` owns only the routes in `website/routes.json`. Keep the opening and closing laptop scenes, ASCII field, lambda image variants, baby blue accent, and light and charcoal palettes in sync with the product. Space Grotesk sets headlines and Inter sets body text. Use examples explicitly labeled as sample data. The demo is local and must never call CRM or outbound APIs.

The shared domain serves the generated HTML via exact Next rewrites enabled at build time with `SCALAR_ASTRO=1`. Vercel builds and checks the static pages first. Preserve the site prefix for generated assets. Contact forms, pricing logic, the manifesto, legal pages, sign in, workspace routes, MCP and OAuth stay in Next. Running a Next build without the flag restores the prior public pages. No DNS changes are needed.

To reproduce the public build locally from the repository root, run the commands below before starting the built Next server.

```sh
npm --prefix website ci
npm --prefix website run build
npm --prefix website test
npm --prefix website run integrate
SCALAR_ASTRO=1 pnpm build
```
