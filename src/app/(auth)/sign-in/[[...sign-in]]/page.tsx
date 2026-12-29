import { redirect } from "next/navigation";
import { AdmetosSignIn } from "@/components/auth/admetos-sign-in";
import { ADMETOS_LOGIN_PATH, isAdmetosEnabled, safeRedirectPath, siteOrigin } from "@/lib/admetos/config";
import { getAuthContextOrNull } from "@/lib/auth-utils";

export const dynamic = "force-dynamic";
type SearchParams = Record<string, string | string[] | undefined>;

export default async function SignInPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const redirectUrl = typeof params.redirect_url === "string" ? params.redirect_url : undefined;
  if (!isAdmetosEnabled()) return <AdmetosSignIn redirectUrl={redirectUrl} unavailable />;
  // A failed switch can leave a valid previous session. Keep the person on
  // the recovery screen until they decide whether to try another workspace.
  if (params.error)
    return (
      <AdmetosSignIn
        redirectUrl={redirectUrl}
        error={typeof params.error === "string" ? params.error : "admetos"}
      />
    );
  const next = safeRedirectPath(redirectUrl, siteOrigin());
  if (await getAuthContextOrNull()) redirect(next);
  redirect(`${ADMETOS_LOGIN_PATH}?redirect_url=${encodeURIComponent(next)}`);
}
