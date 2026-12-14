"use client";

import { createContext, useContext, type ReactNode } from "react";
import { OrganizationSwitcher, UserButton } from "@clerk/nextjs";
import { ADMETOS_LOGOUT_PATH } from "@/lib/admetos/config";

/**
 * The shell's account controls. With Clerk: its organization switcher and user
 * button, as before. With Sign in with Admetos: the workspace is the Admetos
 * org the person signed in to (switching orgs happens at Admetos), so it is a
 * label, and the user button is a plain sign-out.
 */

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
  if (admetos) {
    if (compact) return null;
    return (
      <p className="truncate px-1.5 py-1 text-sm font-medium text-foreground">{admetos.workspaceName}</p>
    );
  }
  return (
    <OrganizationSwitcher
      afterSelectOrganizationUrl="/dashboard"
      afterSelectPersonalUrl="/dashboard"
      appearance={
        compact
          ? undefined
          : {
              elements: {
                rootBox: "w-full",
                organizationSwitcherTrigger:
                  "w-full justify-between rounded-[4px] px-1.5 py-1 text-sm hover:bg-hover focus:shadow-none",
              },
            }
      }
    />
  );
}

export function AccountControl({ compact = false }: { compact?: boolean }) {
  const admetos = useContext(AdmetosAccountContext);
  if (admetos) {
    return (
      <form method="post" action={ADMETOS_LOGOUT_PATH}>
        <button
          type="submit"
          className="h-7 rounded-[4px] px-1.5 text-sm text-fg-secondary transition-colors hover:bg-hover hover:text-foreground"
        >
          Sign out
        </button>
      </form>
    );
  }
  return compact ? (
    <UserButton />
  ) : (
    <UserButton
      showName
      appearance={{
        elements: { userButtonBox: "flex-row-reverse gap-2 text-sm text-foreground", avatarBox: "h-5 w-5" },
      }}
    />
  );
}
