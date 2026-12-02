/** Restricts auth redirects to clean relative StudyHub paths. */
export function isSafeRelativeRedirect(
  path: string | null | undefined,
  fallback = "/dashboard",
): string {
  const trimmed = path?.trim();
  if (!trimmed?.startsWith("/") || trimmed.startsWith("//")) return fallback;
  if (/[\x00-\x1F\x7F\\]/.test(trimmed) || trimmed.includes("://")) return fallback;
  return trimmed;
}
