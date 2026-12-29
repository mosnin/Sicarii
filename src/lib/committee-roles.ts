export const committeeRoles = ["champion", "economic_buyer", "decision_maker", "technical", "procurement", "legal", "user", "blocker"] as const;
export type CommitteeMember = { contactId: string; role: (typeof committeeRoles)[number] };
