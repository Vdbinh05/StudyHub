"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

interface UnsavedNavigationGuard {
  pendingHref: string | null;
  cancelNavigation: () => void;
  confirmNavigation: () => void;
  restoreFocus: () => void;
}

/**
 * Protects ordinary page links while this editor is mounted, including links in
 * the surrounding app shell. Does not intercept SPA history traversal or patch
 * the router; refresh/close and external document navigation use beforeunload.
 */
export function useUnsavedNavigation(enabled: boolean): UnsavedNavigationGuard {
  const router = useRouter();
  const originLinkRef = React.useRef<HTMLAnchorElement | null>(null);
  const [state, setState] = React.useState<{ enabled: boolean; href: string | null }>({
    enabled,
    href: null,
  });

  // A completed/reset editor must not resurrect a previous leave request when
  // the learner starts another draft on the same mounted page.
  if (state.enabled !== enabled) {
    setState({ enabled, href: null });
  }

  React.useEffect(() => {
    if (!enabled) return;

    const handleClick = (event: MouseEvent): void => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (!(event.target instanceof Element)) return;
      const anchor = event.target.closest("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if (anchor.hasAttribute("download") || (anchor.target && anchor.target.toLowerCase() !== "_self")) return;

      const destination = new URL(anchor.href, window.location.href);
      if (!/^https?:$/.test(destination.protocol) || destination.origin !== window.location.origin) return;
      // API links include real file downloads; let the browser handle them.
      if (destination.pathname.startsWith("/api/")) return;
      if (destination.pathname === window.location.pathname && destination.search === window.location.search) return;

      event.preventDefault();
      event.stopPropagation();
      originLinkRef.current = anchor;
      setState({ enabled: true, href: `${destination.pathname}${destination.search}${destination.hash}` });
    };

    const handleBeforeUnload = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
      event.returnValue = "";
    };

    document.addEventListener("click", handleClick, true);
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      document.removeEventListener("click", handleClick, true);
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [enabled]);

  const cancelNavigation = React.useCallback((): void => {
    setState((current) => ({ ...current, href: null }));
  }, []);

  const confirmNavigation = React.useCallback((): void => {
    if (!state.href) return;
    originLinkRef.current = null;
    setState((current) => ({ ...current, href: null }));
    router.push(state.href);
  }, [router, state.href]);

  const restoreFocus = React.useCallback((): void => {
    const link = originLinkRef.current;
    originLinkRef.current = null;
    if (link?.isConnected) link.focus();
  }, []);

  return { pendingHref: state.href, cancelNavigation, confirmNavigation, restoreFocus };
}
