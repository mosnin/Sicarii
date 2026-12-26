import { getDomain, listReceivedMessages, sendMessage, AgentMailError } from "@/lib/sales/agentmail-api";
import { openJson } from "@/lib/outreach/secret-box";
import { MaybeSentError, type MailProvider } from "./types";

type Box = { key: string; inbox: string };
export const agentMailProvider: MailProvider = {
  async send(box, msg) {
    const { key, inbox } = openJson<Box>(box.credentials);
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
    const { key } = openJson<Box>(box.credentials);
    const found = await getDomain(key, box.email.split("@")[1]);
    return { ok: found.status === "VERIFIED" && found.domain === box.email.split("@")[1] };
  },
  async fetchSince(box, cursor) {
    const { key, inbox } = openJson<Box>(box.credentials);
    const after = cursor ?? new Date(Date.now() - 14 * 86400000).toISOString();
    const incoming = await listReceivedMessages(key, inbox, { after, limit: 25 });
    const messages = incoming.map((m) => {
      if (!m.messageId || !m.timestamp || !Number.isFinite(Date.parse(m.timestamp)))
        throw new Error("Invalid AgentMail receipt");
      return {
        providerMessageId: m.messageId,
        threadId: m.threadId,
        inReplyTo: m.inReplyTo,
        from: m.from,
        to: m.to[0],
        subject: m.subject,
        text: m.text ?? "",
        headers: m.headers,
        receivedAt: new Date(m.timestamp),
        direction: "INBOUND" as const,
      };
    });
    return { messages, cursor: messages.at(-1)?.receivedAt.toISOString() ?? after };
  },
};
