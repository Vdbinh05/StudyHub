import "server-only";

import type { AuthError } from "@supabase/supabase-js";
import type { NextResponse } from "next/server";
import type { ZodType } from "zod";
import {
  apiError,
  handleApiError,
  parseJsonBody,
  supabaseNotConfiguredResponse,
} from "@/lib/security/errors";
import { parseRetryAfter } from "@/lib/auth/retry-after";
import { authErrorResult } from "@/lib/auth/auth-result";
import { getAuthRequestOrigin } from "@/lib/auth/request-origin";
import { getTrustedAuthIp, limitAuthRequest, type AuthRequestAction } from "@/lib/security/auth-rate-limit";
import { getSupabaseEnv, getSupabaseSecretKey } from "@/lib/supabase/env";
import { tryCreateClient } from "@/lib/supabase/server";

type Supabase = NonNullable<Awaited<ReturnType<typeof tryCreateClient>>>;

export function authPost<T>(
  action: AuthRequestAction,
  schema: ZodType<T>,
  handle: (input: T, supabase: Supabase, request: Request, upstream: AuthUpstream) => Promise<NextResponse>,
): (request: Request) => Promise<NextResponse> {
  return async (request) => {
    try {
      const origin = getAuthRequestOrigin(request);
      if (origin === null || request.headers.get("origin") !== origin) {
        return apiError("FORBIDDEN", "Cross-origin requests are not allowed.", 403);
      }
      const limited = await limitAuthRequest(request, action);
      if (limited) return limited;

      const contentType = request.headers.get("content-type")?.split(";")[0]?.trim();
      if (contentType !== "application/json") {
        return apiError("UNSUPPORTED_MEDIA_TYPE", "JSON request body required.", 415);
      }
      const input = schema.parse(await parseJsonBody(request, 4096));
      const upstream = await createAuthUpstream(request, origin);
      if (!upstream.client) return supabaseNotConfiguredResponse();
      return await handle(input, upstream.client, request, upstream);
    } catch (error) {
      return handleApiError(error);
    }
  };
}

interface AuthUpstream {
  client: Supabase | null;
  origin: string;
  rateLimit(): { limited: boolean; retryAfter: number | undefined };
  useBrowserTransport: boolean;
}

export async function createAuthUpstream(
  request: Request,
  requestOrigin = getAuthRequestOrigin(request) ?? new URL(request.url).origin,
): Promise<AuthUpstream> {
  const secureCookies = requestOrigin.startsWith("https://");
  const runtimeIp = getTrustedAuthIp(request);
  const upstreamOrigin = getSupabaseEnv()?.url;
  const origin = upstreamOrigin ? new URL(upstreamOrigin).origin : null;
  const forwarding = process.env.STUDYHUB_SUPABASE_IP_FORWARDING === "true";
  const secret = forwarding && runtimeIp ? getSupabaseSecretKey() : null;
  const useBrowserTransport = process.env.VERCEL === "1"
    && (process.env.VERCEL_ENV === "production" || process.env.VERCEL_ENV === "preview")
    && !secret?.startsWith("sb_secret_");
  let retryAfter: number | undefined;
  let limited = false;

  const client = await tryCreateClient({
    secureCookies,
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const isAuthUpstream = url.origin === origin && url.pathname.startsWith("/auth/v1/");
      const options = { ...init, redirect: "error" as const };
      // Hosted Auth only trusts a forwarded IP when the API gateway can
      // authenticate the forwarding application with a modern secret key.
      if (isAuthUpstream && runtimeIp && secret?.startsWith("sb_secret_")) {
        const headers = new Headers(init?.headers);
        headers.set("apikey", secret);
        headers.set("Sb-Forwarded-For", runtimeIp);
        options.headers = headers;
      }
      const response = await fetch(input, options);
      if (isAuthUpstream && response.status === 429) {
        limited = true;
        retryAfter = parseRetryAfter(response.headers.get("Retry-After"));
      }
      return response;
    },
  });

  return { client, origin: requestOrigin, rateLimit: () => ({ limited, retryAfter }), useBrowserTransport };
}

export function safeAuthError(
  error: AuthError,
  upstream: AuthUpstream,
  action: AuthRequestAction,
): NextResponse {
  const { retryAfter, limited } = upstream.rateLimit();
  const { code, status } = authErrorResult(error, limited, action);
  if (status === 429) {
    return apiError(
      code,
      code === "EMAIL_RATE_LIMITED" ? "Email delivery is temporarily limited." : "Too many requests.",
      status,
      retryAfter === undefined ? undefined : { retryAfterSeconds: retryAfter },
      retryAfter === undefined ? undefined : { "Retry-After": String(retryAfter) },
    );
  }

  return apiError(code, "Unable to complete authentication.", status);
}
