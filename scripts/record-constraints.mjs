// Prisma does not model these checks. Apply the same definitions during
// upgrades and fresh installs. A nullable reference alone cannot guarantee
// that deleting the actual target also erases its historical values.
export const recordChecks = [
  {
    table: "scalar_workbook_rows",
    name: "scalar_workbook_assignment_v1",
    body: `num_nonnulls("taskId","projectId",assignment,subject) IN (0,4)`,
  },
  {
    table: "scalar_workbook_rows",
    name: "scalar_workbook_row_target_v1",
    body: `("recordKind" = 'contact' AND "contactId" IS NOT NULL AND "contactId" = "recordId" AND "entityId" IS NULL)
         OR ("recordKind" = 'company' AND "entityId" IS NOT NULL AND "entityId" = "recordId" AND "contactId" IS NULL)`,
  },
  {
    table: "scalar_workbooks",
    name: "scalar_workbook_visibility_v1",
    body: `visibility IN ('PRIVATE', 'WORKSPACE')`,
  },
  {
    table: "scalar_crm_values",
    name: "scalar_crm_value_target_v1",
    body: `("recordKind" = 'contact' AND "contactId" IS NOT NULL AND "contactId" = "recordId" AND "entityId" IS NULL)
        OR ("recordKind" = 'company' AND "entityId" IS NOT NULL AND "entityId" = "recordId" AND "contactId" IS NULL)`,
  },
  {
    table: "scalar_crm_views",
    name: "scalar_crm_view_visibility_v1",
    body: `visibility IN ('PRIVATE', 'WORKSPACE')`,
  },
];

export const recordSql =
  recordChecks
    .map(
      ({ table, name, body }) => `DO $$ BEGIN
  ALTER TABLE "${table}" ADD CONSTRAINT "${name}" CHECK (${body});
EXCEPTION WHEN duplicate_object THEN null; END $$;`,
    )
    .join("\n") + "\n";

// Compare the actual predicates PostgreSQL retained. A same-named but
// different constraint can survive a duplicate_object handler.
const recordTarget = `((("recordKind" = 'contact'::text) AND ("contactId" IS NOT NULL) AND ("contactId" = "recordId") AND ("entityId" IS NULL)) OR (("recordKind" = 'company'::text) AND ("entityId" IS NOT NULL) AND ("entityId" = "recordId") AND ("contactId" IS NULL)))`;
const visibility = `(visibility = ANY (ARRAY['PRIVATE'::text, 'WORKSPACE'::text]))`;
const expressions = new Map([
  [
    "scalar_workbook_assignment_v1",
    `(num_nonnulls("taskId", "projectId", assignment, subject) = ANY (ARRAY[0, 4]))`,
  ],
  ["scalar_workbook_row_target_v1", recordTarget],
  ["scalar_workbook_visibility_v1", visibility],
  ["scalar_crm_value_target_v1", recordTarget],
  ["scalar_crm_view_visibility_v1", visibility],
]);
export function matchesRecordCheck(name, expression) {
  return typeof expression === "string" && expressions.get(name) === expression;
}
