"use client";

/**
 * DashboardShell - the signed-in app frame. Adapted from yoji (Apache-2.0):
 * the window holds a sidebar that sits on the window colour with nothing
 * behind it, and the page is ONE inset card with a lit top edge and a 52px
 * view header (title, then one line under it). Scalar keeps its own tokens,
 * the baby-blue accent, the 4/8px radii, its motion curve and the ASCII
 * whisper behind the sidebar. Geometry lives in globals.css (`.shell-*`).
 *
 * - From 1240px the sidebar is 236px, 200px under it, and an 84px icon rail
 *   from 768 to 980px. It can be hidden: it slides out to the left over
 *   0.25s and the card takes its width; the choice persists in localStorage.
 * - Under 768px (the phone): no sidebar. The card is full-bleed, the view
 *   header carries the logo and account controls, and a flat bottom tab bar
 *   carries the nav (DESIGN.md section 8).
 * - "Apps" opens the launchpad: a command-menu style overlay of every area.
 * - Respects `prefers-reduced-motion` (instant, no slides).
 *
 * MobileNavContext: exposes `navOpen: boolean` to descendants so the agent
 * composer can minimise itself while a mobile nav panel is open.
 */

import {
  useEffect,
  useState,
  useCallback,
  createContext,
  useContext,
  type ComponentType,
} from "react";
import Link from "next/link";
import { LogoMark } from "@/components/brand/logo-mark";
import { usePathname } from "next/navigation";
import { motion, AnimatePresence } from "motion/react";
import { cn } from "@/lib/utils";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { type AdmetosAccount, AccountControl, AccountControlsProvider, WorkspaceControl } from "@/components/dashboard/account-controls";
import { Target, Receipt, Folder, Glasses, PuzzlePiece, Book, ChevronRight, Dismiss, Bot, Briefcase, Home, Calendar, Calculator, Message, Megaphone, Mail, PanelLeft, PanelLeftContract, Building, Bell, Send, ToggleLeft, Handshake } from "@/components/jiggicons";
import type { JiggiconAnimate, JiggiconVariant } from "jiggicons-react";

// ── MobileNavContext ──────────────────────────────────────────────────────────

type MobileNavContextValue = { navOpen: boolean };
const MobileNavContext = createContext<MobileNavContextValue>({ navOpen: false });

/** Consume in any dashboard child to react to the mobile nav panel state. */
export function useMobileNav() {
  return useContext(MobileNavContext);
}

// ── Shared nav data ──────────────────────────────────────────────────────────

// Icons are Jiggicons or our own brand mark; both accept className. The
// active row draws its Jiggicon solid; the mark ignores the variant.
type NavIcon = ComponentType<{ className?: string; variant?: JiggiconVariant; animate?: JiggiconAnimate }>;

type NavItem = {
  label: string;
  href: string;
  icon: NavIcon;
  accent?: boolean;
  /** Drawer section the item is listed under. */
  section: "workspace" | "outreach" | "agent" | "system";
};

// The agent is Scalar; render the brand logo as its nav icon.
const ScalarLogoIcon: NavIcon = ({ className }) => <LogoMark className={className} />;

export const NAV_ITEMS: NavItem[] = [
  { label: "Home", href: "/dashboard", icon: Home, section: "workspace" },
  { label: "Sales desk", href: "/sales", icon: Briefcase, section: "workspace" },
  { label: "Discover", href: "/discover", icon: Glasses, section: "workspace" },
  { label: "Radar", href: "/radar", icon: Bell, section: "workspace" },
  { label: "CRM", href: "/crm", icon: Building, section: "workspace" },
  { label: "Field", href: "/field", icon: Handshake, section: "workspace" },
  { label: "Outbox", href: "/outbox", icon: Send, section: "outreach" },
  { label: "Conversations", href: "/inbox", icon: Message, section: "outreach" },
  { label: "Campaigns", href: "/campaigns", icon: Megaphone, section: "outreach" },
  { label: "Inbound", href: "/inbound", icon: Mail, section: "outreach" },
  { label: "Calendar", href: "/calendar", icon: Calendar, section: "outreach" },
  { label: "Numbers", href: "/numbers", icon: Calculator, section: "outreach" },
  { label: "Autopilot", href: "/autopilot", icon: Bot, section: "workspace" },
  { label: "Insights", href: "/insights", icon: Receipt, section: "workspace" },
  { label: "Scalar", href: "/agent", icon: ScalarLogoIcon, section: "agent" },
  { label: "AI SDR", href: "/ai-sdr", icon: Target, section: "agent" },
  { label: "Knowledge", href: "/knowledge", icon: Book, section: "agent" },
  { label: "Connect", href: "/connect", icon: PuzzlePiece, section: "agent" },
  { label: "Settings", href: "/settings", icon: ToggleLeft, section: "system" },
];

