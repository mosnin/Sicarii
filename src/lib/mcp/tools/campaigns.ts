// MCP tools for campaigns and writing (Card 0020). Agents may read, draft,
// enroll, unenroll and pause. They may NOT activate or resume a campaign,
// approve or send an email, save the offer, train from a site or add
// playbooks: those are human-session REST routes under /api/outreach/**.

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolDeclaration } from "@/lib/admetos/mcp-tools";
import { actorFrom, gated, run, userIdFrom, type McpExtra } from "@/lib/mcp/helpers";
import {
  campaignInput,
  createCampaign,
  enrollContacts,
  getCampaign,
  listCampaigns,
  MAX_ENROLL_PER_CALL,
  setCampaignStatus,
  unenrollContact,
} from "@/lib/outreach/campaign-operations";
import { writeEmailForContact } from "@/lib/outreach/writer";
import { lintEmail, WORD_CAPS, type EmailKind } from "@/lib/outreach/email-style";
import { previewEmail, suggestOffers } from "@/lib/outreach/offer";
import { getPlaybook, listPlaybooks } from "@/lib/outreach/playbooks";

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
const PAID = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } as const;

function caller(userId:string,extra:McpExtra){
  const actor=actorFrom(extra);
  if(!actor) throw new Error("Missing authenticated campaign actor.");
  return {userId,actor:"mcp:"+actor.id};
}

const KINDS = Object.keys(WORD_CAPS) as [EmailKind, ...EmailKind[]];

