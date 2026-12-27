import { body, crm, params } from "@/lib/sales/records/http";
import { listViews, storeView, deleteView } from "@/lib/sales/records/views";
export function GET(req: Request) {
  return crm(req, "views", (c) => listViews(c, params(req)));
}
export function POST(req: Request) {
  return crm(req, "save_view", async (c) => storeView(c, await body(req)));
}
export function DELETE(req: Request) {
  return crm(req, "remove_view", async (c) => deleteView(c, await body(req)));
}
