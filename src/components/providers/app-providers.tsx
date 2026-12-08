"use client";

import { ClerkProvider } from "@clerk/nextjs";
import { ThemeProvider as NextThemesProvider } from "next-themes";
import { clerkVariables } from "@/lib/clerk-appearance";
import { SoundsPreference } from "@/components/sounds/sounds-preference";
import type { ReactNode } from "react";

// Provider-wide Clerk look for the account widgets (user button, org
// switcher). Colors come from the shared CSS-variable set, so they follow
// light and dark without re-rendering on the theme. Clerk's styles sit in the
// "clerk" cascade layer, declared in globals.css below Tailwind's utilities,
// so the classes here and on the auth pages actually win.
const elements = {
  userButtonPopoverCard: "bg-card border border-border rounded-[8px]",
  userButtonPopoverActionButton: "hover:bg-hover text-foreground",
  userButtonPopoverActionButtonText: "text-foreground",
  badge: "bg-primary/10 text-primary",
  avatarBox: "rounded-[4px]",
};

const appearance = {
  cssLayerName: "clerk",
  variables: { ...clerkVariables, fontSize: "0.8125rem" },
  elements,
};

export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <NextThemesProvider attribute="class" defaultTheme="light" enableSystem={false}>
      <ClerkProvider appearance={appearance}>
        <SoundsPreference />
        {children}
      </ClerkProvider>
    </NextThemesProvider>
  );
}
