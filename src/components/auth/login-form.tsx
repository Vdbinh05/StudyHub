"use client";

import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AlertCircle, Eye, EyeOff, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { AuthError, AuthMessage } from "@/components/auth/auth-error";
import { AuthRequestError, postEmailAuth, useAuthRequest } from "@/components/auth/auth-request";
import { providerErrorKey, SocialButtons } from "@/components/auth/social-buttons";
import {
  getFriendlyErrorMessage,
  isServiceUnavailableError,
  isSupabaseConfiguredClient,
} from "@/components/layout/api-client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { broadcastAuthEvent, purgeAllUserClientState } from "@/lib/auth/client-session-cleanup";
import { isSafeRelativeRedirect } from "@/lib/auth/redirect";
import { useI18n } from "@/lib/i18n";
import { authEmailSchema, loginPasswordSchema, type SocialProvider } from "@/lib/validation/auth";
import type { Locale } from "@/types/domain";

function mapCallbackError(
  rawCode: string | null,
  rawDesc: string | null,
  vi: boolean,
): string | null {
  if (!rawCode && !rawDesc) return null;
  const combined = `${rawCode ?? ""} ${rawDesc ?? ""}`.toLowerCase();
  if (combined.includes("access_denied") || combined.includes("cancel")) {
    return vi
      ? "Bạn đã hủy đăng nhập hoặc từ chối quyền truy cập."
      : "Sign-in was canceled or access was denied.";
  }
  if (
    combined.includes("otp_expired") ||
    combined.includes("expired") ||
    combined.includes("invalid_token") ||
    combined.includes("invalid_grant")
  ) {
    return vi
      ? "Liên kết xác nhận đã hết hạn hoặc không hợp lệ. Vui lòng thử lại."
      : "The verification link has expired or is invalid. Please request a new one.";
  }
  if (combined.includes("auth_callback_failed") || combined.includes("callback")) {
    return vi
      ? "Không thể hoàn tất xác thực. Vui lòng đăng nhập lại."
      : "Unable to complete authentication. Please sign in again.";
  }
  return vi
    ? "Đăng nhập không thành công. Vui lòng thử lại."
    : "Sign-in failed. Please try again.";
}

function extractAuthErrorDetails(err: unknown): {
  code: string;
  message: string;
  status: number | null;
} {
  if (typeof err === "object" && err !== null) {
    const record = err as Record<string, unknown>;
    const code = typeof record.code === "string" ? record.code.toLowerCase() : "";
    const message =
      typeof record.message === "string"
        ? record.message
        : err instanceof Error
          ? err.message
          : "";
    const status = typeof record.status === "number" ? record.status : null;
    return { code, message, status };
  }
  if (typeof err === "string") {
    return { code: "", message: err, status: null };
  }
  return { code: "", message: "", status: null };
}

/**
 * Translates all Supabase Auth / GoTrue / network sign-in errors into calm,
 * student-friendly Vietnamese or English copy (`V32-040`).
 */
export function mapLoginAuthError(
  err: unknown,
  locale: Locale,
  fallback?: string,
): string {
  if (isServiceUnavailableError(err)) {
    return getFriendlyErrorMessage(err, locale, fallback);
  }

  const vi = locale === "vi";
  const { code, message, status } = extractAuthErrorDetails(err);
  const msg = message.toLowerCase();

  if (
    code === "invalid_credentials" ||
    msg.includes("invalid login credentials") ||
    msg.includes("invalid email or password")
  ) {
    return vi
      ? "Email hoặc mật khẩu không chính xác. Vui lòng kiểm tra lại."
      : "Invalid email or password. Please check and try again.";
  }

  if (
    code === "email_not_confirmed" ||
    msg.includes("email not confirmed") ||
    msg.includes("confirm your email")
  ) {
    return vi
      ? "Email của bạn chưa được xác nhận. Vui lòng kiểm tra hộp thư để kích hoạt tài khoản."
      : "Your email address has not been confirmed yet. Please check your inbox to verify your account.";
  }

  if (
    status === 429
  ) {
    return vi
      ? "Thao tác này tạm thời bị giới hạn. Vui lòng thử lại sau."
      : "Too many sign-in attempts. Please wait a moment and try again.";
  }

  if (
    msg.includes("failed to fetch") ||
    msg.includes("networkerror") ||
    msg.includes("load failed") ||
    msg.includes("network request failed") ||
    msg.includes("fetch failed")
  ) {
    return vi
      ? "Không thể kết nối đến máy chủ. Vui lòng kiểm tra kết nối mạng và thử lại."
      : "Unable to reach the server. Please check your network connection and try again.";
  }

  if (code === "user_banned" || msg.includes("user is banned")) {
    return vi
      ? "Tài khoản này hiện tạm khóa quyền đăng nhập. Vui lòng liên hệ quản trị viên."
      : "This account is currently restricted from signing in.";
  }

  if (
    code === "provider_disabled" ||
    code === "email_provider_disabled" ||
    msg.includes("email logins are disabled") ||
    msg.includes("provider is not enabled")
  ) {
    return vi
      ? "Phương thức đăng nhập này hiện chưa được kích hoạt."
      : "This sign-in method is currently unavailable.";
  }

  return (
    fallback ||
    (vi
      ? "Đăng nhập không thành công. Vui lòng kiểm tra lại thông tin và thử lại."
      : "Sign-in failed. Please check your details and try again.")
  );
}

