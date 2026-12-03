import { AuthApiError } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as startOAuth } from "@/app/auth/oauth/route";
import { GET as finishOAuth } from "@/app/auth/oauth/callback/route";
import { GET as listConnections } from "@/app/auth/connections/route";
import { POST as removeConnection } from "@/app/auth/connections/remove/route";
import { OAUTH_CALLBACK, OAUTH_COOKIE } from "@/lib/auth/social-flow";
import { resetRateLimitStore } from "@/lib/security/rate-limit";

const { auth, createClient } = vi.hoisted(() => ({
  auth: {
    signInWithOAuth: vi.fn(),
    linkIdentity: vi.fn(),
    getUser: vi.fn(),
    exchangeCodeForSession: vi.fn(),
    signOut: vi.fn(),
    unlinkIdentity: vi.fn(),
  },
  createClient: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ tryCreateClient: createClient }));

const origin = "https://studyhub.invalid";
const supabaseOrigin = "https://qa-project.supabase.co";
const userId = "11a25dee-16da-43ad-b771-4d88c44daa75";
const differentUser = "44a25dee-16da-43ad-b771-4d88c44daa75";
const flowId = "0123456789abcdef0123456789abcdef";
const googleIdentity = { identity_id: "17b0e9ae-4d62-4fc8-9963-4aebc6154349", provider: "google" };
const emailIdentity = { identity_id: "237a235c-c31b-4ab0-a896-1899f7ae3a55", provider: "email" };

