"use client";

import { useTheme } from "next-themes";
import { WeatherMoon, WeatherSunny } from "@/components/jiggicons";
import { useEffect, useState } from "react";
import { IconSwap } from "@/components/ui/icon-swap";

export function ThemeToggle() {
  const { theme, setTheme } = useTheme();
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
    >
      <IconSwap
        show={theme === "dark" ? "b" : "a"}
        a={<WeatherMoon className="size-4" />}
        b={<WeatherSunny className="size-4" />}
      />
    </button>
  );
}