function LoginFormInner({ providers }: { providers: readonly SocialProvider[] }) {
  const { locale, t } = useI18n();
  const vi = locale === "vi";
  const searchParams = useSearchParams();
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [showPassword, setShowPassword] = React.useState(false);
  const [touched, setTouched] = React.useState({ email: false, password: false });
  const [submitted, setSubmitted] = React.useState(false);
  const [oauthLoading, setOauthLoading] = React.useState(false);
  const [resent, setResent] = React.useState(false);
  const request = useAuthRequest();
  const resend = useAuthRequest();
  const emailInputRef = React.useRef<HTMLInputElement>(null);
  const passwordInputRef = React.useRef<HTMLInputElement>(null);

  const configured = isSupabaseConfiguredClient();
  const nextPath = isSafeRelativeRedirect(searchParams.get("next"));
  const callbackCode = searchParams.get("error");
  const socialError = providerErrorKey(callbackCode);
  const callbackError = socialError
    ? t(socialError)
    : mapCallbackError(callbackCode, searchParams.get("error_description"), vi);
  const validEmail = authEmailSchema.safeParse(email).success;
  const validPassword = loginPasswordSchema.safeParse(password).success;
  const emailInvalid = (touched.email || submitted) && !validEmail;
  const passwordInvalid = (touched.password || submitted) && !validPassword;
  const controlsDisabled = !configured || request.busy || oauthLoading;
  const canResend = validEmail && request.error instanceof AuthRequestError
    && request.error.code === "EMAIL_NOT_CONFIRMED";

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (controlsDisabled || request.waiting) return;
    setSubmitted(true);
    setResent(false);
    request.clearError();
    if (!validEmail) {
      emailInputRef.current?.focus();
      return;
    }
    if (!validPassword) {
      passwordInputRef.current?.focus();
      return;
    }
    await request.run(async () => {
      const { userId } = await postEmailAuth({ action: "login", input: { email, password } });
      if (!userId) throw new AuthRequestError("AUTH_FAILED", 422);
      await purgeAllUserClientState(null, userId, { broadcast: false });
      broadcastAuthEvent("account-switch", userId);
      toast.success(vi ? "Đăng nhập thành công." : "Signed in successfully.");
      window.location.assign(nextPath);
    });
  }

  return (
    <Card className="auth-form-sheet">
      <CardHeader>
        <h1 className="text-foreground text-3xl font-semibold tracking-tight">
          {t("auth.loginTitle")}
        </h1>
        <CardDescription>{t("auth.loginSubtitle")}</CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        <AuthError error={request.error} retrySeconds={request.retrySeconds} />
        {!request.error && callbackError && <AuthMessage>{callbackError}</AuthMessage>}
        {canResend && (
          <div className="space-y-2">
            <AuthError error={resend.error} retrySeconds={resend.retrySeconds} />
            {resent && <p role="status" className="text-muted-foreground text-sm">{t("auth.confirmationEmailRequested")}</p>}
            <Button
              type="button"
              variant="outline"
              className="min-h-11 w-full"
              disabled={controlsDisabled || resend.busy || resend.waiting}
              onClick={() => void resend.run(async () => {
                setResent(false);
                await postEmailAuth({ action: "resend", input: { email } });
                setResent(true);
              })}
            >
              {resend.busy && <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" />}
              {t("auth.resendConfirmation")}
            </Button>
          </div>
        )}

        <form method="post" onSubmit={handleSubmit} noValidate className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="login-email">{t("auth.email")}</Label>
            <Input
              ref={emailInputRef}
              id="login-email"
              name="email"
              type="email"
              inputMode="email"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="next"
              required
              placeholder="name@example.com"
              value={email}
              onChange={(e) => { setEmail(e.target.value); request.clearError(); }}
              onBlur={() => setTouched((prev) => ({ ...prev, email: true }))}
              aria-invalid={emailInvalid ? "true" : "false"}
              aria-describedby={emailInvalid ? "login-email-error" : undefined}
              disabled={controlsDisabled}
            />
            {emailInvalid && (
              <p
                id="login-email-error"
                role="alert"
                className="text-destructive flex items-center gap-1.5 text-xs font-medium"
              >
                <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {vi
                    ? "Vui lòng nhập địa chỉ email hợp lệ (VD: ten@example.com)."
                    : "Please enter a valid email address (e.g. you@example.com)."}
                </span>
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="login-password">{t("auth.password")}</Label>
              <Link
                href="/forgot-password"
                prefetch={false}
                className="text-primary inline-flex min-h-11 items-center px-1 text-xs font-medium hover:underline sm:min-h-0 sm:px-0"
              >
                {t("auth.forgotPassword")}
              </Link>
            </div>
            <div className="relative">
              <Input
                ref={passwordInputRef}
                id="login-password"
                name="password"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                enterKeyHint="done"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onBlur={() => setTouched((prev) => ({ ...prev, password: true }))}
                aria-invalid={passwordInvalid ? "true" : "false"}
                aria-describedby={passwordInvalid ? "login-password-error" : undefined}
                disabled={controlsDisabled}
                className="pr-12"
              />
              <button
                type="button"
                disabled={controlsDisabled}
                onClick={() => setShowPassword((prev) => !prev)}
                aria-pressed={showPassword}
                aria-label={
                  showPassword
                    ? vi
                      ? "Ẩn mật khẩu"
                      : "Hide password"
                    : vi
                      ? "Hiện mật khẩu"
                      : "Show password"
                }
                className="text-muted-foreground hover:text-foreground disabled:pointer-events-none disabled:opacity-50 absolute top-1/2 right-0.5 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-md transition-colors sm:h-9 sm:w-9"
              >
                {showPassword ? (
                  <EyeOff className="size-4" aria-hidden="true" />
                ) : (
                  <Eye className="size-4" aria-hidden="true" />
                )}
              </button>
            </div>
            {passwordInvalid && (
              <p
                id="login-password-error"
                role="alert"
                className="text-destructive flex items-center gap-1.5 text-xs font-medium"
              >
                <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {vi ? "Vui lòng nhập mật khẩu." : "Please enter your password."}
                </span>
              </p>
            )}
          </div>

          <Button
            type="submit"
            className="min-h-11 w-full sm:min-h-10"
            disabled={controlsDisabled || request.waiting}
          >
            {request.busy && <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" />}
            <span>{t("nav.signIn")}</span>
          </Button>
        </form>

        <SocialButtons providers={providers} disabled={request.busy} next={nextPath} onBusyChange={setOauthLoading} />
      </CardContent>

      <CardFooter className="justify-center border-t pt-4">
        <p className="text-muted-foreground text-sm">
          {t("auth.noAccount")}{" "}
          <Link
            href="/register"
            prefetch={false}
            className="text-primary font-semibold hover:underline"
          >
            {t("nav.signUp")}
          </Link>
        </p>
      </CardFooter>
    </Card>
  );
}

export function LoginForm({ providers = [] }: { providers?: readonly SocialProvider[] }) {
  return (
    <React.Suspense fallback={<div className="bg-card h-96 rounded-xl border" />}>
      <LoginFormInner providers={providers} />
    </React.Suspense>
  );
}
