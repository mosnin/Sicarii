import { Button } from "@/components/ui/button";
import { ADMETOS_LOGIN_PATH, safeRedirectPath, siteOrigin } from "@/lib/admetos/config";

function recovery(error: string | undefined, unavailable: boolean) {
  if (unavailable)
    return {
      title: "Sign-in unavailable",
      message:
        "This Scalar site needs a connection to Admetos Accounts. Ask your workspace admin to finish setup, then try again.",
      action: "Check again",
    };
  if (error === "admetos_workspace")
    return {
      title: "Choose your workspace",
      message:
        "The workspace in Admetos didn’t match the one you selected in Scalar. Choose the same organization in Accounts to continue.",
      action: "Choose in Admetos",
    };
  if (error === "admetos_linked")
    return {
      title: "Use your linked account",
      message:
        "This Scalar profile belongs to a different Admetos account. Use the original account or ask your workspace admin to verify the link.",
      action: "Continue with Admetos",
    };
  return {
    title: "Sign in to Scalar",
    message:
      "We couldn’t finish signing you in. Start again in Admetos Accounts. If this keeps happening, ask your admin to check access.",
    action: "Continue with Admetos",
  };
}

export function AdmetosSignIn({
  redirectUrl,
  error,
  unavailable = false,
}: {
  redirectUrl?: string;
  error?: string;
  unavailable?: boolean;
}) {
  const state = recovery(error, unavailable);
  const next = safeRedirectPath(redirectUrl, siteOrigin(), "");
  const params = new URLSearchParams();
  if (next) params.set("redirect_url", next);
  if (!unavailable && error === "admetos_workspace") params.set("switch", "1");
  const href = (unavailable ? "/sign-in" : ADMETOS_LOGIN_PATH) + (params.size ? "?" + params : "");
  return (
    <>
      <h1 className="text-xl font-semibold leading-snug text-balance text-foreground">{state.title}</h1>
      <p role="alert" className="mt-2 text-sm leading-relaxed text-fg-secondary">
        {state.message}
      </p>
      <div className="mt-5 grid gap-2">
        <Button asChild size="lg" className="w-full">
          <a href={href} referrerPolicy="no-referrer">
            {state.action}
          </a>
        </Button>
        <Button asChild variant="outline" size="lg" className="w-full">
          <a
            href={
              unavailable ? "https://docs.admetos.si/scalar/install" : "https://docs.admetos.si/scalar/access"
            }
            referrerPolicy="no-referrer"
          >
            {unavailable ? "Admin setup guide" : "Account help"}
          </a>
        </Button>
      </div>
    </>
  );
}
