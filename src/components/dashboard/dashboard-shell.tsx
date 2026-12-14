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
import { cn } from "@/lib/utils";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { AccountControl, AccountControlsProvider, WorkspaceControl } from "@/components/dashboard/account-controls";
import { AsciiField } from "@/components/dashboard/ascii-field";
import { Binoculars, BookOpen, DataBarVertical, Gauge, Home, PanelLeft, PanelLeftContract, People, Radar, Settings, Target } from "@/components/jiggicons";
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
  section: "workspace" | "agent" | "system";
};

// The agent is Scalar; render the brand logo as its nav icon.
const ScalarLogoIcon: NavIcon = ({ className }) => <LogoMark className={className} />;

export const NAV_ITEMS: NavItem[] = [
  { label: "Home", href: "/dashboard", icon: Home, section: "workspace" },
  { label: "Discover", href: "/discover", icon: Binoculars, section: "workspace" },
  { label: "Radar", href: "/radar", icon: Radar, section: "workspace" },
  { label: "CRM", href: "/crm", icon: People, section: "workspace" },
  { label: "Field", href: "/field", icon: Target, section: "workspace" },
  { label: "Autopilot", href: "/autopilot", icon: Gauge, section: "workspace" },
  { label: "Insights", href: "/insights", icon: DataBarVertical, section: "workspace" },
  { label: "Scalar", href: "/agent", icon: ScalarLogoIcon, section: "agent" },
  { label: "Context", href: "/product-context", icon: BookOpen, section: "agent" },
  { label: "Settings", href: "/settings", icon: Settings, section: "system" },
];

const NAV_SECTIONS: { key: NavItem["section"]; label: string | null }[] = [
  { key: "workspace", label: "Workspace" },
  { key: "agent", label: "Agent" },
];

// Pages reached from inside another page rather than from the sidebar. Their
// parent's row stays active and the view header reads "Parent / Page".
const SUB_PAGES: { label: string; href: string; parent: string }[] = [
  { label: "Skills", href: "/skills", parent: "/product-context" },
];

// The one line under each view's title in the view header.
const VIEW_SUBTITLES: Record<string, string> = {
  "/dashboard": "What needs you",
  "/discover": "Pull real companies and people into your CRM",
  "/radar": "Standing scans for in-market signals",
  "/crm": "Businesses and the people inside them, owned and enriched",
  "/field": "Segments from a prompt, worked as pipelines",
  "/autopilot": "A budget you approve once, run on a schedule",
  "/insights": "Pipeline, revenue and signals over time",
  "/agent": "Talk to Scalar",
  "/product-context": "What you sell, read before every action",
  "/settings": "Your account, agent access and connections",
};

// ── Helpers ──────────────────────────────────────────────────────────────────

function isActivePath(pathname: string, href: string) {
  if (href === "/dashboard") return pathname === "/dashboard";
  return pathname === href || pathname.startsWith(href + "/");
}

/** A nav row is active on its own pages and on the sub-pages it owns. */
function isActiveItem(pathname: string, href: string) {
  return (
    isActivePath(pathname, href) ||
    SUB_PAGES.some((p) => p.parent === href && isActivePath(pathname, p.href))
  );
}

// Readable names for the sub-routes that show up in the top bar breadcrumb.
const SEGMENT_LABELS: Record<string, string> = {
  new: "New",
  map: "Map",
  entity: "Company",
};

/** Breadcrumb for the page top bar: the owning nav item plus one sub-level. */
function useBreadcrumb(pathname: string) {
  const sub = SUB_PAGES.find((p) => isActivePath(pathname, p.href));
  if (sub) {
    const parent = NAV_ITEMS.find((i) => i.href === sub.parent);
    if (parent) {
      return {
        root: { label: parent.label, href: parent.href, icon: parent.icon as NavIcon | null },
        leaf: sub.label as string | null,
      };
    }
  }
  const item = NAV_ITEMS.find((i) => isActivePath(pathname, i.href));
  const root = item
    ? { label: item.label, href: item.href, icon: item.icon as NavIcon | null }
    : null;
  if (!root) return { root: null, leaf: null as string | null };

  const rest = pathname.slice(root.href.length).split("/").filter(Boolean);
  let leaf: string | null = null;
  if (rest.length > 0) {
    const named = rest.map((seg) => SEGMENT_LABELS[seg]).filter(Boolean);
    if (rest.includes("new")) leaf = named.join(" / ") || "New";
    else if (rest[0] === "entity") leaf = "Company";
    else if (rest[0] === "map") leaf = "Map";
    else leaf = "Record";
  }
  return { root, leaf };
}

const STORAGE_KEY = "scalar-sidebar";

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

function Sidebar({ onCollapse }: { onCollapse: () => void }) {
  const pathname = usePathname();
  const settings = NAV_ITEMS.find((i) => i.section === "system");

  return (
    <>
      {/* The ASCII signature, a whisper behind the sidebar. */}
      <AsciiField className="pointer-events-none absolute inset-0 -z-0 size-full opacity-[0.14] dark:opacity-30" />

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
              <NavRow key={item.href} item={item} active={isActiveItem(pathname, item.href)} />
            ))}
          </div>
        ))}

        {/* ── Footer ── */}
        <div className="side-foot relative flex flex-col gap-px">
          {settings && (
            <NavRow item={settings} active={isActiveItem(pathname, settings.href)} />
          )}
          <div className="side-me">
            <AccountControl />
            <ThemeToggle />
          </div>
        </div>
      </nav>
    </>
  );
}

// ── MobileBottomNav - persistent bottom tab bar (mobile only) ─────────────────

function MobileBottomNav() {
  const pathname = usePathname();

  return (
    <nav
      className="fixed inset-x-0 bottom-0 z-50 border-t border-border bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden"
      aria-label="Primary"
    >
      <div className="mx-auto flex max-w-xl items-center justify-around px-1 py-1">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = isActiveItem(pathname, item.href);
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

      </div>
    </nav>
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
          <span className="flex min-w-0 shrink-0 items-baseline gap-1.5">
            {leaf ? (
              <>
                <Link href={root.href} className="view-title text-fg-tertiary transition-colors hover:text-foreground">
                  {root.label}
                </Link>
                <span className="text-fg-light">/</span>
                <span className="view-title truncate">{leaf}</span>
              </>
            ) : (
              <span className="view-title">{root.label}</span>
            )}
          </span>
          {subtitle && !leaf && <span className="view-sub hidden sm:block">{subtitle}</span>}
        </nav>
      )}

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
  admetos?: { workspaceName: string } | null;
  children: React.ReactNode;
}) {
  void isStaff;

  // ── Sidebar state - shown by default from 768px, persisted ──────────────
  const [sidebarOpen, setSidebarOpen] = useState(true);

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

  return (
    <AccountControlsProvider admetos={admetos}>
      <MobileNavContext.Provider value={{ navOpen: false }}>
        <div className="app-shell shell-win" data-side={sidebarOpen ? "shown" : "hidden"}>
          {/* ── Sidebar, on the window (from 768px) ── */}
          <aside className="shell-side" aria-hidden={!sidebarOpen} inert={!sidebarOpen}>
            <Sidebar onCollapse={collapse} />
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
          <MobileBottomNav />
        </div>
      </MobileNavContext.Provider>
    </AccountControlsProvider>
  );
}
