// @vitest-environment node

import { AuthApiError } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as login } from "@/app/auth/login/route";
import { POST as recover } from "@/app/auth/password-reset-request/route";
import { POST as register } from "@/app/auth/register/route";
import { POST as resend } from "@/app/auth/resend/route";
import { createAuthUpstream, safeAuthError } from "@/lib/auth/server-request";
import { AUTH_LIMITS, getTrustedAuthIp } from "@/lib/security/auth-rate-limit";
import { resetRateLimitStore } from "@/lib/security/rate-limit";

const { auth, createClient } = vi.hoisted(() => ({
  auth: {
    signUp: vi.fn(),
    signInWithPassword: vi.fn(),
    resetPasswordForEmail: vi.fn(),
    resend: vi.fn(),
  },
  createClient: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ tryCreateClient: createClient }));
vi.mock("@/lib/supabase/admin", () => ({ tryCreateAdminClient: () => null }));

const origin = "https://studyhub.invalid";
const email = "learner@example.com";
const password = "StudyHub-test-password";
const registration = { email, password, confirmPassword: password, displayName: "Learner QA" };

function post(action: string, body: unknown, additionalHeaders: HeadersInit = {}): Request {
  const headers = new Headers({ origin, "content-type": "application/json" });
  new Headers(additionalHeaders).forEach((value, name) => headers.set(name, value));
  return new Request(`${origin}/auth/${action}`, { method: "POST", headers, body: JSON.stringify(body) });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
  vi.stubEnv("SUPABASE_SECRET_KEY", "");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("VERCEL_ENV", "");
  vi.stubEnv("STUDYHUB_SUPABASE_IP_FORWARDING", "");
  createClient.mockResolvedValue({ auth });
  auth.signUp.mockResolvedValue({ data: { session: null }, error: null });
  auth.signInWithPassword.mockResolvedValue({
    data: { session: null },
    error: new AuthApiError("Invalid login credentials", 400, "invalid_credentials"),
  });
  auth.resetPasswordForEmail.mockResolvedValue({ error: null });
  auth.resend.mockResolvedValue({ error: null });
});

