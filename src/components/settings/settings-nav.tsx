import Link from "next/link";
import { SettingsPicker } from "./settings-picker";
import { cn } from "@/lib/utils";

export const SETTINGS_TABS = [
  { id: "general", label: "General", hint: "Account, billing, sounds" },
  { id: "wallet",label:"Wallet",hint:"Balance, holds and charge receipts" },
  { id: "inboxes", label: "Inboxes", hint: "Where email sends from" },
  { id: "sending", label: "Sending", hint: "Hours, limits, autopilot" },
  { id: "offer", label: "Offer and product", hint: "What emails ask for" },
  { id: "never-email", label: "Never-email list", hint: "Opt-outs and blocks" },
  { id: "agent", label: "Agent", hint: "Kill switch, keys, calls" },
  { id: "webhooks", label: "Webhooks", hint: "Events to your app" },
  { id: "texting", label: "Texting", hint: "Twilio and consent" },
  { id: "signals", label: "Signals", hint: "What profiles collect" },
  { id: "connections", label: "Connections", hint: "Workspace checks, mail, phone" },
] as const;

export type SettingsTab = (typeof SETTINGS_TABS)[number]["id"];

export function isSettingsTab(v: string | undefined): v is SettingsTab {
  return SETTINGS_TABS.some((t) => t.id === v);
}

/** The selected section stays visible on small screens. */
export function SettingsNav({ active }: { active: SettingsTab }) {
  return (
    <nav aria-label="Settings sections" className="lg:sticky lg:top-4 lg:w-52 lg:shrink-0 lg:self-start">
      <SettingsPicker active={active} tabs={SETTINGS_TABS} />
      <ul className="hidden flex-col gap-0.5 lg:flex">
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
