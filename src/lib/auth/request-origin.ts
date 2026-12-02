import "server-only";

export function getAuthRequestOrigin(request: Request): string | null {
  const requestUrl = new URL(request.url);
  const host = request.headers.get("host");
  if (host === null) return requestUrl.origin;

  // Next can normalize the URL host to its bind address. Use the routed Host
  // while keeping the protocol from Next and ignoring forwarded host headers.
  if (!/^(?:\[[a-f0-9:.]+\]|[a-z0-9.-]+)(?::\d{1,5})?$/i.test(host)) return null;
  return URL.parse(`${requestUrl.protocol}//${host}`)?.origin ?? null;
}
