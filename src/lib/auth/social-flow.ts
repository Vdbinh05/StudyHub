import "server-only";

import { NextResponse } from "next/server";
import { getAuthRequestOrigin } from "@/lib/auth/request-origin";
import { getSupabaseEnv } from "@/lib/supabase/env";
import { oauthTransactionSchema, type SocialProvider } from "@/lib/validation/auth";

export const OAUTH_COOKIE = "studyhub-oauth";
export const OAUTH_CALLBACK = "/auth/oauth/callback";
export const CONNECTED_ACCOUNTS_PATH = "/settings?tab=account";

const providerOrigins: Record<SocialProvider, string> = {
  google: "https://accounts.google.com",
  facebook: "https://www.facebook.com",
  apple: "https://appleid.apple.com",
};

export function allowedOAuthStartUrl(raw: string, provider: SocialProvider, linking: boolean): boolean {
  const supabaseUrl = getSupabaseEnv()?.url;
  if (!supabaseUrl) return false;
  try {
    const url = new URL(raw);
    if (url.username || url.password) return false;
    return linking
      ? url.origin === providerOrigins[provider]
      : url.origin === new URL(supabaseUrl).origin && url.pathname === "/auth/v1/authorize";
  } catch {
    return false;
  }
}

export function readOAuthTransaction(raw: string | undefined) {
  if (!raw) return null;
  try {
    const result = oauthTransactionSchema.safeParse(JSON.parse(raw));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export function oauthFailureCode(error: string | undefined, code: string | undefined): string {
  if (error === "access_denied" && !code) return "oauth_cancelled";
  switch (code) {
    case "access_denied":
    case "user_cancelled":
      return "oauth_cancelled";
    case "bad_oauth_state":
    case "flow_state_expired":
    case "flow_state_not_found":
    case "flow_state_already_used":
      return "oauth_expired";
    case "identity_already_exists":
    case "email_exists":
      return "oauth_identity_conflict";
    case "provider_email_needs_verification":
    case "email_not_confirmed":
      return "oauth_verify_email";
    default:
      return "oauth_failed";
  }
}

export function authRedirect(request: Request, path: string): NextResponse {
  return NextResponse.redirect(new URL(path, getAuthRequestOrigin(request) ?? request.url), {
    headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}
