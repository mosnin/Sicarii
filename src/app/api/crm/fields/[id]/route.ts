import { OpError } from "@/lib/op-error";
import { body, crm, params } from "@/lib/sales/records/http";
import { editField, fieldHistory } from "@/lib/sales/records/fields";

type Context = { params: Promise<{ id: string }> };
export function GET(req: Request, ctx: Context) {
  return crm(req, "definition", async (c) => {
    const q = params(req);
    const { id } = await ctx.params;
    if (q.before !== undefined) q.before = Number(q.before);
    return fieldHistory(c, { ...q, fieldId: id });
  });
}
async function input(req: Request, ctx: Context) {
  const { id } = await ctx.params;
  const data = await body(req);
  if (data.fieldId !== undefined && data.fieldId !== id) throw new OpError("Check the field ID.");
  return { ...data, fieldId: id };
}
export function PATCH(req: Request, ctx: Context) {
  return crm(req, "revise_field", async (c) => {
    const data = await input(req, ctx);
    return editField(c, data, "archived" in data ? "archive" : "revise");
  });
}
export function DELETE(req: Request, ctx: Context) {
  return crm(req, "archive_field", async (c) =>
    editField(c, { ...(await input(req, ctx)), archived: true }, "archive"),
  );
}
