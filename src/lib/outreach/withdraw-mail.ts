import type { Prisma } from "@/generated/prisma/client";

// Caller holds the workspace membership lock. A provider reservation is the
// last reversible boundary. Keep in-flight and uncertain deliveries untouched.
export async function withdrawMail(
  tx: Prisma.TransactionClient,
  userId: string,
  scope: "workspace" | "agents" | "person" | "admin",
  person: string | null,
  actor = "system:admetos",
) {
  return tx.$executeRaw`
    WITH disabled AS (
      UPDATE outreach_settings SET autopilot=false,"autopilotSince"=NULL,"autopilotBy"=NULL,"autopilotIncludeWaiting"=false,
        "updatedAt"=clock_timestamp()
      WHERE "userId"=${userId} AND (autopilot OR "autopilotBy" IS NOT NULL)
        AND (${scope === "workspace" || scope === "agents"}::boolean OR "autopilotBy"=${person}::text)
      RETURNING "userId"
    ), withdrawn AS (
      UPDATE outbound_emails o SET status='PENDING_APPROVAL',"approvedBy"=NULL,"approvedAt"=NULL,"approvalStamp"=NULL,
        "reviewRevision"="reviewRevision"+1,"updatedAt"=clock_timestamp(),"claimedAt"=NULL,
        error='Approval withdrawn. Review this message again.'
      WHERE "userId"=${userId} AND status IN ('APPROVED','SENDING') AND "sentAt" IS NULL
        AND (${scope === "workspace"}::boolean OR "approvedBy"=${scope === "person" ? person : null}::text
            OR ("approvedBy"='autopilot' AND (${scope === "agents"}::boolean OR EXISTS(SELECT 1 FROM disabled))))
      RETURNING id,"reviewRevision",status
    )
    INSERT INTO scalar_mail_decisions (id,"emailId",revision,actor,action,status,"reasonCodes")
    SELECT gen_random_uuid()::text,id,"reviewRevision",${actor},'withdraw',status,ARRAY['approval_withdrawn']::text[]
    FROM withdrawn`;
}
