"use client";

import { useTheme } from "next-themes";
import { WeatherMoon } from "@/components/jiggicons";
import { useEffect, useState } from "react";
import { IconSwap } from "@/components/ui/icon-swap";

export function ThemeToggle() {
  const { resolvedTheme: theme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);

  // Canonical next-themes hydration guard - render nothing until mounted.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => setMounted(true), []);
  if (!mounted) return <div className="size-7" />;

  return (
    <button
      onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
      className="flex size-7 items-center justify-center rounded-[4px] text-fg-secondary hover:bg-hover hover:text-foreground transition-colors cursor-pointer"
      aria-label="Toggle theme"
      aria-pressed={theme === "dark"}
      title={theme === "dark" ? "Use light theme" : "Use dark theme"}
      type="button"
    >
      <IconSwap
        show={theme === "dark" ? "b" : "a"}
        a={<WeatherMoon className="size-4" />}
        b={<WeatherMoon variant="solid" className="size-4" />}
      />
    </button>
  );
}
