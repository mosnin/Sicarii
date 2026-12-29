"use client";


import { ThemeProvider as NextThemesProvider } from "next-themes";

import { SoundsPreference } from "@/components/sounds/sounds-preference";
import type { ReactNode } from "react";

export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <NextThemesProvider attribute="class" defaultTheme="light" enableSystem={false}>

        <SoundsPreference />
        {children}

    </NextThemesProvider>
  );
}
