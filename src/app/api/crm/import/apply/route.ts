import { body, crm } from "@/lib/sales/records/http";
import { importFields } from "@/lib/sales/records/import";
export function POST(req: Request) {
  return crm(req, "import", async (c) => importFields(c, await body(req)));
}
