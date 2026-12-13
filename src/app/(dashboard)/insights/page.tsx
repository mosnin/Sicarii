import { redirect } from "next/navigation";

import { InsightsView, type InsightItem } from "@/components/dashboard/insights-view";
import { getDbUser } from "@/lib/server-user";
import { insightsFor } from "@/lib/panels/operations";

export default async function InsightsPage() {
  const user = await getDbUser();
  if (!user) redirect("/sign-in");
  const { builtIn, saved } = await insightsFor(user.id);
  return <InsightsView builtIn={builtIn satisfies InsightItem[]} saved={saved satisfies InsightItem[]} />;
}
