import Link from "next/link";
import { redirect } from "next/navigation";
import { getAuthContextOrNull } from "@/lib/auth-utils";
import { ProductContextEditor } from "@/components/dashboard/product-context-editor";
import ui from "@/components/sales/setup.module.css";

export default async function ProductContextPage() {
  const ctx = await getAuthContextOrNull();
  if (!ctx) redirect("/sign-in");
  return (
    <div className={ui.page}>
      <header className={ui.bar}>
        <div>
          <h1>Original product notes</h1>
          <p>Background from onboarding and website training. These notes cannot approve a claim.</p>
        </div>
        <Link href="/knowledge">Open Knowledge</Link>
      </header>
      <div className={ui.split}>
        <ProductContextEditor
          initial={ctx.account.productContext ?? ""}
          admin={ctx.workspaceRole === "admin"}
        />
        <aside className={ui.aside}>
          <div className={ui.compact}>
            <h2>Using these notes</h2>
            <p>
              Describe who you help, what they buy and the problem you solve. Scalar can use this background
              to assess fit and suggest wording.
            </p>
            <p>
              Save your structured brief and dated evidence separately. Retraining from a website can replace
              these notes.
            </p>
            <Link href="/settings?tab=offer">Website training and offers</Link>
          </div>
        </aside>
      </div>
    </div>
  );
}
