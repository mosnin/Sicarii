import { prisma } from "@/lib/prisma";
import { receiveGlovePhone } from "@/lib/admetos/glove-phone";
import { TRACEPARENT_HEADER, withTraceparent } from "@/lib/admetos/trace";

export const runtime = "nodejs";

export function POST(request: Request) {
  return withTraceparent(request.headers.get(TRACEPARENT_HEADER), () => receiveGlovePhone(prisma, request));
}
