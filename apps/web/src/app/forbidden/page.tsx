import type { Metadata } from "next";
import Link from "next/link";
import { Logo } from "@/components/brand/logo";
import { buttonClass } from "@/components/ui/button";

export const metadata: Metadata = { title: "Access denied", robots: { index: false } };

export default function ForbiddenPage() {
  return (
    <main id="main" className="grid min-h-screen place-items-center p-4">
      <div className="max-w-md text-center">
        <div className="mb-6 flex justify-center">
          <Logo />
        </div>
        <p className="font-mono text-5xl font-bold text-accent">403</p>
        <h1 className="mt-3 text-lg">access denied</h1>
        <p className="mt-2 text-muted">Your role doesn&apos;t have access to that page. If you think it should, ask your organization owner.</p>
        <div className="mt-6 flex justify-center gap-2">
          <Link href="/" className={buttonClass("primary")}>
            go to my home
          </Link>
          <Link href="/login" className={buttonClass("secondary")}>
            switch account
          </Link>
        </div>
      </div>
    </main>
  );
}
