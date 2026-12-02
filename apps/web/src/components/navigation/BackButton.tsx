'use client';

import { useRouter } from 'next/navigation';

/**
 * Back to the previous screen (owner, 2 Dec 2026: "inside options there must be a back button to
 * the previous screen"), as the phone's back key does; a page opened on its own (no history, a
 * shared link in a new tab) goes to `fallback` instead.
 */
export function BackButton({ fallback, label }: { fallback: string; label: string }) {
  const router = useRouter();
  return (
    <button
      type="button"
      onClick={() => {
        if (window.history.length > 1) router.back();
        else router.push(fallback);
      }}
      className="flex flex-none items-center gap-1 rounded-full bg-white/15 px-2.5 py-1 font-semibold text-white hover:bg-white/25"
      data-testid="back-button"
    >
      <span aria-hidden="true">←</span>
      {label}
    </button>
  );
}
