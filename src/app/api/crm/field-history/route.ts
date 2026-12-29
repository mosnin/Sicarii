import { crm, params } from "@/lib/sales/records/http";
import { cellHistory } from "@/lib/sales/records/values";
export function GET(req: Request) {
  return crm(req, "history", (c) => {
    const q = params(req);
    if (q.before !== undefined) q.before = Number(q.before);
    return cellHistory(c, q);
  });
}
