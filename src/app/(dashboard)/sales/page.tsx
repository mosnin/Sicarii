import { redirect } from "next/navigation";
import { getAuthContextOrNull } from "@/lib/auth-utils";
import { SalesDesk } from "./sales-desk";

export default async function Page() {
  const ctx = await getAuthContextOrNull();
  if (!ctx) redirect("/sign-in");
  return <SalesDesk preferenceKey={"sales:" + ctx.account.id + ":" + ctx.actor.id} />;
}
