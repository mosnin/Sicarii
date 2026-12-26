import Link from "next/link";
import { cn } from "@/lib/utils";

export const SETTINGS_TABS = [
  { id: "general", label: "General", hint: "Account, billing, sounds" },
  { id: "inboxes", label: "Inboxes", hint: "Where email sends from" },
  { id: "sending", label: "Sending", hint: "Hours, limits, autopilot" },
  { id: "offer", label: "Offer and product", hint: "What emails ask for" },
  { id: "never-email", label: "Never-email list", hint: "Opt-outs and blocks" },
  { id: "agent", label: "Agent", hint: "Kill switch, keys, calls" },
  { id: "webhooks", label: "Webhooks", hint: "Events to your app" },
  { id: "texting", label: "Texting", hint: "Twilio and consent" },
  { id: "signals", label: "Signals", hint: "What profiles collect" },
  { id: "connections", label: "Connections", hint: "AgentMail, phone, voice" },
] as const;

export type SettingsTab = (typeof SETTINGS_TABS)[number]["id"];

export function isSettingsTab(v: string | undefined): v is SettingsTab {
  return SETTINGS_TABS.some((t) => t.id === v);
}

/** Left list from lg; a scrolling row of underline tabs above the content below that. */
export function SettingsNav({ active }: { active: SettingsTab }) {
  return (
    <nav aria-label="Settings sections" className="lg:sticky lg:top-4 lg:w-52 lg:shrink-0 lg:self-start">
      <ul className="-mx-3 flex gap-1 overflow-x-auto border-b border-border px-3 sm:-mx-6 sm:px-6 lg:mx-0 lg:flex-col lg:gap-0.5 lg:overflow-visible lg:border-0 lg:px-0">
        {SETTINGS_TABS.map((t) => {
          const on = t.id === active;
          return (
            <li key={t.id} className="shrink-0">
              <Link
                href={`/settings?tab=${t.id}`}
                aria-current={on ? "page" : undefined}
                title={t.hint}
                scroll={false}
                className={cn(
                  "flex h-9 items-center whitespace-nowrap border-b-2 px-2 text-sm font-medium transition-colors",
                  "lg:h-8 lg:rounded-lg lg:border-b-0",
                  on
                    ? "border-foreground text-foreground lg:bg-pressed"
                    : "border-transparent text-fg-secondary hover:text-foreground lg:hover:bg-hover",
                )}
              >
                {t.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
