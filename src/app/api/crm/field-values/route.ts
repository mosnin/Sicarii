import { body, crm, params } from "@/lib/sales/records/http";
import { projectCells, setFields } from "@/lib/sales/records/values";
import { parse } from "@/lib/sales/records/access";
import { singleChange } from "@/lib/sales/records/contract";
export function GET(req: Request) {
  return crm(req, "values", async (c) => projectCells(c, params(req)));
}
export function POST(req: Request) {
  return crm(req, "set", async (c) => {
    const data = await body(req);
    if ("changes" in data) return setFields(c, data);
    const { schemaVersion, requestKey, ...cell } = parse(singleChange, data);
    return setFields(c, { schemaVersion, requestKey, changes: [cell] });
  });
}
