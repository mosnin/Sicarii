import { createHash } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import { isSecretBoxConfigured, open } from "@/lib/outreach/secret-box";

export async function connection(tx: Pick<Prisma.TransactionClient, "user">, userId: string) {
  if (!isSecretBoxConfigured()) throw new OpError("Configure mailbox encryption first.", 409);
  const user = await tx.user.findUnique({ where: { id: userId }, select: { agentMailApiKey: true } });
  const value = user?.agentMailApiKey;
  if (!value) throw new OpError("Connect AgentMail under Settings, Connections.", 409);
  const key = (value.startsWith("v1:") ? open(value) : value).trim();
  if (!key) throw new OpError("Reconnect AgentMail under Settings, Connections.", 409);
  // A change of the encrypted workspace setting retires existing approvals.
  const tag = createHash("sha256")
    .update(userId + "|" + value)
    .digest("hex");
  return { key, tag };
}
