import { body, crm } from "@/lib/sales/records/http";
import { records } from "@/lib/sales/records/query";
export function POST(req: Request) {
  return crm(req, "query", async (c) => {
    const data = await body(req);
    if (data.schemaVersion === 2) {
      const { columns, cursor, take, ids, ...query } = data;
      return records(c, { query, columns, cursor, take, ids });
    }
    return records(c, data);
  });
}
