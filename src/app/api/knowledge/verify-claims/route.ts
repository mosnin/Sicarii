import { verifyKnowledgeClaims } from "@/lib/knowledge-store";
import { setupRoute } from "@/lib/sales/setup-route";

export function POST(req: Request) {
  return setupRoute(req, "knowledge.verify", verifyKnowledgeClaims);
}
