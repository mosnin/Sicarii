// Execute one intent monitor: pull results, optionally auto-add to the CRM, and
// always record a MonitorRun for history. Shared by Inngest (scheduled) and the
// "Run now" endpoint.

import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { exaIntentSearch } from "@/lib/exa";
import { extractAndAddToCrm, type CreatedItem } from "@/lib/radar-extract";
import { withCredits } from "@/lib/credits";

export interface RunItem { title: string; url: string; summary?: string }
export type { CreatedItem };

export async function runIntentMonitorOnce(monitor: {
  id: string;
  userId: string;
  query: string;
  autoAdd: boolean;
},requestKey?:string): Promise<{ found: number; added: number; runId: string; created: CreatedItem[] }> {
  return withCredits(monitor.userId,"monitor_run",async pay=>{
  const results = await exaIntentSearch(monitor.query, {
    numResults: 10,
    includeHighlights: true,
    includeSummary: true,
  });

  const items: RunItem[] = results
    .filter((r) => r.url)
    .map((r) => ({
      title: r.title ?? "",
      url: r.url,
      summary: r.summary ?? ((r.highlights ?? []).join(" ") || undefined),
    }));

  let added = 0;
  let created: CreatedItem[] = [];

  // Auto-add extracts the real companies/people mentioned in the results (same
  // path as the manual "Add to CRM" button), deduped, rather than dumping the
  // articles/publishers themselves as entities.
  if (monitor.autoAdd) {
    const result = await extractAndAddToCrm(monitor.userId, items);
    added = result.entitiesAdded + result.contactsAdded;
    created = result.created;
  }

  const run = await prisma.monitorRun.create({
    data: {
      userId: monitor.userId,
      monitorId: monitor.id,
      items: items as unknown as Prisma.InputJsonValue,
      found: items.length,
      added,
      addedToCrm: monitor.autoAdd,
    },
  });

  if(items.length)await pay({ref:monitor.id});
  return { found: items.length, added, runId: run.id, created };
  },{requestKey});
}
