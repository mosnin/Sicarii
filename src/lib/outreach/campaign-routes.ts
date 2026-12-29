import type { z } from "zod";
import { observed } from "@/lib/admetos/observability";
import { requireSameView } from "@/lib/admetos/scope";
import { OpError } from "@/lib/op-error";
import { cappedRequest } from "@/lib/rate-limit";
import type { Caller } from "./campaign-access";
import { humanRoute } from "./send-routes";

type Operation = "read" | "create" | "edit" | "archive" | "enroll" | "remove" | "retry" | "write";
export async function campaignRoute(req: Request, operation: Operation, fn: (c: Caller) => Promise<unknown>) {
  const action = "scalar.campaign." + operation;
  const read = operation === "read";
  const [bucket, limit]: [string, number] = read
    ? ["campaigns-read", 120]
    : operation === "write"
      ? ["outreach-write", 20]
      : operation === "enroll"
        ? ["campaigns-enroll", 20]
        : ["campaigns-write", operation === "retry" ? 10 : 30];
  const result = await observed(
    action,
    () =>
      humanRoute(action, bucket, limit, async ({ userId, actorId }) => {
        requireSameView(req, userId, actorId);
        if (!read && !req.headers.has("x-scalar-view"))
          throw new OpError("Reload to confirm the current campaign workspace.", 428);
        return fn({ userId, actor: "human:" + actorId });
      }),
    req.headers.get("traceparent"),
    2,
  );
  result.headers.set("Cache-Control", "private, no-store");
  return result;
}

export async function campaignBody<T extends z.ZodType>(req: Request, schema: T): Promise<z.infer<T>> {
  if (req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
    throw new OpError("JSON required.", 415);
  const body = await cappedRequest(req, 64 * 1024);
  if (!body) throw new OpError("Keep campaign changes within 64 KB.", 413);
  const parsed = schema.safeParse(await body.json().catch(() => null));
  if (!parsed.success) throw new OpError("Check the campaign fields and revision.");
  return parsed.data;
}