const NAV_SECTIONS: { key: NavItem["section"]; label: string | null }[] = [
  { key: "workspace", label: "Workspace" },
  { key: "outreach", label: "Outreach" },
  { key: "agent", label: "Agent" },
];

// ── Launchpad data ───────────────────────────────────────────────────────────

type Tile = {
  label: string;
  href: string;
  description: string;
  highlight?: boolean;
};

const LAUNCHPAD_TILES: Tile[] = [
  { label: "Connect", href: "/connect", description: "Set up Admetos MCP and verify agent access." },
  { label: "Insights", href: "/insights", description: "Inspect saved panels and compare outcomes." },
  { label: "Sales desk", href: "/sales", description: "Manage projects, research, knowledge, senders and operations." },
  {
    label: "Dashboard",
    href: "/dashboard",
    description:
      "Your CRM at a glance - pipeline health, recent activity, and agent status.",
  },
  {
    label: "Discover",
    href: "/discover",
    description:
      "AI-powered lead discovery - find the right people before they find you.",
  },
  {
    label: "CRM",
    href: "/crm",
    description:
      "Your contact and entity database - enriched, organised, and always current.",
  },
  {
    label: "Scalar",
    href: "/agent",
    description:
      "Talk to Scalar, your agent. Search, enrich, and orchestrate your pipeline in plain language.",
    highlight: true,
  },
  { label: "AI SDR", href: "/ai-sdr", description: "Plan a target, check sender capacity and submit research for review." },
  { label: "Knowledge", href: "/knowledge", description: "Manage the sales brief, approved evidence and revision history." },
  {
    label: "Product notes",
    href: "/product-context",
    description:
      "Edit the original notes from onboarding and website training.",
  },
  {
    label: "Radar",
    href: "/radar",
    description:
      "Scheduled scans for in-market signals. Auto-add new records, or review run history.",
  },
  {
    label: "Field",
    href: "/field",
    description:
      "Customer segments + agentic pipelines. Build a segment from a prompt, then work the deals.",
  },
  {
    label: "Outbox",
    href: "/outbox",
    description:
      "Review drafts, check scheduled messages and reconcile delivery.",
  },
  {
    label: "Conversations",
    href: "/inbox",
    description:
      "Replies, what Scalar read in them, and which ones need you.",
  },
  {
    label: "Campaigns",
    href: "/campaigns",
    description:
      "Short sequences Scalar writes for the people you pick, stopped the moment someone replies.",
  },
  {
    label: "Inbound",
    href: "/inbound",
    description:
      "Form leads, texts, mentions and social drafts, each waiting on your call.",
  },
  {
    label: "Calendar",
    href: "/calendar",
    description:
      "Meetings, and the emails scheduled to go out around them.",
  },
  {
    label: "Numbers",
    href: "/numbers",
    description:
      "What was found, emailed, answered and booked, by campaign and by inbox.",
  },
  {
    label: "Autopilot",
    href: "/autopilot",
    description:
      "Approve a budgeted spend plan once, then let Scalar run discovery, enrichment, and outreach unsupervised within the cap.",
  },
  {
    label: "Skills",
    href: "/skills",
    description:
      "Ready-made playbooks for operating Scalar. Copy or download as .md for your agent.",
  },
  {
    label: "Settings",
    href: "/settings",
    description:
      "Account, API keys, workspace, and integration preferences.",
  },
];

const CAPABILITIES = ["Discover", "Enrich", "Converse", "Close"];