afterEach(() => {
  resetRateLimitStore();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Auth request boundaries and throttling with a local rate store", () => {
  it("validates before charging the registration recipient or calling Supabase", async () => {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const input = attempt === 0
        ? { ...registration, email: "invalid" }
        : attempt === 1
          ? { ...registration, password: "short", confirmPassword: "short" }
          : { ...registration, confirmPassword: "different" };
      const response = await register(post("register", input));
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
    }
    expect(createClient).not.toHaveBeenCalled();
    expect(auth.signUp).not.toHaveBeenCalled();

    const corrected = await register(post("register", registration));
    expect(corrected.status).toBe(200);
    expect(await corrected.json()).toEqual({ data: { userId: null } });
    expect(auth.signUp).toHaveBeenCalledTimes(1);
  });

  it("limits malformed floods across spoofed forwarding inputs and restores admission after expiry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
    for (let attempt = 0; attempt < AUTH_LIMITS.register.limit; attempt += 1) {
      const response = await register(post("register", {}, {
        "x-forwarded-for": `198.51.100.${attempt + 1}`,
        "x-real-ip": `192.0.2.${attempt + 1}`,
        "x-vercel-forwarded-for": `203.0.113.${attempt + 1}`,
      }));
      expect(response.status).toBe(400);
    }
    const blocked = await register(post("register", registration));
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBe("300");
    expect(auth.signUp).not.toHaveBeenCalled();

    const independent = await login(post("login", { email, password }));
    expect(independent.status).toBe(401);

    vi.setSystemTime(Date.now() + AUTH_LIMITS.register.windowMs);
    expect((await register(post("register", registration))).status).toBe(200);
    expect(auth.signUp).toHaveBeenCalledTimes(1);
  });

  it("limits repeated failed logins to one account and trusted network, with reopen after expiry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
    vi.stubEnv("VERCEL", "1");
    const campus = { "x-vercel-forwarded-for": "192.0.2.7" };
    const target = { email, password };
    for (let attempt = 0; attempt < 12; attempt += 1) {
      expect((await login(post("login", target, campus))).status).toBe(401);
    }
    const blocked = await login(post("login", { ...target, email: email.toUpperCase() }, {
      ...campus,
      "x-forwarded-for": "203.0.113.12",
    }));
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBe("120");
    expect(auth.signInWithPassword).toHaveBeenCalledTimes(12);

    expect((await login(post("login", { ...target, email: "seat-two@example.com" }, campus))).status).toBe(401);
    expect((await login(post("login", target, { "x-vercel-forwarded-for": "192.0.2.8" }))).status).toBe(401);
    vi.setSystemTime(Date.now() + 120_000);
    expect((await login(post("login", target, campus))).status).toBe(401);
    expect(auth.signInWithPassword).toHaveBeenCalledTimes(15);
  });

  it("gives signup, password reset and confirmation resend independent, non-enumerating responses", async () => {
    auth.signUp.mockResolvedValue({ error: new AuthApiError("duplicate", 422, "email_exists") });
    const nonexistent = { error: new AuthApiError("unknown", 404, "user_not_found") };
    auth.resetPasswordForEmail.mockResolvedValue(nonexistent);
    auth.resend.mockResolvedValue(nonexistent);

    expect(await (await register(post("register", registration))).json()).toEqual({ data: { userId: null } });
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const response = await recover(post("password-reset-request", { email }));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ data: {} });
    }
    expect((await recover(post("password-reset-request", { email }))).status).toBe(429);
    const verifyAgain = await resend(post("resend", { email }));
    expect(verifyAgain.status).toBe(200);
    expect(await verifyAgain.json()).toEqual({ data: {} });
    expect(auth.resend).toHaveBeenCalledWith(expect.objectContaining({ type: "signup", email }));
    expect((await register(post("register", { ...registration, email: "new-learner@example.com" }))).status).toBe(200);
  });

  it.each(["email_address_not_authorized", "over_email_send_rate_limit"])(
    "masks the recipient-specific %s recovery and resend response while preserving network throttles",
    async (code) => {
      const recipient = { error: new AuthApiError("Recipient-specific provider response", 429, code) };
      auth.resetPasswordForEmail.mockResolvedValueOnce(recipient);
      auth.resend.mockResolvedValueOnce(recipient);
      for (const response of [
        await recover(post("password-reset-request", { email })),
        await resend(post("resend", { email })),
      ]) {
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ data: {} });
      }

      auth.resetPasswordForEmail.mockResolvedValueOnce({
        error: new AuthApiError("Provider IP throttle", 429, "over_request_rate_limit"),
      });
      const network = await recover(post("password-reset-request", { email }));
      expect(network.status).toBe(429);
      expect(await network.json()).toMatchObject({ error: { code: "RATE_LIMITED" } });
    },
  );

  it("rejects cross-origin auth mutations before opening any client or charging the real action", async () => {
    const response = await register(post("register", registration, { origin: "https://foreign.invalid" }));
    expect(response.status).toBe(403);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect(createClient).not.toHaveBeenCalled();
    expect((await register(post("register", registration))).status).toBe(200);
  });

  it("accepts the external Host when Next normalizes the internal URL and ignores a spoofed forwarded host", async () => {
    const actualHost = "127.0.0.1:3000";
    function nextRequest(originHeader: string) {
      return new Request("http://localhost:3000/auth/login", {
        method: "POST",
        headers: {
          origin: originHeader,
          host: actualHost,
          "x-forwarded-host": "foreign.invalid",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email, password }),
      });
    }

    const wrongAlias = await login(nextRequest("http://localhost:3000"));
    expect(wrongAlias.status).toBe(403);
    const forgedForward = await login(nextRequest("http://foreign.invalid"));
    expect(forgedForward.status).toBe(403);
    expect(auth.signInWithPassword).not.toHaveBeenCalled();

    const authorized = await login(nextRequest(`http://${actualHost}`));
    expect(authorized.status).toBe(401); // Authorized transport reaches mocked bad credentials.
    expect(await authorized.json()).toMatchObject({ error: { code: "INVALID_CREDENTIALS" } });
    expect(auth.signInWithPassword).toHaveBeenCalledTimes(1);
  });

  it("accepts only valid single Vercel client IPs on the Vercel runtime", () => {
    const headers = { "x-vercel-forwarded-for": "192.0.2.7", "x-forwarded-for": "203.0.113.12" };
    expect(getTrustedAuthIp(post("login", {}, headers))).toBeNull();
    vi.stubEnv("VERCEL", "1");
    expect(getTrustedAuthIp(post("login", {}, headers))).toBe("192.0.2.7");
    expect(getTrustedAuthIp(post("login", {}, {
      ...headers,
      "x-vercel-forwarded-for": "192.0.2.7, 192.0.2.8",
    }))).toBeNull();
  });

  it("validates and admits a direct browser operation only when Vercel forwarding is unavailable", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("VERCEL_ENV", "production");
    const campus = { "x-vercel-forwarded-for": "192.0.2.7" };
    expect((await register(post("register", registration, {
      ...campus,
      origin: "https://foreign.invalid",
    }))).status).toBe(403);
    const invalid = await register(post("register", { ...registration, confirmPassword: "mismatch" }, campus));
    expect(invalid.status).toBe(400);

    const responses = await Promise.all([
      register(post("register", registration, campus)),
      login(post("login", { email, password }, campus)),
      recover(post("password-reset-request", { email }, campus)),
      resend(post("resend", { email }, campus)),
    ]);
    for (const response of responses) {
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ data: { transport: "browser" } });
    }
    expect(auth.signUp).not.toHaveBeenCalled();
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
    expect(auth.resetPasswordForEmail).not.toHaveBeenCalled();
    expect(auth.resend).not.toHaveBeenCalled();

    vi.stubEnv("STUDYHUB_SUPABASE_IP_FORWARDING", "true");
    vi.stubEnv("SUPABASE_SECRET_KEY", "sb_secret_qa");
    const forwarded = await register(post("register", registration, campus));
    expect(await forwarded.json()).toEqual({ data: { userId: null } });
    expect(auth.signUp).toHaveBeenCalledTimes(1);
  });

  it("limits trusted IP forwarding to the configured Supabase Auth origin and path", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("STUDYHUB_SUPABASE_IP_FORWARDING", "true");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://qa-project.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_qa");
    vi.stubEnv("SUPABASE_SECRET_KEY", "sb_secret_qa");
    const fetchMock = vi.fn().mockImplementation(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const request = post("register", registration, {
      "x-vercel-forwarded-for": "192.0.2.7",
      "x-forwarded-for": "203.0.113.12",
    });
    const upstream = await createAuthUpstream(request);
    expect(upstream.useBrowserTransport).toBe(false);
    const fetchAuth = createClient.mock.calls[0]?.[0].fetch;
    const headers = { apikey: "sb_publishable_qa" };
    await fetchAuth("https://qa-project.supabase.co/auth/v1/signup", { headers });
    await fetchAuth("https://qa-project.supabase.co/rest/v1/profiles", { headers });
    await fetchAuth("https://foreign.invalid/auth/v1/signup", { headers });
    const upstreamHeaders = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect(upstreamHeaders.get("Sb-Forwarded-For")).toBe("192.0.2.7");
    expect(upstreamHeaders.get("apikey")).toBe("sb_secret_qa");
    for (const [, options] of fetchMock.mock.calls.slice(1)) {
      const outgoing = new Headers(options?.headers);
      expect(outgoing.get("Sb-Forwarded-For")).toBeNull();
      expect(outgoing.get("apikey")).toBe("sb_publishable_qa");
      expect(options?.redirect).toBe("error");
    }
  });

  it("propagates authoritative upstream Retry-After and hides provider messages", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://qa-project.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_qa");
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, {
      status: 429,
      headers: { "Retry-After": "75" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const upstream = await createAuthUpstream(post("register", registration));
    const fetchAuth = createClient.mock.calls[0]?.[0].fetch;
    await fetchAuth("https://qa-project.supabase.co/auth/v1/signup");
    const response = safeAuthError(new AuthApiError("private provider text", 429, "over_email_send_rate_limit"), upstream, "register");
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("75");
    expect(await response.json()).toEqual({
      error: { code: "EMAIL_RATE_LIMITED", message: "Email delivery is temporarily limited.", details: { retryAfterSeconds: 75 } },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
