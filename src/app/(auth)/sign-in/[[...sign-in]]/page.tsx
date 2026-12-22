import { SignIn } from "@clerk/nextjs";
import { redirect } from "next/navigation";
import { AdmetosSignIn } from "@/components/auth/admetos-sign-in";
import { ADMETOS_LOGIN_PATH, isAdmetosEnabled, safeRedirectPath, siteOrigin } from "@/lib/admetos/config";
import { getAuthContextOrNull } from "@/lib/auth-utils";
import { clerkAppearance } from "@/lib/clerk-appearance";

// Which sign-in is on is decided by runtime env, so never prerender this page.
export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  if (isAdmetosEnabled()) {
    const params = await searchParams;
    const redirectUrl = one(params.redirect_url);
    // Already signed in: go where the person was headed.
    if (await getAuthContextOrNull()) redirect(safeRedirectPath(redirectUrl, siteOrigin()));
    if (!params.error) {
      const next = safeRedirectPath(redirectUrl, siteOrigin());
      redirect(`${ADMETOS_LOGIN_PATH}?redirect_url=${encodeURIComponent(next)}`);
    }
    return <AdmetosSignIn redirectUrl={redirectUrl} error={one(params.error)} />;
  }

  return (
    <div className="w-full min-w-0">
      <SignIn
        forceRedirectUrl="/api/auth/signed-in"
        signUpUrl="/sign-up"
        appearance={clerkAppearance}
      />
    </div>
  );
}
