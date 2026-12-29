import { body, crm } from "@/lib/sales/records/http";
import { listBooks, bookHistory, runHistory, saveBook, archiveBook } from "@/lib/sales/workbook/books";
import { preview, recordRun } from "@/lib/sales/workbook/evaluate";

import { planLookups, queueLookups } from "@/lib/sales/workbook/planning";

const actions = {
  plan: planLookups,
  queue: queueLookups,
  list: listBooks,
  versions: bookHistory,
  runs: runHistory,
  save: saveBook,
  archive: archiveBook,
  preview,
  capture: recordRun,
  apply: (c: Parameters<typeof recordRun>[0], q: unknown) => recordRun(c, q, true),
} as const;

export async function POST(req: Request, { params }: { params: Promise<{ action: string }> }) {
  const { action } = await params;
  if (!Object.hasOwn(actions, action))
    return Response.json(
      { error: "Unknown workbook operation." },
      { status: 404, headers: { "cache-control": "private, no-store" } },
    );
  const name = action as keyof typeof actions;
  return crm(req, `workbook_${name}`, async (c) => actions[name](c, await body(req)));
}
