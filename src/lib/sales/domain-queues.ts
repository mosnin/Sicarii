import { Prisma } from "@/generated/prisma/client";
import { z } from "zod";

// Use the same disjoint review queues in the operational summary, human
// drill-down and agent API. A renewal is a separate calendar reminder.
export const mailboxQueue = z.enum(["registration", "recovery", "setup", "dns", "renewal"]);
export const renewalWindow = 30 * 86400_000;

export function domainQueues(userId: string, until: Date) {
  const soon = new Date(+until + renewalWindow);
  return Prisma.sql`
    SELECT d.id, d.address, d.domain, d.state, d.revision, d."createdAt", d."updatedAt",
      d."registeredUntil", d."approvedUntil", d."nextCheckAt", d."maxCents", d."registrationStatus",
      d."autoRenew", b.status::text AS inbox,
      CASE WHEN d."maxCents" IS NOT NULL AND (
        d."registrationStatus" IS DISTINCT FROM 'succeeded' OR d."registeredUntil" IS NULL OR d."registeredUntil" <= ${until}
      ) THEN 'registration'
      WHEN d.state='provisioning' OR (d.state='connected' AND b.id IS NULL) THEN 'recovery'
      WHEN d.state='dns' THEN 'dns'
      WHEN d.state NOT IN ('connected','cancelled') THEN 'setup'
      END AS review,
      d."maxCents" IS NOT NULL AND d."registrationStatus"='succeeded'
        AND d."registeredUntil" > ${until} AND d."registeredUntil" <= ${soon} AS renewal
    FROM scalar_sales_domains d LEFT JOIN scalar_outreach_mailboxes b
      ON d.state='connected' AND b."userId"=d."userId" AND b.email=d.address AND b.provider='AGENTMAIL'
    WHERE d."userId"=${userId}`;
}
