// stage.changed webhook event. The integrator calls emitStageChanged from the
// pipeline update paths (field-operations) after a PipelineEntry's stage moves.
// Never throws: emitEvent swallows its own failures.

import { emitEvent } from "@/lib/outreach/events";

export interface StageChangeEntry {
  id: string;
  pipelineId: string;
  contactId: string;
  stage: string;
  previousStage?: string | null;
}

export async function emitStageChanged(userId: string, entry: StageChangeEntry): Promise<void> {
  if (entry.previousStage && entry.previousStage === entry.stage) return;
  await emitEvent(userId, "stage.changed", {
    pipelineEntryId: entry.id,
    pipelineId: entry.pipelineId,
    contactId: entry.contactId,
    stage: entry.stage,
    previousStage: entry.previousStage ?? null,
  });
}
