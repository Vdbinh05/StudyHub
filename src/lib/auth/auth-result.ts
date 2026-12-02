import type { AuthError } from "@supabase/supabase-js";

export function maskMailAccountError(error: AuthError): boolean {
  return [
    "user_not_found",
    "email_address_not_authorized",
    "email_not_confirmed",
    "email_exists",
    "over_email_send_rate_limit",
  ].includes(error.code ?? "");
}

export function authErrorResult(error: AuthError, limited: boolean, action: string): { code: string; status: number } {
  const emailLimited = error.code === "over_email_send_rate_limit";
  if (limited || error.status === 429 || emailLimited || error.code === "over_request_rate_limit") {
    return { code: emailLimited ? "EMAIL_RATE_LIMITED" : "RATE_LIMITED", status: 429 };
  }

  switch (error.code) {
    case "invalid_credentials":
    case "user_not_found":
    case "user_banned":
      return { code: "INVALID_CREDENTIALS", status: 401 };
    case "email_not_confirmed":
      return { code: "EMAIL_NOT_CONFIRMED", status: 403 };
    case "weak_password":
      return { code: "WEAK_PASSWORD", status: 422 };
    case "email_address_invalid":
      return { code: "INVALID_EMAIL", status: 422 };
    case "email_address_not_authorized":
      return { code: "EMAIL_DELIVERY_UNAVAILABLE", status: 503 };
    case "signup_disabled":
    case "email_provider_disabled":
    case "oauth_provider_not_supported":
    case "manual_linking_disabled":
      return { code: "AUTH_METHOD_UNAVAILABLE", status: 503 };
  }
  if (error.status === 0) return { code: "AUTH_NETWORK_ERROR", status: 503 };
  if (!error.status || error.status >= 500) return { code: "AUTH_UNAVAILABLE", status: 503 };
  if (action === "login") return { code: "INVALID_CREDENTIALS", status: 401 };
  return { code: "AUTH_FAILED", status: 422 };
}
