"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ADMETOS_LOGOUT_PATH } from "@/lib/admetos/config";

export interface AdmetosAccount {
  workspaceName: string;
  role: string;
  marker: string;
}
export const useWorkspaceMarker = () => useContext(AdmetosAccountContext)?.marker;
const AdmetosAccountContext = createContext<AdmetosAccount | null>(null);
type Choice = { id: string; name: string; role: string };
type Page = { items: Choice[]; next: string | null };

export function AccountControlsProvider({
  admetos,
  children,
}: {
  admetos: AdmetosAccount | null;
  children: ReactNode;
}) {
  const marker = admetos?.marker;
  useEffect(() => {
    if (!marker) return;
    const controller = new AbortController();
    let checking = false;
    const verify = async () => {
      if (document.hidden || checking) return;
      checking = true;
      try {
        const response = await fetch("/api/auth/admetos/status", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (response.status === 401) window.location.replace("/sign-in");
        else if (response.ok && response.headers.get("x-scalar-view") !== marker)
          window.location.replace("/dashboard");
      } catch {
        // Temporary loss of connectivity is not a workspace change.
      } finally {
        checking = false;
      }
    };
    const changed = () => void verify();
    const resume = (event: PageTransitionEvent) => {
      if (event.persisted) changed();
    };
    const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("scalar.sessions") : null;
    if (channel) {
      channel.onmessage = (e) => {
        if (e.data !== marker) changed();
      };
      channel.postMessage(marker);
    }
    window.addEventListener("pageshow", resume);
    document.addEventListener("visibilitychange", changed);
    return () => {
      controller.abort();
      channel?.close();
      window.removeEventListener("pageshow", resume);
      document.removeEventListener("visibilitychange", changed);
    };
  }, [marker]);
  return <AdmetosAccountContext.Provider value={admetos}>{children}</AdmetosAccountContext.Provider>;
}

function WorkspacePicker({ account, close }: { account: AdmetosAccount; close: () => void }) {
  const path = usePathname();
  // Do not copy a contact, task or project identifier into another workspace.
  const destination = path === "/sales" ? "/sales" : path === "/settings" ? "/settings" : "/dashboard";
  const login = (workspace?: string) =>
    "/api/auth/admetos/login?" +
    new URLSearchParams({
      switch: "1",
      redirect_url: destination,
      ...(workspace ? { workspace } : {}),
    });
  const [q, search] = useState("");
  const [cursors, move] = useState<string[]>([]);
  const [result, set] = useState<{ key: string; page?: Page; failed?: boolean }>();
  const cursor = cursors.at(-1);
  const key = JSON.stringify([q, cursor]);
  const current = result?.key === key ? result : undefined;
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(
      async () => {
        try {
          const params = new URLSearchParams({ q, ...(cursor ? { cursor } : {}) });
          const res = await fetch("/api/auth/admetos/workspaces?" + params, {
            cache: "no-store",
            signal: controller.signal,
            headers: { "x-scalar-view": account.marker },
          });
          if (!res.ok) throw new Error("unavailable");
          const page = await res.json();
          if (!controller.signal.aborted) set({ key, page });
        } catch {
          if (!controller.signal.aborted) set({ key, failed: true });
        }
      },
      q ? 150 : 0,
    );
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [q, key, cursor, account.marker]);
  return (
    <>
      <div className="px-2 py-1.5 text-xs text-fg-secondary">Current workspace</div>
      <div className="flex items-center gap-3 px-2 pb-2 text-sm">
        <span className="min-w-0 flex-1 truncate font-medium">{account.workspaceName}</span>
        <span className="text-xs text-fg-secondary">{account.role}</span>
      </div>
      <div className="border-y py-1.5">
        {(q || cursor || current?.page?.next || (current?.page?.items.length ?? 0) > 5) && (
          <div className="px-1 pb-1">
            <Input
              type="search"
              value={q}
              onChange={(e) => {
                search(e.target.value);
                move([]);
              }}
              placeholder="Find a workspace"
              aria-label="Find a workspace"
              maxLength={80}
            />
          </div>
        )}
        <div aria-live="polite" className="max-h-60 overflow-auto text-sm">
          {current?.page?.items.map((row) => (
            <a
              key={row.id}
              href={login(row.id)}
              className="flex min-h-9 items-center gap-3 rounded-sm px-2 hover:bg-hover focus-visible:bg-hover"
            >
              <span className="min-w-0 flex-1 truncate">{row.name}</span>
              <span className="text-xs text-fg-secondary">{row.role}</span>
            </a>
          ))}
          {!current?.page?.items.length && (
            <p className="px-2 py-2 text-xs text-fg-secondary">
              {!current
                ? "Checking memberships..."
                : current.failed
                  ? "Open Admetos for the full list."
                  : q
                    ? "No matching workspaces."
                    : "No other workspaces opened here yet."}
            </p>
          )}
        </div>
        {(cursor || current?.page?.next) && (
          <div className="flex justify-between px-1 py-1">
            <Button size="sm" variant="ghost" disabled={!cursor} onClick={() => move(cursors.slice(0, -1))}>
              Previous
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={!current?.page?.next}
              onClick={() => {
                if (current?.page?.next) move([...cursors, current.page.next]);
              }}
            >
              Next
            </Button>
          </div>
        )}
      </div>
      <div className="mt-1 grid text-sm">
        <a href={login()} className="rounded-sm px-2 py-2 hover:bg-hover">
          Choose a workspace in Admetos
        </a>
        <Link onClick={close} className="rounded-sm px-2 py-2 hover:bg-hover" href="/settings">
          Workspace settings
        </Link>
      </div>
    </>
  );
}

export function WorkspaceControl({ compact = false }: { compact?: boolean }) {
  const account = useContext(AdmetosAccountContext);
  const [open, toggle] = useState(false);
  if (!account) return null;
  return (
    <Popover open={open} onOpenChange={toggle}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-label={"Switch workspace, current workspace " + account.workspaceName}
          className={
            compact
              ? "h-7"
              : "flex w-full min-w-0 justify-start gap-2"
          }
        >
          {!compact && <span className="min-w-0 truncate">{account.workspaceName}</span>}
          <span className="ml-auto text-xs text-fg-secondary">Switch</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align={compact ? "end" : "start"}
        collisionPadding={12}
        aria-label="Switch workspace"
        className="w-72 max-w-[calc(100vw-1.5rem)]"
      >
        <WorkspacePicker account={account} close={() => toggle(false)} />
      </PopoverContent>
    </Popover>
  );
}
export function AccountControl({ compact = false }: { compact?: boolean }) {
  return (
    <form method="post" action={ADMETOS_LOGOUT_PATH}>
      <Button
        size="sm"
        variant="ghost"
        type="submit"
        aria-label="Sign out"
        className="h-7"
      >
        {compact ? "Exit" : "Sign out"}
      </Button>
    </form>
  );
}
