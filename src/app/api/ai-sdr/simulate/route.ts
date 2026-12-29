import { modelCapacity } from "@/lib/ai-sdr-store";
import { setupRoute } from "@/lib/sales/setup-route";
export function POST(req: Request) {
  return setupRoute(req, "sdr.simulate", modelCapacity);
}