// The one line under each view's title in the view header.
const VIEW_SUBTITLES: Record<string, string> = {
  "/sales": "Projects, research, domains and operations",
  "/dashboard": "Your pipeline at a glance",
  "/discover": "Pull real companies and people into your CRM",
  "/radar": "Standing scans for in-market signals",
  "/crm": "Businesses and the people inside them, owned and enriched",
  "/field": "Segments from a prompt, worked as pipelines",
  "/autopilot": "A budget you approve once, run on a schedule",
  "/insights": "Pipeline, revenue and signals over time",
  "/outbox": "Review drafts and track delivery",
  "/inbox": "Replies, what Scalar read in them, and what needs you",
  "/campaigns": "Short sequences Scalar writes for the people you pick",
  "/inbound": "Form leads, texts, mentions and social drafts waiting on you",
  "/calendar": "Meetings and the sends waiting for their time",
  "/numbers": "What was found, sent, answered and booked",
  "/agent": "Talk to Scalar",
  "/product-context": "Unverified background for targeting",
  "/knowledge": "Sales guidance and approved statements",
  "/ai-sdr": "Sales development plans and review",
  "/skills": "Playbooks for operating Scalar",
  "/settings": "Your account, sending, agent access and connections",
  "/connect": "Point your agent at Scalar and watch its first call land",
};

// ── Helpers ──────────────────────────────────────────────────────────────────

function isActivePath(pathname: string, href: string) {
  if (pathname === "/analytics" && href === "/numbers") return true;
  if (href === "/dashboard") return pathname === "/dashboard";
  return pathname === href || pathname.startsWith(href + "/");
}

// Readable names for the sub-routes that show up in the top bar breadcrumb.
const SEGMENT_LABELS: Record<string, string> = {
  new: "New",
  map: "Map",
  entity: "Company",
  cohorts: "Cohorts",
};

/** Breadcrumb for the page top bar: the owning nav item plus one sub-level. */
function useBreadcrumb(pathname: string) {
  const item = NAV_ITEMS.find((i) => isActivePath(pathname, i.href));
  const extra = LAUNCHPAD_TILES.find((t) => isActivePath(pathname, t.href));
  const root = item
    ? { label: item.label, href: item.href, icon: item.icon as NavIcon | null }
    : extra
      ? { label: extra.label, href: extra.href, icon: null }
      : null;
  if (!root) return { root: null, leaf: null as string | null };

  if (pathname === "/analytics") return { root, leaf: "Workspace" };
  const rest = pathname.slice(root.href.length).split("/").filter(Boolean);
  let leaf: string | null = null;
  if (rest.length > 0) {
    const named = rest.map((seg) => SEGMENT_LABELS[seg]).filter(Boolean);
    if (rest.includes("new")) leaf = named.join(" / ") || "New";
    else if (rest[0] === "entity") leaf = "Company";
    else if (root.href === "/campaigns") leaf = "Overview";
    else if (root.href === "/crm" && rest[0] === "research") leaf = "Workbooks";
    else if (root.href === "/crm" && rest[0] === "views") leaf = "Views";
    else if (rest[0] === "map") leaf = "Map";
    else if (rest[0] === "cohorts") leaf = "Cohorts";
    else leaf = "Record";
  }
  return { root, leaf };
}

const STORAGE_KEY = "scalar-sidebar";
const DRAWER_EASE = [0.16, 1, 0.3, 1] as const;

// ── NavRow ───────────────────────────────────────────────────────────────────

function NavRow({
  item,
  active,
}: {
  item: NavItem;
  active: boolean;
}) {
  const Icon = item.icon;
  return (
    <Link
      href={item.href}
      aria-current={active ? "page" : undefined}
      aria-label={item.label}
      title={item.label}
      className="nav-row"
    >
      <Icon variant={active ? "solid" : "outline"} className="size-4 shrink-0" />
      <span className="nav-label">{item.label}</span>
    </Link>
  );
}

// ── Sidebar (on the window, from 768px) ──────────────────────────────────────

