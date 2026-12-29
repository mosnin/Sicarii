import { prisma } from "@/lib/prisma";
import { receiveGlovePhone } from "@/lib/admetos/glove-phone";
import { TRACEPARENT_HEADER } from "@/lib/admetos/trace";
import { observed } from "@/lib/admetos/observability";

export const runtime = "nodejs";

export function POST(request: Request) {
  return observed(
    "scalar.events.glove",
    () => receiveGlovePhone(prisma, request),
    request.headers.get(TRACEPARENT_HEADER),
    5,
  );
}
