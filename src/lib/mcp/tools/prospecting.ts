// Prospecting MCP tools (Card 0020, gap rows 33 to 44): email verification and
// free pattern guessing, team-page people, the free website profile and its
// signals, cohorts, fit score, CSV import, compliance guidance and discovery
// estimates. Every body calls the ops layer in src/lib/prospecting.
//
// Confirming which signals to collect is HUMAN ONLY (REST
// /api/prospecting/signals/confirm behind a signed-in session): there is
// deliberately no confirm_signals tool here.

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ToolDeclaration } from "@/lib/admetos/mcp-tools";
import { gated } from "@/lib/mcp/helpers";
import { verifyEmail } from "@/lib/prospecting/email-status";
import { findTeam, guessEmail } from "@/lib/prospecting/people";
import { profileEntity } from "@/lib/prospecting/profile";
import { getEntitySignals, getSignalsOverview } from "@/lib/prospecting/signal-store";
import { buildCohort, saveCohortAsSegment, toCohortQuery } from "@/lib/prospecting/cohort";
import { recomputeFit } from "@/lib/prospecting/fit-score";
import { importContacts } from "@/lib/prospecting/import";
import { complianceVerdict } from "@/lib/prospecting/compliance";
import { estimateDiscovery } from "@/lib/prospecting/estimate";
import { MAX_IMPORT_ROWS } from "@/lib/prospecting/csv-parse";

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
const EXTERNAL = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } as const;

const cohortShape = {
  must: z.array(z.string().max(40)).max(20).optional().describe("Signal codes the company must carry now, e.g. RUNNING_GOOGLE_ADS"),
  exclude: z.array(z.string().max(40)).max(20).optional().describe("Signal codes the company must NOT carry"),
  range: z.array(z.string().max(60)).max(10).optional().describe('Numeric filters "CODE:min:max", e.g. "OPEN_ROLES:3:" or "SERP_RANK:11:30"'),
  minFit: z.number().min(0).max(100).optional().describe("Minimum fit score"),
};

const row = z.object({
  name: z.string().max(200).optional(),
  email: z.string().max(320).optional(),
  company: z.string().max(200).optional(),
  title: z.string().max(200).optional(),
  website: z.string().max(500).optional(),
  linkedin: z.string().max(500).optional(),
  phone: z.string().max(60).optional(),
});