function Sidebar({
  onCollapse,
  onOpenLaunchpad,
  launchpadOpen,
}: {
  onCollapse: () => void;
  onOpenLaunchpad: () => void;
  launchpadOpen: boolean;
}) {
  const pathname = usePathname();
  const settings = NAV_ITEMS.find((i) => i.section === "system");

  return (
    <>
      {/* The ASCII signature, a whisper behind the sidebar. */}

      {/* ── Head: aligned with the card's view header ── */}
      <div className="side-head group/ws relative">
        <Link href="/dashboard" className="side-brand" aria-label="Scalar home">
          <span className="flex size-5 shrink-0 items-center justify-center rounded-[4px] border border-border bg-background">
            <LogoMark className="size-3.5" />
          </span>
          <span className="side-brand-name truncate text-foreground">Scalar</span>
        </Link>
        <button
          type="button"
          onClick={onCollapse}
          aria-label="Hide sidebar"
          className="side-collapse ml-auto flex size-6 items-center justify-center rounded-[4px] text-fg-tertiary opacity-0 transition-opacity hover:bg-hover hover:text-foreground focus-visible:opacity-100 group-hover/ws:opacity-100"
        >
          <PanelLeftContract className="size-4" />
        </button>
      </div>

      {/* Personal vs team context: switching orgs re-scopes every page to the
          shared workspace CRM. */}
      <div className="side-ws relative">
        <WorkspaceControl />
      </div>

      {/* ── Nav sections ── */}
      <nav aria-label="Primary sidebar" className="relative flex min-h-0 flex-1 flex-col overflow-y-auto">
        {NAV_SECTIONS.map((section) => (
          <div key={section.key} className="flex flex-col gap-px">
            {section.label && (
              <p className="side-sec">
                <span className="side-sec-label">{section.label}</span>
              </p>
            )}
            {NAV_ITEMS.filter((i) => i.section === section.key).map((item) => (
              <NavRow key={item.href} item={item} active={isActivePath(pathname, item.href)} />
            ))}
          </div>
        ))}

      </nav>
      <div className="side-foot relative flex shrink-0 flex-col gap-px">
        <button
          type="button"
          onClick={onOpenLaunchpad}
          aria-label="Open apps menu"
          title="Apps"
          aria-haspopup="dialog"
          aria-expanded={launchpadOpen}
          className="nav-row"
        >
          <Folder className="size-4 shrink-0" />
          <span className="nav-label">Apps</span>
        </button>
        {settings && (
          <NavRow item={settings} active={isActivePath(pathname, settings.href)} />
        )}
        <div className="side-me">
          <AccountControl />
          <ThemeToggle />
        </div>
      </div>
    </>
  );
}

// ── MobileBottomNav - persistent bottom tab bar (mobile only) ─────────────────

function MobileBottomNav({
  onOpenLaunchpad,
  launchpadOpen,
}: {
  onOpenLaunchpad: () => void;
  launchpadOpen: boolean;
}) {
  const pathname = usePathname();

  return (
    <nav
      className="fixed inset-x-0 bottom-0 z-50 border-t border-border bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden"
      aria-label="Primary"
    >
      <div className="mx-auto flex max-w-xl items-center justify-around px-1 py-1">
        {NAV_ITEMS.filter(item => ["/dashboard","/sales","/crm","/outbox","/inbox"].includes(item.href)).map((item) => {
          const Icon = item.icon;
          const active = isActivePath(pathname, item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-label={item.label}
              aria-current={active ? "page" : undefined}
              className="flex flex-1 items-center justify-center py-0.5"
            >
              <span
                className={cn(
                  "flex size-9 items-center justify-center rounded-[4px] transition-colors",
                  active ? "bg-pressed text-foreground" : "text-fg-tertiary"
                )}
              >
                <Icon variant={active ? "solid" : "outline"} className="h-4.5 w-4.5" />
              </span>
            </Link>
          );
        })}

        {/* Apps launcher */}
        <button
          type="button"
          onClick={onOpenLaunchpad}
          aria-label="Open apps menu"
          aria-haspopup="dialog"
          aria-expanded={launchpadOpen}
          className="flex flex-1 items-center justify-center py-0.5"
        >
          <span
            className={cn(
              "flex size-9 items-center justify-center rounded-[4px] transition-colors",
              launchpadOpen ? "bg-pressed text-foreground" : "text-fg-tertiary"
            )}
          >
            <Folder className="h-4.5 w-4.5" />
          </span>
        </button>
      </div>
    </nav>
  );
}

