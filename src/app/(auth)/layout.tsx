import type { Metadata } from "next";
import Link from "next/link";
import { LogoMark } from "@/components/brand/logo-mark";

export const metadata: Metadata = {
  title: "Sign in to Scalar",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main id="main-content" className="app-shell grid min-h-svh place-items-center bg-surface-2 px-4 py-8">
      <div className="w-full min-w-0 max-w-104">
        <section className="rounded-xl border border-border bg-card p-5 sm:p-7" aria-label="Scalar account">
          <Link
            className="mb-6 inline-flex w-fit items-center gap-2 rounded-md text-base font-semibold text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            href="/"
            aria-label="Scalar home"
          >
            <LogoMark className="size-6" priority />
            Scalar
          </Link>
          {children}
        </section>
        <nav
          aria-label="Account help"
          className="mt-4 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-xs text-fg-secondary"
        >
          <a
            className="py-1 hover:text-foreground hover:underline"
            href="https://docs.admetos.si/scalar"
            referrerPolicy="no-referrer"
          >
            Scalar docs
          </a>
          <Link className="py-1 hover:text-foreground hover:underline" href="/privacy">
            Privacy
          </Link>
          <Link className="py-1 hover:text-foreground hover:underline" href="/terms">
            Terms
          </Link>
        </nav>
      </div>
    </main>
  );
}
