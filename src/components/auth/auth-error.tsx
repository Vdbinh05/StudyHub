"use client";

import { AlertCircle } from "lucide-react";
import { AuthRequestError } from "@/components/auth/auth-request";
import { useI18n, type TranslationKey } from "@/lib/i18n";

const messages: Record<string, TranslationKey> = {
  INVALID_CREDENTIALS: "auth.invalidCredentials",
  EMAIL_NOT_CONFIRMED: "auth.emailNotConfirmed",
  WEAK_PASSWORD: "auth.weakPassword",
  INVALID_EMAIL: "auth.invalidEmail",
  VALIDATION_ERROR: "auth.invalidFields",
  EMAIL_DELIVERY_UNAVAILABLE: "auth.emailDeliveryUnavailable",
  AUTH_METHOD_UNAVAILABLE: "auth.methodUnavailable",
  AUTH_UNAVAILABLE: "auth.temporarilyUnavailable",
  AUTH_NETWORK_ERROR: "auth.networkError",
  SUPABASE_NOT_CONFIGURED: "common.serviceUnavailableDesc",
  AUTH_REQUIRED: "auth.sessionExpired",
  LAST_AUTH_METHOD: "auth.keepAuthMethod",
};

export function AuthError({
  error,
  retrySeconds,
  fallback = "auth.requestFailed",
}: {
  error: unknown;
  retrySeconds?: number | null;
  fallback?: TranslationKey;
}) {
  const { t } = useI18n();
  if (!error) return null;
  let key = fallback;
  let retryHint = "";
  if (error instanceof AuthRequestError) {
    if (error.status === 429) {
      key = error.code === "EMAIL_RATE_LIMITED" ? "auth.emailRateLimited" : "auth.rateLimited";
      if (!retrySeconds) retryHint = t("auth.retryLater");
      else if (retrySeconds < 60) retryHint = t("auth.retrySeconds", { count: retrySeconds });
      else retryHint = t("auth.retryMinutes", { count: Math.ceil(retrySeconds / 60) });
    } else {
      key = messages[error.code] ?? (error.status >= 500 ? "auth.temporarilyUnavailable" : fallback);
    }
  } else if (error instanceof TypeError) {
    key = "auth.networkError";
  }
  return <AuthMessage>{t(key)}{retryHint ? ` ${retryHint}` : ""}</AuthMessage>;
}

export function AuthMessage({ children }: { children: React.ReactNode }) {
  return (
    <div role="alert" className="border-destructive/30 bg-destructive-subtle text-destructive-subtle-foreground flex items-start gap-2 rounded-lg border px-3 py-2.5 text-sm">
      <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span>{children}</span>
    </div>
  );
}
