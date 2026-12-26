import { createHash } from "node:crypto";
import { OpError } from "@/lib/op-error";

// A stale tab can carry the cookie for a new workspace. The marker binds
// requests to what is on screen. It is never a credential or a tenant selector.
export function workspaceMarker(accountId: string, actorId: string) {
  return createHash("sha256")
    .update(JSON.stringify(["scalar", accountId, actorId]))
    .digest("base64url")
    .slice(0, 24);
}
export const CHANGED_WORKSPACE = "Your Admetos workspace changed. Reload Scalar before continuing.";

export function matchesView(headers: Pick<Headers, "get">, accountId: string, actorId: string) {
  const marker = headers.get("x-scalar-view");
  return marker === null || marker === workspaceMarker(accountId, actorId);
}

export function requireSameView(req: Request, accountId: string, actorId: string) {
  if (!matchesView(req.headers, accountId, actorId)) throw new OpError(CHANGED_WORKSPACE, 403);
}
