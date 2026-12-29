import type { getAiSdrWorkspace, editAiSdrSetup, modelCapacity } from "@/lib/ai-sdr-store";
import type { AiSdrConfig } from "@/lib/ai-sdr";

export type Overview = Awaited<ReturnType<typeof getAiSdrWorkspace>> & { admin: boolean };
export type Row = Overview["items"][number];
export type Receipt = Awaited<ReturnType<typeof editAiSdrSetup>>;
export type Capacity = Awaited<ReturnType<typeof modelCapacity>>;
export type Change = (data: Record<string, unknown>, method?: "PATCH" | "POST") => Promise<Receipt>;
export type Fields = { value: AiSdrConfig; edit: (patch: Partial<AiSdrConfig>) => void; disabled: boolean };
export function target(q: AiSdrConfig) {
  const market = q.domain || [q.industry, q.country].filter(Boolean).join(", ");
  return [market, q.title].filter(Boolean).join(" · ") || "No target yet";
}
