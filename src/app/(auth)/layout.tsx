import Link from "next/link";
import { LogoMark } from "@/components/brand/logo-mark";
import "./account.css";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main id="main-content" className="ad-account">
      <section className="ad-panel" aria-label="Scalar account">
        <Link className="ad-mark" href="/" aria-label="Scalar home"><LogoMark className="size-8" /></Link>
        {children}
      </section>
    </main>
  );
}
