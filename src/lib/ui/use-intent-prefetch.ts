"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

const MAX_PREFETCHED_HREFS = 100;

/**
 * Deduplicated hover/focus route prefetcher for secondary navigation links and study mode cards.
 * Ensures each destination Next.js RSC payload is prefetched at most once per session without
 * spamming network requests on hover.
 */
export function useIntentPrefetch(): (href: string | null | undefined) => void {
  const router = useRouter();
  const prefetchedRef = React.useRef<Set<string>>(new Set());

  return React.useCallback(
    (href: string | null | undefined) => {
      if (!href || prefetchedRef.current.has(href)) return;
      prefetchedRef.current.add(href);
      if (prefetchedRef.current.size > MAX_PREFETCHED_HREFS) {
        const oldest = prefetchedRef.current.values().next().value;
        if (typeof oldest === "string") {
          prefetchedRef.current.delete(oldest);
        }
      }
      router.prefetch(href);
    },
    [router],
  );
}
