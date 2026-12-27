import { body, crm } from "@/lib/sales/records/http";
import { preview } from "@/lib/sales/records/import";
export function POST(req: Request) {
  return crm(req, "preview", async (c) => preview(c, await body(req)));
}
