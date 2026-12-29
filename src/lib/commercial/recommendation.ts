// A deterministic baseline to compare with a resident in observation mode.
// Every outcome is internal. A positive decision never grants outreach.
export function reviewRecommendation(state: {
  stage: string; decision: string | null; blocked: boolean; incomplete: boolean;
  changed: boolean; overdue: boolean; buyerRequest: boolean;
}) {
  if (state.stage === "WON" || state.stage === "LOST") return "closed";
  if (state.blocked || state.incomplete) return "hold";
  if (state.changed) return "recheck_evidence";
  if (state.decision === "disqualified") return "hold";
  if (state.overdue) return "review_due_step";
  if (state.decision !== "qualified" && state.buyerRequest) return "request_human_review";
  return "wait";
}
