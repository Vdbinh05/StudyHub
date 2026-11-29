/**
 * Deterministic `blob:` Object URL lifecycle manager for client-side image preview/editing.
 * Falls back cleanly in environments without `URL.createObjectURL` (e.g. Node / jsdom).
 */

export interface ObjectUrlPool {
  create(blob: Blob): string;
  revoke(url: string): void;
  revokeAll(): void;
  size(): number;
}

const FALLBACK_PREFIX = "blob:studyhub-fallback/";

export function createObjectUrlPool(): ObjectUrlPool {
  const activeUrls = new Set<string>();
  let fallbackCounter = 0;

  const revoke = (url: string): void => {
    if (!url || !activeUrls.delete(url)) return;
    if (
      !url.startsWith(FALLBACK_PREFIX) &&
      typeof URL !== "undefined" &&
      typeof URL.revokeObjectURL === "function"
    ) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore already-revoked or invalid URLs during cleanup
      }
    }
  };

  const create = (blob: Blob): string => {
    if (
      typeof URL !== "undefined" &&
      typeof URL.createObjectURL === "function"
    ) {
      const url = URL.createObjectURL(blob);
      activeUrls.add(url);
      return url;
    }
    fallbackCounter += 1;
    const fallbackUrl = `${FALLBACK_PREFIX}${fallbackCounter}-${blob.size}`;
    activeUrls.add(fallbackUrl);
    return fallbackUrl;
  };

  const revokeAll = (): void => {
    for (const url of Array.from(activeUrls)) {
      revoke(url);
    }
  };

  const size = (): number => activeUrls.size;

  return {
    create,
    revoke,
    revokeAll,
    size,
  };
}
