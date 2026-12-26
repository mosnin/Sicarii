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
export function requireSameView(req: Request, accountId: string, actorId: string) {
  const marker = req.headers.get("x-scalar-view");
  if (marker !== null && marker !== workspaceMarker(accountId, actorId))
    throw new OpError("Your Admetos workspace changed. Reload Scalar before continuing.", 403);
}
