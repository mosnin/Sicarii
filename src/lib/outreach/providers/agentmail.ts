import addressparser from "nodemailer/lib/addressparser";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { connection } from "@/lib/sales/agentmail-account";
import { listReceivedMessages, sendMessage, AgentMailError } from "@/lib/sales/agentmail-api";
import { resolveAgentMail, authorizeAgentMail } from "./agentmail-policy";
import { MaybeSentError, type MailProvider } from "./types";

const windowSchema = z.object({
  after: z.string().datetime(),
  before: z.string().datetime(),
  page: z.string().min(1).max(4096),
});
function readWindow(cursor: string | null) {
  if (cursor?.startsWith("{")) return windowSchema.parse(JSON.parse(cursor));
  // Older cursors store the last message time. Include that second on upgrade.
  const start = cursor ? Date.parse(cursor) - 1000 : Date.now() - 14 * 86400000;
  return { after: new Date(start).toISOString(), before: new Date().toISOString(), page: undefined };
}
function singleAddress(raw: string) {
  const list = addressparser(raw);
  if (list.length !== 1 || !("address" in list[0])) return "";
  const addr = list[0].address?.trim().toLowerCase() ?? "";
  return /^[^\s<>@,]+@[^\s<>@,]+$/.test(addr) ? addr : "";
}

export const agentMailProvider: MailProvider = {
  async send(box, msg) {
    const { key, inbox, tag } = await resolveAgentMail(box);
    await authorizeAgentMail(box, msg, tag);
    try {
      // Always keep the reviewed recipient. A reply endpoint could choose a different Reply-To.
      const receipt = await sendMessage(key, inbox, {
        to: [msg.to],
        subject: msg.subject,
        text: msg.text,
        headers: {
          ...msg.headers,
          ...(msg.inReplyTo ? { "In-Reply-To": msg.inReplyTo, References: msg.inReplyTo } : {}),
        },
      });
      if (!receipt.messageId) throw new Error("No receipt");
      return { providerMessageId: receipt.messageId, threadId: receipt.threadId };
    } catch (e) {
      if (e instanceof AgentMailError && e.status >= 400 && e.status < 500 && e.status !== 408) throw e;
      throw new MaybeSentError("AgentMail receipt unavailable. Check sent mail.");
    }
  },
  async verify(box) {
    await resolveAgentMail(box);
    return { ok: true };
  },
  async fetchSince(box, cursor) {
    const { key, inbox, tag } = await resolveAgentMail(box, true);
    const range = readWindow(cursor);
    let result;
    try {
      result = await listReceivedMessages(key, inbox, range);
    } catch (error) {
      if (!range.page || !(error instanceof AgentMailError) || ![400, 410].includes(error.status))
        throw error;
      // Resume an expired cursor by replaying the same bounded window.
      result = await listReceivedMessages(key, inbox, { ...range, page: undefined });
    }
    if ((await connection(prisma, box.userId)).tag !== tag) throw new Error("AgentMail changed during sync.");
    const messages = result.messages.map((m) => {
      const from = singleAddress(m.from);
      const verified =
        !!from &&
        !!m.dmarcDomain &&
        m.dmarcDomain === from.split("@")[1] &&
        !m.labels.some((label) => ["spam", "blocked", "unauthenticated", "sent"].includes(label));
      return {
        providerMessageId: m.messageId,
        threadId: m.threadId,
        inReplyTo: m.inReplyTo,
        from: from || m.from,
        to: m.to.map(singleAddress).find((addr) => addr === box.email) ?? null,
        subject: m.subject,
        text: m.text ?? "",
        headers: m.headers,
        senderDomainVerified: verified,
        receivedAt: new Date(m.timestamp!),
        direction: "INBOUND" as const,
      };
    });
    // Revisit the final minute to catch delayed indexing. The store deduplicates.
    const next = result.page
      ? JSON.stringify({ ...range, page: result.page })
      : new Date(Date.parse(range.before) - 60_000).toISOString();
    return { messages, cursor: next, more:!!result.page, reset:!cursor,
      through:new Date(Date.parse(range.before)-60_000) };
  },
};
