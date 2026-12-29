// /welcome - the "Moment 1: The First Run" onboarding page.
// Shown to new users who have 0 entities and no productContext.
// Skippable via a quiet link; never shown twice once the first run completes.
//
// This is a server component that checks the redirect conditions, then
// renders the client component for the streaming UX.

import { redirect } from "next/navigation";
import { getDbUser } from "@/lib/server-user";
import { hasCompletedFirstRun } from "@/lib/welcome-orchestrator";
import { WelcomeClient } from "./welcome-client";

export const dynamic = "force-dynamic";

export default async function WelcomePage() {
  const user = await getDbUser();

  // Redirect to sign-in if not authenticated.
  if (!user) {
    redirect("/sign-in");
  }

  // Redirect to dashboard if the first run is already done.
  // The first run is for humans; a team workspace context has no interview.
  if (user.accountType === "workspace") {
    redirect("/dashboard");
  }

  const done = await hasCompletedFirstRun(user.id);
  if (done) {
    redirect("/dashboard");
  }

  return (
    <div className="relative overflow-hidden rounded-[8px]">
      {/* Brand ASCII backdrop, contained to the page panel and toned down so
          the onboarding panels stay crisp. */}
      <div className="relative z-10">
        <WelcomeClient firstName={user.firstName ?? undefined} />
      </div>
    </div>
  );
}