export function registerProspectingTools(server: McpServer): void {
  server.tool(
    "verify_email",
    "Check whether a contact's email (or its stored guess, if it has no email) is a real mailbox, using Bouncer. Sets emailStatus to verified, risky (catch-all) or invalid; a verified guess is promoted to the contact's email. Costs credits only on a definite answer.",
    { contactId: z.string() },
    EXTERNAL,
    async ({ contactId }, extra) => gated(extra, "verify_email", 30, (userId) => verifyEmail(userId, contactId)),
  );

  server.tool(
    "guess_email",
    "Guess a contact's address from the address format learned from their company's own website (run find_team on the company first). Refuses when another person at the company would have the same address. The guess is stored separately with emailStatus 'guess' and is never sent to until verify_email confirms it. Free.",
    { contactId: z.string() },
    WRITE,
    async ({ contactId }, extra) => gated(extra, "guess_email", 60, (userId) => guessEmail(userId, contactId)),
  );

  server.tool(
    "find_team",
    "Read a company's own team/about/leadership pages (same domain only), list the people named there, learn the company's email address format, and add up to two decision makers (owner, founder, CEO and similar, or your titles) as contacts. Falls back to a published info@/hello@ inbox. Never adds a person who isn't named on the company's own site. Free.",
    { entityId: z.string(), titles: z.array(z.string().max(60)).max(30).optional().describe("Decision-maker titles to look for; defaults to owners, founders and senior leaders") },
    EXTERNAL,
    async ({ entityId, titles }, extra) => gated(extra, "find_team", 10, (userId) => findTeam(userId, entityId, { titles })),
  );

  server.tool(
    "profile_entity",
    "Run the free website profile on a company: homepage, robots.txt, sitemap.xml and any public job board it links to. Records only the signals the account owner confirmed (ads, tech stack, schema markup, booking, AI crawler blocks, web agency, funding, hiring). Re-profiles at most every 90 days unless force is set. Free.",
    { entityId: z.string(), force: z.boolean().optional(), hiringTitles: z.array(z.string().max(60)).max(30).optional() },
    EXTERNAL,
    async ({ entityId, force, hiringTitles }, extra) => gated(extra, "profile_entity", 10, (userId) => profileEntity(userId, entityId, { force, hiringTitles })),
  );

  server.tool(
    "list_prospecting_signals",
    "List the website signal catalog (code, label, description, free or paid), which signals the account owner confirmed for collection, and how many companies carry each one now.",
    {},
    READ,
    async (_args, extra) => gated(extra, "list_prospecting_signals", 60, (userId) => getSignalsOverview(userId)),
  );

  server.tool(
    "get_entity_signals",
    "The website signals a company carries now (newest observation per signal), plus signals that were seen before and have since gone.",
    { entityId: z.string() },
    READ,
    async ({ entityId }, extra) => gated(extra, "get_entity_signals", 120, (userId) => getEntitySignals(userId, entityId)),
  );

  server.tool(
    "build_cohort",
    "Find companies by the signals they carry now: required codes, excluded codes and numeric ranges, best fit first. Paged.",
    { ...cohortShape, page: z.number().int().min(1).optional(), pageSize: z.number().int().min(1).max(200).optional() },
    READ,
    async (args, extra) => gated(extra, "build_cohort", 60, (userId) => buildCohort(userId, toCohortQuery(args))),
  );

  server.tool(
    "save_cohort_as_segment",
    "Save the contacts of every company in a cohort as a new segment (for a campaign or pipeline).",
    { name: z.string().min(1).max(200), goal: z.string().max(2000).optional(), ...cohortShape },
    WRITE,
    async ({ name, goal, ...filters }, extra) => gated(extra, "save_cohort_as_segment", 10, (userId) => saveCohortAsSegment(userId, toCohortQuery(filters), { name, goal })),
  );

  server.tool(
    "fit_score",
    "Recompute a company's deterministic 0 to 100 fit score and return the reasons behind every point (ICP match, decision maker, email status, hiring, confirmed signals).",
    { entityId: z.string() },
    WRITE,
    async ({ entityId }, extra) => gated(extra, "fit_score", 60, (userId) => recomputeFit(userId, entityId)),
  );

  server.tool(
    "import_contacts",
    `Import contacts from CSV text (header row with name,email,company,title,website,linkedin,phone) or from rows. Dedupes by email, links companies by domain, skips addresses on the never-email list, and never sends anything. Max ${MAX_IMPORT_ROWS} rows.`,
    { csv: z.string().max(5_000_000).optional(), rows: z.array(row).max(MAX_IMPORT_ROWS).optional() },
    WRITE,
    async ({ csv, rows }, extra) => gated(extra, "import_contacts", 5, (userId) => importContacts(userId, { csv, rows })),
  );

  server.tool(
    "compliance_check",
    "Whether a contact may be cold emailed from the account's sender country: ok_to_email, consent_needed, blocked or unknown, with the reason. Guidance, not legal advice.",
    { contactId: z.string() },
    READ,
    async ({ contactId }, extra) => gated(extra, "compliance_check", 120, (userId) => complianceVerdict(userId, contactId)),
  );

  server.tool(
    "estimate_discovery",
    "Estimate the worst-case credit cost of a discovery run before starting it (searches, enrichment, verification). Spends nothing.",
    {
      kind: z.enum(["find_companies", "maps_leads", "swarm"]),
      count: z.number().int().min(1).max(25).optional(),
      angles: z.number().int().min(1).max(12).optional(),
      contactsPerCompany: z.number().int().min(0).max(2).optional(),
      enrich: z.array(z.enum(["email", "phone", "linkedin"])).optional(),
      verify: z.boolean().optional(),
    },
    READ,
    async (args, extra) => gated(extra, "estimate_discovery", 120, (userId) => estimateDiscovery(userId, args)),
  );
}

export const PROSPECTING_TOOL_DECLARATIONS: ToolDeclaration[] = [
  { name: "verify_email", effect: "external" },
  { name: "guess_email", effect: "write" },
  { name: "find_team", effect: "external" },
  { name: "profile_entity", effect: "external" },
  { name: "list_prospecting_signals", effect: "read" },
  { name: "get_entity_signals", effect: "read" },
  { name: "build_cohort", effect: "read" },
  { name: "save_cohort_as_segment", effect: "write" },
  { name: "fit_score", effect: "write" },
  { name: "import_contacts", effect: "write" },
  { name: "compliance_check", effect: "read" },
  { name: "estimate_discovery", effect: "read" },
];
