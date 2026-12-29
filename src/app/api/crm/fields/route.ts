import { body, crm, params } from "@/lib/sales/records/http";
import { fields, createField } from "@/lib/sales/records/fields";

export function GET(req: Request) {
  return crm(req, "fields", async (c, { admin }) => {
    const q = params(req);
    return { admin, ...(await fields(c, q)) };
  });
}
export function POST(req: Request) {
  return crm(req, "create_field", async (c) => createField(c, await body(req)));
}
