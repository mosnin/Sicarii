// A user can buy more than once. Old releases deduplicated on just the
// pipeline and contact. Never retire their index until its replacement
// enforces the exact purchase key, including the legacy import default.
export const previousDealIndex = "pipeline_entries_pipelineId_contactId_key";
export const dealIndex = "pipeline_entries_pipelineId_contactId_opportunityKey_key";
const fields = ["pipelineId", "contactId", "opportunityKey"];

export const buildDealIndex = `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "${dealIndex}"
  ON "pipeline_entries" ("pipelineId", "contactId", "opportunityKey");`;

// Handle only Prisma's exact replacement. Leave unexpected SQL in the
// plan so that the deployer's normal refusal of DROP still applies.
export function deferDealIndex(sql) {
  return sql
    .replace(
      new RegExp(`^(?:-- DropIndex\\n)?DROP INDEX (?:"public"\\.)?"${previousDealIndex}";[ \\t]*$`, "gm"),
      "",
    )
    .replace(
      new RegExp(
        `^(?:-- CreateIndex\\n)?CREATE UNIQUE INDEX "${dealIndex}" ON (?:"public"\\.)?"pipeline_entries"\\("pipelineId", "contactId", "opportunityKey"\\);[ \\t]*$`,
        "gm",
      ),
      "",
    );
}

function matches(index, columns) {
  const keys = columns.map((name) => "'" + name + "'").join(", ");
  return `EXISTS (
    SELECT FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class ix ON ix.oid=i.indexrelid
    JOIN pg_catalog.pg_am am ON am.oid=ix.relam
    WHERE i.indrelid=target AND i.indexrelid=${index}
      AND i.indisvalid AND i.indisready AND i.indislive AND i.indisunique AND i.indimmediate
      AND NOT i.indisprimary AND NOT i.indisexclusion
      AND am.amname='btree' AND i.indpred IS NULL AND i.indexprs IS NULL
      AND i.indnatts=${columns.length} AND i.indnkeyatts=${columns.length}
      AND ARRAY(
        SELECT a.attname::text
        FROM unnest(i.indkey) WITH ORDINALITY AS k(num,pos)
        JOIN pg_catalog.pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.num
        JOIN pg_catalog.pg_opclass op ON op.oid=i.indclass[k.pos::int-1]
        WHERE a.attnotnull AND a.atttypid='text'::regtype
          AND op.opcdefault AND op.opcintype=a.atttypid
          AND i.indcollation[k.pos::int-1]=a.attcollation AND i.indoption[k.pos::int-1]=0
        ORDER BY k.pos
      ) = ARRAY[${keys}]::text[]
  )`;
}

function inspect(schema) {
  return `WITH objects AS (
    SELECT to_regclass(format('%I.pipeline_entries',${schema})) AS target,
      to_regclass(format('%I."${dealIndex}"',${schema})) AS replacement,
      to_regclass(format('%I."${previousDealIndex}"',${schema})) AS previous
  )
  SELECT ${matches("replacement", fields)} AS valid,
    previous IS NOT NULL AS legacy,
    ${matches("previous", fields.slice(0, 2))} AS original,
    EXISTS (
      SELECT FROM pg_catalog.pg_attribute a
      JOIN pg_catalog.pg_attrdef d ON d.adrelid=target AND d.adnum=a.attnum
      WHERE a.attrelid=target AND a.attname='opportunityKey'
        AND pg_catalog.pg_get_expr(d.adbin,d.adrelid) = '''primary''::text'
    ) AS import_default
  FROM objects`;
}

export const inspectDealIndex = inspect("$1::text");

export function finishDealIndex(stage = false) {
  return `-- Keep the old pair restriction until the purchase key is ready.
DO $deal_index$
DECLARE
  checked record;
BEGIN
  IF to_regclass(format('%I."${previousDealIndex}"',current_schema())) IS NOT NULL THEN
    -- Block concurrent DDL while verifying the index identities and swapping.
    PERFORM set_config('lock_timeout','3s',true);
    LOCK TABLE "pipeline_entries" IN SHARE UPDATE EXCLUSIVE MODE;
  END IF;
  FOR checked IN ${inspect("current_schema()")} LOOP
    IF NOT checked.valid OR NOT checked.import_default THEN
      RAISE EXCEPTION 'The opportunity key or legacy import default is unavailable. Keep the previous index.';
    END IF;
    IF checked.legacy THEN
      IF NOT checked.original THEN
        RAISE EXCEPTION 'Unexpected legacy opportunity index. Inspect it before proceeding.';
      END IF;
      ${stage ? "RAISE NOTICE 'Staged. The old pair restriction remains active.';" : `EXECUTE format('DROP INDEX %I.%I',current_schema(),'${previousDealIndex}');`}
    END IF;
  END LOOP;
END $deal_index$;`;
}
