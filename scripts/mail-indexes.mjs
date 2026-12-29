// PostgreSQL can seek straight to the next eligible records. Prisma
// cannot express the order or partial predicates. Use the same definitions
// for an empty install and for online upgrades. Never run CREATE INDEX
// CONCURRENTLY in a transaction or in a multi-statement query.
export const mailIndexes = {
  scalar_dispatch_order_v1: `"outbound_emails" (
    "userId",
    (GREATEST("createdAt","approvedAt","notBefore","lastAttemptAt") -
      CASE WHEN kind IN ('REPLY','LEAD_ANSWER') AND
        ("lastAttemptAt" IS NULL OR "lastAttemptAt"<"approvedAt")
        THEN interval '10 minutes' ELSE interval '0 minutes' END),
    "lastAttemptAt" NULLS FIRST, "createdAt", id
  ) WHERE status='APPROVED' AND "claimedAt" IS NULL AND "sentAt" IS NULL`,
  scalar_campaign_order_v1: `"campaign_enrollments" (
    "userId", (GREATEST("lastOfferedAt","nextDueAt","createdAt")), id
  ) WHERE status='ACTIVE'`,
  scalar_workspace_order_v1: `"admetos_workspaces" (issuer,"workspaceId") WHERE "endedAt" IS NULL`,
};

export function queueIndexes(online = false) {
  return Object.entries(mailIndexes).map(
    ([name, definition]) =>
      `CREATE INDEX ${online ? "CONCURRENTLY " : ""}IF NOT EXISTS "${name}" ON ${definition};`,
  );
}

// A failed concurrent build can leave an invalid index with the expected
// name. IF NOT EXISTS alone would incorrectly report a successful upgrade.
export const verifyQueueIndexes = `DO $check$
DECLARE target text;
BEGIN
  FOREACH target IN ARRAY ARRAY[${Object.keys(mailIndexes)
    .map((name) => "'" + name + "'")
    .join(",")}] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_index WHERE indexrelid=to_regclass(target) AND indisready AND indisvalid
    ) THEN
      RAISE EXCEPTION 'Queue index % is unavailable. Check its build before continuing.',target;
    END IF;
  END LOOP;
END $check$;`;

// Independently pinned pg_get_indexdef output. Compare the ordered keys,
// predicate, interval and NULLS FIRST, even when the index names match.
// Do not reduce these checks to an inventory of referenced columns.
const ordering = {
  scalar_dispatch_order_v1: {
    table: "outbound_emails",
    columns: ["userId", "lastAttemptAt", "createdAt", "id"],
    order: `btree ("userId", ((GREATEST("createdAt", "approvedAt", "notBefore", "lastAttemptAt") -
      CASE WHEN ((kind = ANY (ARRAY['REPLY'::"OutboundKind", 'LEAD_ANSWER'::"OutboundKind"]))
      AND (("lastAttemptAt" IS NULL) OR ("lastAttemptAt" < "approvedAt"))) THEN '00:10:00'::interval
      ELSE '00:00:00'::interval END)), "lastAttemptAt" NULLS FIRST, "createdAt", id)
      WHERE ((status = 'APPROVED'::"OutboundStatus") AND ("claimedAt" IS NULL) AND ("sentAt" IS NULL))`,
  },
  scalar_campaign_order_v1: {
    table: "campaign_enrollments",
    columns: ["userId", "id"],
    order: `btree ("userId", GREATEST("lastOfferedAt", "nextDueAt", "createdAt"), id) WHERE (status = 'ACTIVE'::"EnrollmentStatus")`,
  },
  scalar_workspace_order_v1: {
    table: "admetos_workspaces",
    columns: ["issuer", "workspaceId"],
    order: `btree (issuer, "workspaceId") WHERE ("endedAt" IS NULL)`,
  },
};
export function queueLayout(sql) {
  const statements = queueIndexes();
  return Object.keys(mailIndexes).map((name, i) => {
    if (!ordering[name] || !sql.includes(statements[i])) throw Error("Review the generated queue indexes.");
    return { name, ...ordering[name], method: "btree", unique: false, primary: false };
  });
}
const spaces = (s) => s.trim().replace(/\s+/g, " ");
export function sameOrder(expected, definition) {
  if (!expected) return definition === null;
  if (typeof definition !== "string") return false;
  const start = definition.indexOf(" USING ");
  return start > 0 && spaces(definition.slice(start + 7)) === spaces(expected);
}