function requestStart(body: unknown) {
  return new Request(`${origin}/auth/oauth`, {
    method: "POST",
    headers: { origin, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function requestCallback(query: string, transaction?: unknown) {
  return new NextRequest(`${origin}${OAUTH_CALLBACK}?${query}`, {
    headers: transaction
      ? { cookie: `${OAUTH_COOKIE}=${encodeURIComponent(JSON.stringify(transaction))}` }
      : undefined,
  });
}

function requestRemoval(identityId: string) {
  return new Request(`${origin}/auth/connections/remove`, {
    method: "POST",
    headers: { origin, "Content-Type": "application/json" },
    body: JSON.stringify({ identityId }),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", supabaseOrigin);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_qa");
  vi.stubEnv("SUPABASE_SECRET_KEY", "");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
  vi.stubEnv("STUDYHUB_SOCIAL_AUTH_PROVIDERS", "google,facebook,apple");
  vi.stubEnv("STUDYHUB_SOCIAL_IDENTITY_POLICY_VERIFIED", "true");
  vi.stubEnv("STUDYHUB_MANUAL_IDENTITY_LINKING_VERIFIED", undefined);
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () =>
    Response.json({ external: { google: true, facebook: true, apple: true } }),
  ));
  createClient.mockResolvedValue({ auth });
  auth.signInWithOAuth.mockImplementation(async ({ provider }: { provider: string }) => ({
    data: { url: `${supabaseOrigin}/auth/v1/authorize?provider=${provider}`, flowId },
    error: null,
  }));
  auth.linkIdentity.mockResolvedValue({ data: { url: "https://accounts.google.com/o/oauth2/v2/auth", flowId }, error: null });
  auth.getUser.mockResolvedValue({ data: { user: { id: userId } }, error: null });
  auth.exchangeCodeForSession.mockResolvedValue({ data: { user: { id: userId } }, error: null });
  auth.unlinkIdentity.mockResolvedValue({ error: null });
});

afterEach(() => {
  resetRateLimitStore();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Social authentication redirects with mocked Supabase", () => {
  it("keeps all flows unavailable until identity collision handling has been verified", async () => {
    vi.stubEnv("STUDYHUB_SOCIAL_IDENTITY_POLICY_VERIFIED", "");
    expect((await startOAuth(requestStart({ provider: "google" }))).status).toBe(503);
    expect(fetch).not.toHaveBeenCalled();
    expect(auth.signInWithOAuth).not.toHaveBeenCalled();
  });

  it("keeps an individually disabled provider unavailable even with an app allowlist", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ external: { google: false } })));
    expect((await startOAuth(requestStart({ provider: "google" }))).status).toBe(503);
    expect(auth.signInWithOAuth).not.toHaveBeenCalled();
  });

  it.each(["google", "facebook", "apple"])("starts %s through Supabase and scopes the transaction cookie", async (provider) => {
    const response = await startOAuth(requestStart({ provider, next: "//foreign.invalid" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { url: `${supabaseOrigin}/auth/v1/authorize?provider=${provider}` } });
    expect(auth.signInWithOAuth).toHaveBeenCalledWith({
      provider,
      options: {
        redirectTo: `${origin}${OAUTH_CALLBACK}`,
        skipBrowserRedirect: true,
        ...(provider === "google" ? { scopes: "openid" } : {}),
      },
    });
    const cookie = response.cookies.get(OAUTH_COOKIE);
    expect(cookie).toMatchObject({ secure: true, httpOnly: true, path: OAUTH_CALLBACK, sameSite: "lax", maxAge: 600 });
    expect(JSON.parse(cookie?.value ?? "{}")).toEqual({ flowId, provider, next: "/dashboard", userId: null });
  });

  it("rejects a missing transaction and maps denied authorization without exchanging a code", async () => {
    const missing = await finishOAuth(requestCallback("code=forged"));
    expect(missing.headers.get("Location")).toBe(`${origin}/login?error=oauth_expired`);
    const denied = await finishOAuth(requestCallback("error=access_denied", {
      flowId, provider: "google", next: "/dashboard", userId: null,
    }));
    expect(denied.headers.get("Location")).toBe(`${origin}/login?error=oauth_cancelled`);
    expect(denied.headers.get("Cache-Control")).toBe("no-store");
    expect(denied.cookies.get(OAUTH_COOKIE)?.maxAge).toBe(0);
    expect(auth.exchangeCodeForSession).not.toHaveBeenCalled();

    const restarted = await startOAuth(requestStart({ provider: "google" }));
    expect(restarted.status).toBe(200);
    expect(auth.signInWithOAuth).toHaveBeenCalledTimes(1);
  });

  it("passes the bound flow to PKCE, rejects expired codes, and uses a safe destination on success", async () => {
    const transaction = { flowId, provider: "apple", next: "//foreign.invalid", userId: null };
    auth.exchangeCodeForSession.mockResolvedValueOnce({
      error: new AuthApiError("Expired provider response", 400, "flow_state_expired"),
    });
    const expired = await finishOAuth(requestCallback("code=expired", transaction));
    expect(expired.headers.get("Location")).toBe(`${origin}/login?error=oauth_expired`);

    const success = await finishOAuth(requestCallback("code=valid&next=https://foreign.invalid", transaction));
    expect(auth.exchangeCodeForSession).toHaveBeenLastCalledWith("valid", { flowId });
    expect(success.headers.get("Location")).toBe(`${origin}/dashboard`);
    expect(success.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(success.cookies.get(OAUTH_COOKIE)?.maxAge).toBe(0);
  });

  it("requires an existing session at start and keeps explicit links attached to that UUID", async () => {
    vi.stubEnv("STUDYHUB_MANUAL_IDENTITY_LINKING_VERIFIED", "true");
    auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    expect((await startOAuth(requestStart({ provider: "google", mode: "link" }))).status).toBe(401);
    expect(auth.linkIdentity).not.toHaveBeenCalled();

    const started = await startOAuth(requestStart({ provider: "google", mode: "link" }));
    expect(started.status).toBe(200);
    const cookie = started.cookies.get(OAUTH_COOKIE);
    const transaction: unknown = JSON.parse(cookie?.value ?? "null");
    expect(transaction).toMatchObject({ userId, provider: "google" });
    expect(auth.linkIdentity).toHaveBeenCalledTimes(1);
    expect(auth.linkIdentity).toHaveBeenCalledWith({
      provider: "google",
      options: { redirectTo: `${origin}${OAUTH_CALLBACK}`, skipBrowserRedirect: true, scopes: "openid" },
    });

    auth.getUser.mockResolvedValueOnce({ data: { user: { id: differentUser } } });
    const invalid = await finishOAuth(requestCallback("code=unexpected", transaction));
    expect(invalid.headers.get("Location")).toBe(`${origin}/settings?tab=account&auth_error=oauth_expired`);
    expect(auth.exchangeCodeForSession).not.toHaveBeenCalled();

    const linked = await finishOAuth(requestCallback("code=valid", transaction));
    expect(linked.headers.get("Location")).toBe(`${origin}/settings?tab=account&auth_linked=1`);
    expect(auth.exchangeCodeForSession).toHaveBeenCalledWith("valid", { flowId });
  });

  it("keeps existing accounts distinct on a provider identity collision or session mismatch", async () => {
    const transaction = { flowId, provider: "google", next: "/dashboard", userId };
    auth.exchangeCodeForSession.mockResolvedValueOnce({
      error: new AuthApiError("Provider belongs to another user", 422, "identity_already_exists"),
    });
    const conflicting = await finishOAuth(requestCallback("code=collision", transaction));
    expect(conflicting.headers.get("Location")).toBe(`${origin}/settings?tab=account&auth_error=oauth_identity_conflict`);

    auth.exchangeCodeForSession.mockResolvedValueOnce({ data: { user: { id: differentUser } }, error: null });
    const mismatched = await finishOAuth(requestCallback("code=unexpected", transaction));
    expect(mismatched.headers.get("Location")).toBe(`${origin}/settings?tab=account&auth_error=oauth_expired`);
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("requires an authenticated identity and independently recoverable email before unlinking", async () => {
    vi.stubEnv("STUDYHUB_MANUAL_IDENTITY_LINKING_VERIFIED", "true");
    auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    const rejectedList = await listConnections(new Request(`${origin}/auth/connections`));
    expect(rejectedList.status).toBe(401);

    const user = { id: userId, email: "learner@example.com", identities: [googleIdentity, emailIdentity] };
    auth.getUser.mockResolvedValue({ data: { user } });
    const unconfirmed = await removeConnection(requestRemoval(googleIdentity.identity_id));
    expect(unconfirmed.status).toBe(409);
    expect(await unconfirmed.json()).toMatchObject({ error: { code: "LAST_AUTH_METHOD" } });
    expect(auth.unlinkIdentity).not.toHaveBeenCalled();

    auth.getUser.mockResolvedValue({ data: { user: { ...user, email_confirmed_at: "2026-12-01T00:00:00Z" } } });
    expect((await removeConnection(requestRemoval(differentUser))).status).toBe(404);
    expect(auth.unlinkIdentity).not.toHaveBeenCalled();

    const removed = await removeConnection(requestRemoval(googleIdentity.identity_id));
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({
      data: { identities: [], hasEmailFallback: true, manualLinkingAvailable: true },
    });
    expect(auth.unlinkIdentity).toHaveBeenCalledExactlyOnceWith(googleIdentity);
  });

  it("lists connected identities but keeps manual mutations unavailable by default", async () => {
    auth.getUser.mockResolvedValue({ data: { user: { id: userId, identities: [googleIdentity] } } });
    const listing = await listConnections(new Request(`${origin}/auth/connections`));
    expect(await listing.json()).toMatchObject({
      data: { identities: [{ id: googleIdentity.identity_id, provider: "google" }], manualLinkingAvailable: false },
    });
    expect((await startOAuth(requestStart({ provider: "google", mode: "link" }))).status).toBe(503);
    expect((await removeConnection(requestRemoval(googleIdentity.identity_id))).status).toBe(503);
    expect(auth.linkIdentity).not.toHaveBeenCalled();
    expect(auth.unlinkIdentity).not.toHaveBeenCalled();
    expect((await startOAuth(requestStart({ provider: "google" }))).status).toBe(200);
  });
});
