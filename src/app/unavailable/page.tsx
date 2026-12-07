import type { Metadata } from "next";
import Link from "next/link";
import { Wordmark } from "@/components/wordmark";

export const metadata: Metadata = { title: "Temporarily unavailable" };

// Shown when the database can't be reached (see src/lib/supabase/availability.ts). Needs no data itself.
export default function Unavailable() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col px-5 pt-[calc(env(safe-area-inset-top)+1.5rem)] pb-10">
      <Wordmark className="text-2xl" />
      <div className="flex flex-1 flex-col items-center justify-center gap-4 py-10 text-center">
        <svg aria-hidden width="96" height="8" viewBox="0 0 96 8" className="text-gold">
          <path d="M2 4h14M28 4h14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          <path d="M56 4h10M80 4h4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" opacity="0.35" />
        </svg>
        <h1 className="font-display text-3xl font-medium">Temporarily unavailable</h1>
        <p className="text-muted">
          We can&rsquo;t reach the system right now. Please try again in a few minutes.
        </p>
        <Link href="/workspaces" className="inline-flex min-h-11 items-center font-medium text-gold-ink underline underline-offset-4">
          Try again
        </Link>
      </div>
    </main>
  );
}
