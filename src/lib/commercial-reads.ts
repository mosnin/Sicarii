import type { PrismaClient } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { committeeHistory } from "./opportunities";
import { reviewOptions } from "./opportunity-review";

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

// Deliberately select each public field. New columns in the human review
// cannot automatically expose excerpts, people, grants or campaign references.
export async function opportunityEvidence(userId: string, entryId: string, db: PrismaClient = prisma) {
  const { pipelineId, current, stage, conversation, messages } = await reviewOptions(userId, entryId, db);
  return {
    entryId, pipelineId, stage,
    recommendation: reviewRecommendation({
      stage, decision: current?.decision ?? null, blocked: conversation.blocked,
      changed: conversation.changed, incomplete: conversation.incomplete, overdue: conversation.overdue,
      buyerRequest: messages.some(m => m.ref === conversation.evidence && m.intent === "buying"),
    }),
    current: current && {
      revision: current.revision, decision: current.decision, fit: current.fit,
      evidence: current.evidence, qualifiedAt: current.qualifiedAt, reviewedAt: current.createdAt,
      dueAt: current.dueAt, nextStep: current.nextStep, objection: current.objection,
    },
    status: {
      blocked: conversation.blocked, incomplete: conversation.incomplete, overdue: conversation.overdue,
      changed: conversation.changed, segment: conversation.segment,
    },
    evidence: messages.slice(0, 25).map(({ ref, at, intent, objection, canQualify }) =>
      ({ ref, at, intent, objection, canQualify })),
    more: messages.length > 25,
  };
}

export async function opportunityPeople(userId: string, entryId: string, db: PrismaClient = prisma) {
  const { contactId, committeeRevision, history, people, more } = await committeeHistory(userId, entryId, db);
  const visible = new Set(people.map(p => p.id));
  return { entryId, contactId, revision: committeeRevision, more,
    history: history.map(({ revision, createdAt, members }) => ({
      revision, createdAt, members: members.filter(m => visible.has(m.contactId)),
    })),
  };
}
