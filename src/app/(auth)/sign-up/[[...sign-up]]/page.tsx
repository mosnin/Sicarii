import { redirect } from "next/navigation";
import { SignUpForm } from "@/components/auth/sign-up-form";
import { isAdmetosEnabled } from "@/lib/admetos/config";

// Which sign-in is on is decided by runtime env, so never prerender this page.
export const dynamic = "force-dynamic";

export default function SignUpPage() {
  // With Admetos on, accounts are created by signing in with Admetos.
  if (isAdmetosEnabled()) redirect("/sign-in");
  return <SignUpForm />;
}
