import { Button } from "@/components/ui/button";
import { ADMETOS_LOGIN_PATH } from "@/lib/admetos/config";

const ERRORS: Record<string, string> = {
  admetos_linked: "This Scalar account is linked to a different Admetos account.",
  admetos: "Sign-in did not complete. Try again.",
};

/**
 * The whole sign-in surface when Sign in with Admetos is on: one action. The
 * same card frame as the Clerk form it replaces.
 */
export function AdmetosSignIn({ redirectUrl, error }: { redirectUrl?: string; error?: string }) {
  const href = redirectUrl
    ? `${ADMETOS_LOGIN_PATH}?redirect_url=${encodeURIComponent(redirectUrl)}`
    : ADMETOS_LOGIN_PATH;
  const message = error ? (ERRORS[error] ?? ERRORS.admetos) : null;
  return (
    <div className="w-full min-w-0 overflow-hidden rounded-[8px] border border-border bg-card p-4 sm:p-6">
      {message && (
        <p role="alert" className="mb-3 text-center text-sm text-destructive">
          {message}
        </p>
      )}
      <Button asChild size="lg" className="w-full">
        {/* A plain link: the login route answers with a redirect to Admetos. */}
        <a href={href}>Continue with Admetos</a>
      </Button>
    </div>
  );
}
