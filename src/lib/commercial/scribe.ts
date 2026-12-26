export const MEDDPICC = ["metrics", "economic_buyer", "decision_criteria", "decision_process", "paper_process", "identify_pain", "champion", "competition"] as const;
export type MeddpiccField = (typeof MEDDPICC)[number];
