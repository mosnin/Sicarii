// MCP tools for the send engine. Agents may read, draft into the Outbox, run
// the checks on a draft, and stop all sending. They can never approve, send,
// resume, turn on autopilot or change settings: those are REST routes behind
// a signed-in human (src/app/api/outreach/**).

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ToolDeclaration } from "@/lib/admetos/mcp-tools";
import { actorFrom, gated, run, userIdFrom } from "@/lib/mcp/helpers";
import { listMailboxes, sendingStatus } from "@/lib/outreach/mailbox-operations";
import { getOutboundEmail, listOutbox, queueOutboundEmail, reviewDraft } from "@/lib/outreach/outbox-operations";
import { getOutreachSettings, updateOutreachSettings } from "@/lib/outreach/settings";
import { checkDomain } from "@/lib/outreach/deliverability";

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

const STATUSES = ["PENDING_APPROVAL", "APPROVED", "HELD", "SENDING", "SENT", "MAYBE_SENT", "FAILED", "CANCELLED", "REJECTED"] as const;

export function registerSendingTools(server: McpServer): void {
  server.tool(
    "list_mailboxes",
    "List the connected sending inboxes: address, provider, status (and why it is paused or failing), today's sends and today's cap (warmup applied). Never returns credentials.",
    {},
    READ,
    async (_args, extra) => run(() => listMailboxes(userIdFrom(extra))),
  );

  server.tool(
    "sending_status",
    "Whether Scalar can send right now: paused (and why), autopilot on/off, sends today vs the global and per-inbox caps, office hours, and how many emails wait in the Outbox by status.",
    {},
    READ,
    async (_args, extra) => run(() => sendingStatus(userIdFrom(extra))),
  );

  server.tool(
    "pause_sending",
    "Stop ALL outgoing email for this account at once (the kill switch). Agents may pause; only a human can resume, from the app. Use it when something looks wrong: a bad batch, complaints, a bounce spike.",
    { reason: z.string().trim().min(3).max(300).describe("Why sending is being stopped, shown to the founder") },
    { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async ({ reason }, extra) =>
      gated(extra, "pause-sending", 10, async (userId) => {
        const who = actorFrom(extra)?.label ?? "an agent";
        const current = await getOutreachSettings(userId);
        if (current.sendingPaused) return { paused: true, reason: current.sendingPausedReason, alreadyPaused: true };
        const s = await updateOutreachSettings(userId, { sendingPaused: true, sendingPausedAt: new Date(), sendingPausedReason: `Paused by ${who}: ${reason}` });
        return { paused: s.sendingPaused, reason: s.sendingPausedReason, note: "A human must resume sending in the app." };
      }),
  );

  server.tool(
    "list_outbox",
    "List emails in the Outbox (oldest waiting first) with the contact, why they were picked, and any hold reasons. Filter by status; defaults to everything.",
    {
      status: z.array(z.enum(STATUSES)).max(9).optional().describe("Statuses to include, e.g. [\"PENDING_APPROVAL\", \"HELD\"]"),
      limit: z.number().int().min(1).max(200).optional(),
    },
    READ,
    async ({ status, limit }, extra) => run(() => listOutbox(userIdFrom(extra), { status, limit })),
  );

  server.tool(
    "get_outbound_email",
    "Get one Outbox email by id: full text, status, hold reasons, who approved it, and when it was sent.",
    { id: z.string().max(64) },
    READ,
    async ({ id }, extra) => run(() => getOutboundEmail(userIdFrom(extra), id)),
  );

  server.tool(
    "queue_email",
    "Draft an email to one contact into the Outbox, waiting for approval. It is NEVER sent by this call: a human approves it in the app (or autopilot does, for kind COLD, after the gate and review). Plain text only, one link at most, no placeholders. Returns the gate's verdict so you can fix problems now.",
    {
      contactId: z.string().max(64),
      subject: z.string().trim().min(1).max(200),
      body: z.string().trim().min(1).max(5000),
      kind: z.enum(["MANUAL", "COLD"]).optional().describe("MANUAL (default) always needs a human; COLD may go out on autopilot"),
      campaignId: z.string().max(64).optional(),
      whyPicked: z.string().max(2000).optional().describe("Grounded facts on why this person, shown to the approver"),
    },
    { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async (args, extra) =>
      gated(extra, "queue-email", 60, (userId) =>
        queueOutboundEmail(userId, { ...args, createdBy: actorFrom(extra)?.id ?? "agent" }),
      ),
  );

  server.tool(
    "review_email",
    "Run the pre-send gate and the autopilot review on draft text for a contact, without saving anything. Returns every problem (placeholders, banned phrases, length, links, HTML, address status, foreign links or phones, money asks).",
    {
      contactId: z.string().max(64),
      subject: z.string().max(500),
      body: z.string().max(20000),
      kind: z.enum(["COLD", "FOLLOW_UP", "BREAKUP", "REPLY", "LEAD_ANSWER", "MANUAL"]).optional(),
    },
    READ,
    async (args, extra) => run(() => reviewDraft(userIdFrom(extra), args)),
  );

  server.tool(
    "check_domain",
    "Check whether a sending domain is ready for cold email: MX, SPF, DMARC, DKIM (common selectors), domain age and the recent bounce rate. Returns READY or NOT READY with reasons. Looks up public DNS and RDAP.",
    { domain: z.string().max(253) },
    { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    async ({ domain }, extra) => gated(extra, "check-domain", 10, (userId) => checkDomain(userId, domain)),
  );
}

export const SENDING_TOOL_DECLARATIONS: ToolDeclaration[] = [
  { name: "list_mailboxes", effect: "read" },
  { name: "sending_status", effect: "read" },
  { name: "pause_sending", effect: "write" },
  { name: "list_outbox", effect: "read" },
  { name: "get_outbound_email", effect: "read" },
  { name: "queue_email", effect: "write" },
  { name: "review_email", effect: "read" },
  { name: "check_domain", effect: "external" },
];