export function registerCampaignTools(server: McpServer): void {
  server.tool(
    "list_campaigns",
    "List outreach campaigns (newest first) with status, sequence settings and how many people are enrolled.",
    { includeArchived: z.boolean().optional() },
    READ,
    async ({ includeArchived }, extra) => run(() => listCampaigns(userIdFrom(extra), { includeArchived })),
  );

  server.tool(
    "get_campaign",
    "Get one campaign with its stats: enrolled, active, completed, stopped, written, waitingApproval, sent, replied, meetings, optedOut, bounced, noTip, writeFailed.",
    { id: z.string() },
    READ,
    async ({ id }, extra) => run(() => getCampaign(userIdFrom(extra), id)),
  );

  server.tool(
    "create_campaign",
    "Create an outreach campaign. It starts as DRAFT: a person activates it in the app. brief is the writer's angle for this campaign; sequenceLength is the number of emails (1-6); followUpDays are the days to wait before each follow-up.",
    campaignInput.shape,
    WRITE,
    async (args, extra) => gated(extra, "campaign-create", 20, (userId) => createCampaign(caller(userId,extra), args)),
  );

  server.tool(
    "enroll_contacts",
    `Enroll contacts in a campaign by id (up to ${MAX_ENROLL_PER_CALL}) and/or from the campaign's segment (fromSegment: true). Skips people with no or invalid email, suppressed addresses or domains, people already enrolled, and anyone beyond 2 active people per company. Returns enrolled and skipped with reasons.`,
    {
      campaignId: z.string(),
      contactIds: z.array(z.string().max(100)).max(MAX_ENROLL_PER_CALL).optional(),
      fromSegment: z.boolean().optional(),
    },
    WRITE,
    async ({ campaignId, contactIds, fromSegment }, extra) =>
      gated(extra, "campaign-enroll", 20, (userId) => enrollContacts(caller(userId,extra), campaignId, { contactIds, fromSegment })),
  );

  server.tool(
    "unenroll_contact",
    "Stop one contact's sequence in a campaign and cancel their drafts that have not been sent.",
    { campaignId: z.string(), contactId: z.string() },
    WRITE,
    async ({ campaignId, contactId }, extra) =>
      gated(extra, "campaign-write", 60, (userId) => unenrollContact(caller(userId,extra), campaignId, contactId)),
  );

  server.tool(
    "pause_campaign",
    "Pause an active campaign: no new drafts are written for it. Resuming needs a person in the app.",
    { id: z.string() },
    WRITE,
    async ({ id }, extra) => gated(extra, "campaign-write", 60, (userId) => setCampaignStatus(caller(userId,extra), id, "PAUSED")),
  );

  server.tool(
    "write_email",
    "Write a grounded first email (or, with campaignId, the next due step for an enrolled contact) into the Outbox as PENDING_APPROVAL. A person (or autopilot) approves it; this never sends. Refuses suppressed or invalid addresses; with no grounded finding to build on it writes nothing (no tip). Charges credits per draft.",
    {
      contactId: z.string(),
      campaignId: z.string().optional(),
      brief: z.string().max(4000).optional().describe("Angle for a one-off email (ignored with campaignId; the campaign's brief is used)"),
    },
    PAID,
    async ({ contactId, campaignId, brief }, extra) =>
      gated(extra, "write-email", 20, (userId) =>
        writeEmailForContact(userId, contactId, { campaignId, brief, caller:caller(userId,extra),createdBy:actorFrom(extra)!.id }),
      ),
  );

  server.tool(
    "lint_email",
    "Check an email against Scalar's style rules (no dashes, no exclamation marks, no markdown, no stock phrases, word cap per kind, at most one question, opening not about the sender). Returns the violations; empty means it passes. Free.",
    {
      subject: z.string().max(500),
      body: z.string().max(20000),
      kind: z.enum(KINDS).optional().describe("first (60 words), follow_up (50), breakup (30), reply (120), lead_answer (120); default first"),
    },
    READ,
    async ({ subject, body, kind }, extra) =>
      run(async () => {
        userIdFrom(extra);
        const violations = lintEmail({ subject, body }, kind ?? "first");
        return { passes: violations.length === 0, violations };
      }),
  );

  server.tool(
    "suggest_offers",
    "Suggest 4 offers (what the first email asks for: get_reply, book_call or start_trial) from the user's product context. Saving one is done by a person in the app. Charges credits.",
    {},
    PAID,
    async (_args, extra) => gated(extra, "offer-suggest", 6, (userId) => suggestOffers(userId)),
  );

  server.tool(
    "preview_email",
    "Write a sample first email for an offer without saving anything. offer is { goal, text, bookingMethod?, bookingUrl? }; omit it to use the saved offer. contactId picks the prospect; omitted, a recent real contact is used. Charges credits.",
    {
      offer: z
        .object({
          goal: z.enum(["book_call", "start_trial", "get_reply"]),
          text: z.string().max(600),
          bookingMethod: z.enum(["link", "propose_times"]).optional(),
          bookingUrl: z.string().max(500).optional(),
        })
        .optional(),
      contactId: z.string().optional(),
    },
    PAID,
    async ({ offer, contactId }, extra) => gated(extra, "offer-preview", 10, (userId) => previewEmail(userId, offer ?? null, contactId)),
  );

  server.tool(
    "list_playbooks",
    "List the sales playbooks (cold email frameworks, signal openers, follow-up and breakup, objection handling, qualification, offer design, account navigation, selling to startups), the user's own first. Read one with get_playbook.",
    {},
    READ,
    async (_args, extra) => run(() => listPlaybooks(userIdFrom(extra))),
  );

  server.tool(
    "get_playbook",
    "Get one sales playbook by id, with its full text.",
    { id: z.string().max(80) },
    READ,
    async ({ id }, extra) => run(() => getPlaybook(userIdFrom(extra), id)),
  );
}

export const CAMPAIGNS_TOOL_DECLARATIONS: ToolDeclaration[] = [
  { name: "list_campaigns", effect: "read" },
  { name: "get_campaign", effect: "read" },
  { name: "lint_email", effect: "read" },
  { name: "list_playbooks", effect: "read" },
  { name: "get_playbook", effect: "read" },
  { name: "create_campaign", effect: "write" },
  { name: "enroll_contacts", effect: "write" },
  { name: "unenroll_contact", effect: "write" },
  { name: "pause_campaign", effect: "write" },
  { name: "write_email", effect: "external" },
  { name: "suggest_offers", effect: "external" },
  { name: "preview_email", effect: "external" },
];
