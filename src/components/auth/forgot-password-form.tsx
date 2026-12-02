"use client";

import * as React from "react";
import Link from "next/link";
import { AlertCircle, ArrowLeft, CheckCircle2, Loader2 } from "lucide-react";
import { AuthError } from "@/components/auth/auth-error";
import { postEmailAuth, useAuthRequest } from "@/components/auth/auth-request";
import { isSupabaseConfiguredClient } from "@/components/layout/api-client";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useI18n } from "@/lib/i18n";
import { authEmailSchema } from "@/lib/validation/auth";

export function ForgotPasswordForm() {
  const { locale, t } = useI18n();
  const vi = locale === "vi";

  const [email, setEmail] = React.useState("");
  const [touched, setTouched] = React.useState(false);
  const [submitted, setSubmitted] = React.useState(false);
  const [sent, setSent] = React.useState(false);
  const request = useAuthRequest();

  const emailRef = React.useRef<HTMLInputElement>(null);

  const configured = isSupabaseConfiguredClient();
  const validEmail = authEmailSchema.safeParse(email).success;
  const emailInvalid = (touched || submitted) && !validEmail;

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!configured || request.waiting) return;
    setSubmitted(true);
    request.clearError();

    if (!validEmail) {
      emailRef.current?.focus();
      return;
    }

    await request.run(async () => {
      await postEmailAuth({ action: "recovery", input: { email } });
      setSent(true);
    });
  };

  if (sent) {
    return (
      <Card>
        <CardHeader>
          <div className="bg-success-subtle text-success-subtle-foreground mb-2 flex size-10 items-center justify-center rounded-lg">
            <CheckCircle2 className="size-5" aria-hidden="true" />
          </div>
          <h1 className="text-foreground text-3xl font-semibold tracking-tight">
            {t("auth.resetPasswordTitle")}
          </h1>
          <CardDescription>{t("auth.resetPasswordSent")}</CardDescription>
        </CardHeader>
        <CardFooter>
          <Button asChild variant="outline" className="w-full">
            <Link href="/login">
              <ArrowLeft className="size-4" aria-hidden="true" />
              <span>{t("nav.signIn")}</span>
            </Link>
          </Button>
        </CardFooter>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <h1 className="text-foreground text-3xl font-semibold tracking-tight">
          {t("auth.resetPasswordTitle")}
        </h1>
        <CardDescription>
          {vi
            ? "Nhập email đã đăng ký để nhận liên kết đặt lại mật khẩu."
            : "Enter your account email to receive a password reset link."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <AuthError error={request.error} retrySeconds={request.retrySeconds} />
        <form method="post" onSubmit={handleSubmit} noValidate className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="forgot-email">{t("auth.email")}</Label>
            <Input
              ref={emailRef}
              id="forgot-email"
              name="email"
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="send"
              required
              placeholder="name@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              onBlur={() => setTouched(true)}
              aria-invalid={emailInvalid ? "true" : "false"}
              aria-describedby={emailInvalid ? "forgot-email-error" : undefined}
              disabled={!configured || request.busy}
            />
            {emailInvalid && (
              <p
                id="forgot-email-error"
                role="alert"
                className="text-destructive flex items-center gap-1.5 text-xs font-medium"
              >
                <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {vi
                    ? "Vui lòng nhập địa chỉ email hợp lệ."
                    : "Please enter a valid email address."}
                </span>
              </p>
            )}
          </div>
          <Button
            type="submit"
            className="min-h-11 w-full sm:min-h-10"
            disabled={!configured || request.busy || request.waiting}
          >
            {request.busy && <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" />}
            <span>{vi ? "Gửi liên kết đặt lại" : "Send reset link"}</span>
          </Button>
        </form>
      </CardContent>
      <CardFooter className="justify-center border-t pt-4">
        <Link
          href="/login"
          className="text-muted-foreground hover:text-foreground inline-flex min-h-11 items-center gap-1.5 text-sm font-medium sm:min-h-0"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          <span>{vi ? "Quay lại đăng nhập" : "Back to sign in"}</span>
        </Link>
      </CardFooter>
    </Card>
  );
}
