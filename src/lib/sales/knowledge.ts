import type { z } from "zod";
import type { Caller } from "./work";
import { sourceInput as source } from "@/lib/knowledge";
import { activeProof, readAccess, saveLegacyProof } from "@/lib/knowledge-store";
import { databaseNow } from "./work-dispatch";
import { readSnapshot } from "./snapshot";

export { source };
export function approved(c: Caller) {
  return readSnapshot(async (tx) => {
    await readAccess(tx, c);
    const current = await activeProof(tx, c.userId, await databaseNow(tx));
    return current.map(({ id, statement, url, expiresAt }) => ({ id, statement, url, expiresAt }));
  });
}

export async function publish(c: Caller, input: z.infer<typeof source>) {
  const result = await saveLegacyProof(c, { action: "publish", source: source.parse(input) });
  return { id: result.sourceId };
}
export async function revoke(c: Caller, id: string) {
  await saveLegacyProof(c, { action: "revoke", id });
  return { count: 1 };
}