// ── Launchpad ────────────────────────────────────────────────────────────────

function Launchpad({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const pathname = usePathname();

  useEffect(() => {
    document.body.style.overflow = open ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label="Apps menu"
          className="fixed inset-0 z-[100] flex items-start justify-center px-3 pt-[10vh]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
        >
          <button
            type="button"
            aria-label="Close apps menu"
            onClick={onClose}
            className="absolute inset-0 cursor-default bg-black/30"
          />

          <motion.div
            initial={{ opacity: 0, y: 8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.98 }}
            transition={{ duration: 0.18, ease: DRAWER_EASE }}
            className="relative flex max-h-[80vh] w-full max-w-2xl flex-col overflow-hidden rounded-[8px] border border-border bg-background shadow-2xl"
          >
            <div className="flex h-10 shrink-0 items-center justify-between border-b border-border pl-3 pr-1.5">
              <div className="flex items-center gap-2 text-sm">
                <Folder animate="none" className="size-4 text-fg-tertiary" />
                <span className="font-medium text-foreground">Apps</span>
                <span className="text-fg-tertiary">Everything in Scalar</span>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close"
                className="flex size-7 items-center justify-center rounded-[4px] text-fg-tertiary transition-colors hover:bg-hover hover:text-foreground"
              >
                <Dismiss className="size-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-1.5">
              <p className="twenty-label px-2 pb-1 pt-1.5">Navigate</p>
              <ul className="flex flex-col gap-px">
                {LAUNCHPAD_TILES.map((tile, i) => {
                  const active = isActivePath(pathname, tile.href);
                  return (
                    <li key={tile.href}>
                      <Link
                        href={tile.href}
                        onClick={onClose}
                        className={cn(
                          "group flex items-center gap-3 rounded-[4px] px-2 py-2 transition-colors",
                          active ? "bg-pressed" : "hover:bg-hover"
                        )}
                      >
                        <span className="w-5 shrink-0 font-mono text-xs tabular-nums text-fg-light">
                          {String(i + 1).padStart(2, "0")}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span
                            className={cn(
                              "block text-sm font-medium",
                              tile.highlight ? "text-primary" : "text-foreground"
                            )}
                          >
                            {tile.label}
                          </span>
                          <span className="block truncate text-xs text-fg-tertiary">
                            {tile.description}
                          </span>
                        </span>
                        <ChevronRight animate="none"
                          className="size-4 shrink-0 text-fg-light opacity-0 transition-opacity group-hover:opacity-100"
                        />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>

            <div className="flex h-9 shrink-0 items-center gap-3 border-t border-border bg-surface px-3 text-xs text-fg-tertiary">
              <span>What we do</span>
              {CAPABILITIES.map((c) => (
                <span key={c} className="text-fg-secondary">
                  {c}
                </span>
              ))}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

// ── ViewHeader ───────────────────────────────────────────────────────────────

function ViewHeader({
  sidebarOpen,
  onExpand,
  status,
}: {
  sidebarOpen: boolean;
  onExpand: () => void;
  status?: React.ReactNode;
}) {
  const pathname = usePathname();
  const { root, leaf } = useBreadcrumb(pathname);
  const subtitle = root ? VIEW_SUBTITLES[root.href] : undefined;

  return (
    <header className="view-head">
      {!sidebarOpen && (
        <button
          type="button"
          onClick={onExpand}
          aria-label="Show sidebar"
          className="hidden size-7 shrink-0 items-center justify-center rounded-[4px] text-fg-tertiary transition-colors hover:bg-hover hover:text-foreground md:flex"
        >
          <PanelLeft className="size-4" />
        </button>
      )}
      {/* Phone: the mark stands in for the sidebar head. */}
      <Link href="/dashboard" className="flex shrink-0 items-center md:hidden" aria-label="Scalar home">
        <span className="flex size-6 items-center justify-center rounded-[4px] border border-border">
          <LogoMark className="size-3.5" />
        </span>
      </Link>
      {root && (
        <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-baseline gap-2">
          <span className="view-trail flex min-w-0 max-w-full shrink-0 items-baseline gap-1.5">
            {leaf ? (
              <>
                <Link href={root.href} className="view-title max-w-full shrink-0 truncate transition-colors hover:text-foreground">
                  {root.label}
                </Link>
                <span className="text-fg-light max-sm:hidden" aria-hidden="true">/</span>
                <span className="view-title max-w-full truncate" aria-current="page">{leaf}</span>
              </>
            ) : (
              <span className="view-title max-w-full truncate" aria-current="page">{root.label}</span>
            )}
          </span>
          {subtitle && !leaf && <span className="view-sub hidden sm:block">{subtitle}</span>}
        </nav>
      )}

      <div className="view-workspace">
        <WorkspaceControl compact/>
      </div>
      {status && <div className="ml-auto hidden md:flex">{status}</div>}

      {/* Phone keeps the account controls in the view header (no sidebar). */}
      <div className="ml-auto flex items-center gap-1 md:hidden">
        <WorkspaceControl compact />
        <ThemeToggle />
        <AccountControl compact />
      </div>
    </header>
  );
}

// ── DashboardShell (main export) ─────────────────────────────────────────────

export function DashboardShell({
  isStaff,
  admetos = null,
  status,
  children,
}: {
  isStaff: boolean;
  /** Ambient status drawn at the right of the view header (from 768px). */
  status?: React.ReactNode;
  /** Set when the session came from Sign in with Admetos. */
  admetos?: AdmetosAccount | null;
  children: React.ReactNode;
}) {
  void isStaff;

  // ── Sidebar state - shown by default from 768px, persisted ──────────────
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [launchpadOpen, setLaunchpadOpen] = useState(false);

  // Read the persisted choice after mount (browser API, post-SSR).
  useEffect(() => {
    if (localStorage.getItem(STORAGE_KEY) === "closed") {
      setSidebarOpen(false); // eslint-disable-line react-hooks/set-state-in-effect
    }
  }, []);

  const setDrawer = useCallback((open: boolean) => {
    setSidebarOpen(open);
    localStorage.setItem(STORAGE_KEY, open ? "open" : "closed");
  }, []);

  const collapse = useCallback(() => setDrawer(false), [setDrawer]);
  const expand = useCallback(() => setDrawer(true), [setDrawer]);
  const openLaunchpad = useCallback(() => setLaunchpadOpen(true), []);
  const closeLaunchpad = useCallback(() => setLaunchpadOpen(false), []);

  return (
    <AccountControlsProvider admetos={admetos}>
      <MobileNavContext.Provider value={{ navOpen: false }}>
        <div className="app-shell shell-win" data-scalar-view={admetos?.marker} data-side={sidebarOpen ? "shown" : "hidden"}>
          {/* ── Sidebar, on the window (from 768px) ── */}
          <aside className="shell-side" aria-hidden={!sidebarOpen} inert={!sidebarOpen}>
            <Sidebar
              onCollapse={collapse}
              onOpenLaunchpad={openLaunchpad}
              launchpadOpen={launchpadOpen}
            />
          </aside>

          {/* ── The one inset card ── */}
          <div className="shell-frame">
            <div className="shell-card">
              <ViewHeader sidebarOpen={sidebarOpen} onExpand={expand} status={status} />
              <main className="shell-scroll pb-24 md:pb-10">
                <div className="mx-auto max-w-7xl px-3 pt-5 sm:px-6 lg:px-8">{children}</div>
              </main>
            </div>
          </div>

          {/* ── Bottom tab bar - phone only ── */}
          <MobileBottomNav onOpenLaunchpad={openLaunchpad} launchpadOpen={launchpadOpen} />

          {/* ── Launchpad overlay ── */}
          <Launchpad open={launchpadOpen} onClose={closeLaunchpad} />
        </div>
      </MobileNavContext.Provider>
    </AccountControlsProvider>
  );
}
