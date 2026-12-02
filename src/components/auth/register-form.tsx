"use client";

import * as React from "react";
import Link from "next/link";
import { AlertCircle, CheckCircle2, Eye, EyeOff, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { AuthError } from "@/components/auth/auth-error";
import { AuthRequestError, postEmailAuth, useAuthRequest } from "@/components/auth/auth-request";
import { SocialButtons } from "@/components/auth/social-buttons";
import { isSupabaseConfiguredClient } from "@/components/layout/api-client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { broadcastAuthEvent, purgeAllUserClientState } from "@/lib/auth/client-session-cleanup";
import { useI18n } from "@/lib/i18n";
import {
  authEmailSchema,
  registrationNameSchema,
  registrationPasswordSchema,
  registrationUsernameSchema,
  type SocialProvider,
} from "@/lib/validation/auth";

type RegisterField = "displayName" | "username" | "email" | "password" | "confirmPassword";

export function RegisterForm({ providers = [] }: { providers?: readonly SocialProvider[] }) {
  const { locale, t } = useI18n();
  const vi = locale === "vi";
  const [displayName, setDisplayName] = React.useState("");
  const [username, setUsername] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [confirmPassword, setConfirmPassword] = React.useState("");
  const [showPassword, setShowPassword] = React.useState(false);
  const [touched, setTouched] = React.useState<Partial<Record<RegisterField, boolean>>>({});
  const [submitted, setSubmitted] = React.useState(false);
  const [oauthLoading, setOauthLoading] = React.useState(false);
  const [verificationSent, setVerificationSent] = React.useState(false);
  const [resent, setResent] = React.useState(false);
  const request = useAuthRequest();
  const resend = useAuthRequest();

  const displayNameRef = React.useRef<HTMLInputElement>(null);
  const usernameRef = React.useRef<HTMLInputElement>(null);
  const emailRef = React.useRef<HTMLInputElement>(null);
  const passwordRef = React.useRef<HTMLInputElement>(null);
  const confirmPasswordRef = React.useRef<HTMLInputElement>(null);
  const controlsDisabled = !isSupabaseConfiguredClient() || request.busy || oauthLoading;

  const invalid = {
    displayName: !registrationNameSchema.safeParse(displayName).success,
    username: !registrationUsernameSchema.safeParse(username).success,
    email: !authEmailSchema.safeParse(email).success,
    password: !registrationPasswordSchema.safeParse(password).success,
    confirmPassword: password !== confirmPassword || !confirmPassword,
  };
  const fieldError = request.error instanceof AuthRequestError && request.error.status === 422
    && ["INVALID_EMAIL", "WEAK_PASSWORD"].includes(request.error.code)
    ? request.error.code
    : null;

  function markTouched(field: RegisterField) {
    setTouched((previous) => ({ ...previous, [field]: true }));
  }

  function showInvalid(field: RegisterField): boolean {
    return Boolean((submitted || touched[field]) && invalid[field]);
  }

  const displayNameInvalid = showInvalid("displayName");
  const usernameInvalid = showInvalid("username");
  const emailInvalid = showInvalid("email") || fieldError === "INVALID_EMAIL";
  const passwordInvalid = showInvalid("password") || fieldError === "WEAK_PASSWORD";
  const confirmationInvalid = showInvalid("confirmPassword");

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (controlsDisabled || request.waiting) return;
    setSubmitted(true);
    request.clearError();
    const fields = { displayName: displayNameRef, username: usernameRef, email: emailRef, password: passwordRef, confirmPassword: confirmPasswordRef };
    const firstInvalid = (Object.keys(fields) as RegisterField[]).find((field) => invalid[field]);
    if (firstInvalid) {
      fields[firstInvalid].current?.focus();
      return;
    }

    await request.run(async () => {
      const { userId } = await postEmailAuth({
        action: "register",
        input: { displayName, username, email, password, confirmPassword },
      });
      if (!userId) {
        setVerificationSent(true);
        return;
      }

      await purgeAllUserClientState(null, userId, { broadcast: false });
      broadcastAuthEvent("account-switch", userId);
      toast.success(vi ? "Tạo tài khoản thành công!" : "Account created successfully!");
      window.location.replace("/dashboard");
    });
  }

  if (verificationSent) {
    return (
      <Card className="auth-form-sheet">
        <CardHeader>
          <div className="bg-success-subtle text-success-subtle-foreground mb-2 flex size-10 items-center justify-center rounded-lg">
            <CheckCircle2 className="size-5" aria-hidden="true" />
          </div>
          <h1 className="text-foreground text-3xl font-semibold tracking-tight">
            {vi ? "Kiểm tra email để xác nhận" : "Check your email to confirm"}
          </h1>
          <CardDescription>
            {t("auth.confirmationEmailRequested")}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <AuthError error={resend.error} retrySeconds={resend.retrySeconds} />
          {resent && <p role="status" className="text-muted-foreground text-sm">{t("auth.confirmationEmailRequested")}</p>}
          <Button
            type="button"
            variant="outline"
            className="min-h-11 w-full"
            disabled={resend.busy || resend.waiting}
            onClick={() => void resend.run(async () => {
              setResent(false);
              await postEmailAuth({ action: "resend", input: { email } });
              setResent(true);
            })}
          >
            {resend.busy && <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" />}
            {t("auth.resendConfirmation")}
          </Button>
        </CardContent>
        <CardFooter>
          <Button asChild variant="outline" className="min-h-11 w-full">
            <Link href="/login">{t("nav.signIn")}</Link>
          </Button>
        </CardFooter>
      </Card>
    );
  }

  return (
    <Card className="auth-form-sheet">
      <CardHeader>
        <h1 className="text-foreground text-3xl font-semibold tracking-tight">
          {t("auth.signupTitle")}
        </h1>
        <CardDescription>{t("auth.signupSubtitle")}</CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        <AuthError error={fieldError ? null : request.error} retrySeconds={request.retrySeconds} />

        <form method="post" onSubmit={handleSubmit} noValidate className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="register-name">{t("auth.displayName")}</Label>
            <Input
              ref={displayNameRef}
              id="register-name"
              name="name"
              type="text"
              autoComplete="name"
              enterKeyHint="next"
              required
              placeholder={vi ? "Nguyễn Văn A" : "Alex Nguyen"}
              maxLength={100}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              onBlur={() => markTouched("displayName")}
              aria-invalid={displayNameInvalid ? "true" : "false"}
              aria-describedby={displayNameInvalid ? "register-name-error" : undefined}
              disabled={controlsDisabled}
            />
            {displayNameInvalid && (
              <p
                id="register-name-error"
                role="alert"
                className="text-destructive flex items-center gap-1.5 text-xs font-medium"
              >
                <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {vi
                    ? "Tên hiển thị cần từ 2 đến 100 ký tự."
                    : "Display name must be between 2 and 100 characters."}
                </span>
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="register-username">
              {t("auth.username")}{" "}
              <span className="text-muted-foreground font-normal">
                ({vi ? "tùy chọn" : "optional"})
              </span>
            </Label>
            <p id="register-username-hint" className="text-muted-foreground text-xs">
              {vi
                ? "3–30 ký tự gồm chữ thường không dấu, số và dấu gạch dưới (_)."
                : "3–30 lowercase letters, numbers, or underscores (_)."}
            </p>
            <Input
              ref={usernameRef}
              id="register-username"
              name="handle"
              type="text"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="next"
              placeholder="minh_study"
              maxLength={30}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              onBlur={() => markTouched("username")}
              aria-invalid={usernameInvalid ? "true" : "false"}
              aria-describedby={
                usernameInvalid
                  ? "register-username-hint register-username-error"
                  : "register-username-hint"
              }
              disabled={controlsDisabled}
            />
            {usernameInvalid && (
              <p
                id="register-username-error"
                role="alert"
                className="text-destructive flex items-center gap-1.5 text-xs font-medium"
              >
                <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {vi
                    ? "Username chỉ gồm chữ không dấu, số và dấu gạch dưới _ (3–30 ký tự)."
                    : "Use 3–30 letters, numbers, or underscores (_)."}
                </span>
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="register-email">{t("auth.email")}</Label>
            <Input
              ref={emailRef}
              id="register-email"
              name="email"
              type="email"
              inputMode="email"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="next"
              required
              placeholder="name@example.com"
              maxLength={254}
              value={email}
              onChange={(e) => { setEmail(e.target.value); request.clearError(); }}
              onBlur={() => markTouched("email")}
              aria-invalid={emailInvalid ? "true" : "false"}
              aria-describedby={emailInvalid ? "register-email-error" : undefined}
              disabled={controlsDisabled}
            />
            {emailInvalid && (
              <p
                id="register-email-error"
                role="alert"
                className="text-destructive flex items-center gap-1.5 text-xs font-medium"
              >
                <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {t("auth.invalidEmail")}
                </span>
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="register-password">{t("auth.password")}</Label>
            <p id="register-password-rules" className="text-muted-foreground text-xs">
              {vi
                ? "Tối thiểu 8 ký tự. Khuyến nghị dùng trình quản lý mật khẩu."
                : "At least 8 characters. Password managers and pasting are supported."}
            </p>
            <div className="relative">
              <Input
                ref={passwordRef}
                id="register-password"
                name="new-password"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                enterKeyHint="next"
                required
                minLength={8}
                maxLength={72}
                value={password}
                onChange={(e) => { setPassword(e.target.value); request.clearError(); }}
                onBlur={() => markTouched("password")}
                aria-invalid={passwordInvalid ? "true" : "false"}
                aria-describedby={
                  passwordInvalid
                    ? "register-password-rules register-password-error"
                    : "register-password-rules"
                }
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
                id="register-password-error"
                role="alert"
                className="text-destructive flex items-center gap-1.5 text-xs font-medium"
              >
                <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {fieldError === "WEAK_PASSWORD" || password.length >= 8
                    ? t("auth.weakPassword")
                    : vi ? "Mật khẩu phải có ít nhất 8 ký tự." : "Password must be at least 8 characters."}
                </span>
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="register-confirm-password">{t("auth.confirmPassword")}</Label>
            <Input
              ref={confirmPasswordRef}
              id="register-confirm-password"
              name="confirm-password"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              enterKeyHint="done"
              required
              maxLength={72}
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              onBlur={() => markTouched("confirmPassword")}
              aria-invalid={confirmationInvalid}
              aria-describedby={confirmationInvalid ? "register-confirm-password-error" : undefined}
              disabled={controlsDisabled}
            />
            {confirmationInvalid && (
              <p id="register-confirm-password-error" role="alert" className="text-destructive flex items-center gap-1.5 text-xs font-medium">
                <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                {t("auth.passwordsDoNotMatch")}
              </p>
            )}
          </div>

          <Button
            type="submit"
            className="min-h-11 w-full sm:min-h-10"
            disabled={controlsDisabled || request.waiting}
          >
            {request.busy && <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" />}
            <span>{vi ? "Tạo tài khoản" : "Create account"}</span>
          </Button>
        </form>

        <SocialButtons providers={providers} disabled={request.busy} onBusyChange={setOauthLoading} />
      </CardContent>

      <CardFooter className="justify-center border-t pt-4">
        <p className="text-muted-foreground text-sm">
          {t("auth.haveAccount")}{" "}
          <Link href="/login" className="text-primary font-semibold hover:underline">
            {t("nav.signIn")}
          </Link>
        </p>
      </CardFooter>
    </Card>
  );
}
