import Link from "next/link";
import { buttonClass } from "@/components/ui/button";

export default function NotFound() {
  return (
    <div className="grid min-h-[60vh] place-items-center p-4 text-center">
      <div>
        <p className="font-mono text-5xl font-bold text-accent">404</p>
        <h1 className="mt-3 text-lg">not found</h1>
        <p className="mt-2 text-muted">That page doesn&apos;t exist, or it belongs to an organization you&apos;re not part of.</p>
        <Link href="/" className={`${buttonClass("primary")} mt-6`}>
          go to my home
        </Link>
      </div>
    </div>
  );
}
