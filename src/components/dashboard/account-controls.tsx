"use client";

import { createContext, useContext, type ReactNode } from "react";

import { ADMETOS_LOGOUT_PATH } from "@/lib/admetos/config";

interface AdmetosAccount {
  workspaceName: string;
}

const AdmetosAccountContext = createContext<AdmetosAccount | null>(null);

export function AccountControlsProvider({
  admetos,
  children,
}: {
  admetos: AdmetosAccount | null;
  children: ReactNode;
}) {
  return <AdmetosAccountContext.Provider value={admetos}>{children}</AdmetosAccountContext.Provider>;
}

export function WorkspaceControl({ compact = false }: { compact?: boolean }) {
  const admetos = useContext(AdmetosAccountContext);
  if (!admetos) return null;
  return (
    <a
      className="flex min-w-0 max-w-full items-center gap-2 rounded-sm px-1.5 py-1 text-sm font-medium hover:bg-hover"
      href="/api/auth/admetos/login?switch=1&redirect_url=%2Fdashboard"
      title="Switch Admetos workspace"
    >
      <span className="max-w-36 truncate">{compact ? "Switch" : admetos.workspaceName}</span>
      {!compact && <span className="ml-auto text-xs text-fg-secondary">Switch</span>}
    </a>
  );
}

export function AccountControl({ compact = false }: { compact?: boolean }) {
  return (
    <form method="post" action={ADMETOS_LOGOUT_PATH}>
      <button
        type="submit"
        className="h-7 rounded-sm px-1.5 text-sm text-fg-secondary hover:bg-hover hover:text-foreground"
      >
        {compact ? "Exit" : "Sign out"}
      </button>
    </form>
  );
}
