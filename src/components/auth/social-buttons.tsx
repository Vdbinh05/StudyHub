"use client";

import * as React from "react";
import { Loader2 } from "lucide-react";
import { AuthError } from "@/components/auth/auth-error";
import { postAuth, useAuthRequest } from "@/components/auth/auth-request";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { useI18n, type TranslationKey } from "@/lib/i18n";
import type { SocialProvider } from "@/lib/validation/auth";

export const providerNames: Record<SocialProvider, string> = {
  google: "Google",
  facebook: "Facebook",
  apple: "Apple",
};

const labels: Record<SocialProvider, TranslationKey> = {
  google: "auth.continueWithGoogle",
  facebook: "auth.continueWithFacebook",
  apple: "auth.continueWithApple",
};

export function providerErrorKey(code: string | null): TranslationKey | null {
  switch (code) {
    case "oauth_cancelled": return "auth.oauthCancelled";
    case "oauth_expired": return "auth.oauthExpired";
    case "oauth_identity_conflict": return "auth.oauthEmailConflict";
    case "oauth_verify_email": return "auth.oauthVerifyEmail";
    case "oauth_unavailable": return "auth.methodUnavailable";
    case "oauth_failed": return "auth.oauthFailed";
    default: return null;
  }
}

export function ProviderMark({ provider }: { provider: SocialProvider }) {
  if (provider === "google") {
    return (
      <svg aria-hidden="true" className="size-[18px] shrink-0" viewBox="0 0 48 48">
        <path fill="#4285F4" d="M43.61 24.46c0-1.36-.12-2.66-.34-3.92H24v7.42h10.97c-.47 2.45-1.86 4.52-3.96 5.92v4.93h6.37c3.73-3.44 5.89-8.51 5.89-14.35Z" />
        <path fill="#34A853" d="M24 44c5.4 0 9.92-1.79 13.24-4.86l-6.37-4.93c-1.76 1.18-4.02 1.88-6.87 1.88-5.22 0-9.66-3.53-11.24-8.27H6.19v5.09A20 20 0 0 0 24 44Z" />
        <path fill="#FBBC05" d="M12.76 27.82a12.03 12.03 0 0 1 0-7.64v-5.09H6.19a20 20 0 0 0 0 17.82l6.57-5.09Z" />
        <path fill="#EA4335" d="M24 11.91c2.94 0 5.58 1.01 7.66 3l5.74-5.74C33.91 5.92 29.4 4 24 4A20 20 0 0 0 6.19 15.09l6.57 5.09c1.58-4.74 6.02-8.27 11.24-8.27Z" />
      </svg>
    );
  }
  if (provider === "facebook") {
    return (
      <svg aria-hidden="true" className="size-[18px] shrink-0" viewBox="0 0 24 24">
        <circle cx="12" cy="12" r="12" fill="#0866FF" />
        <path fill="#fff" d="M16.7 15.47l.53-3.47h-3.32V9.75c0-.95.46-1.87 1.95-1.87h1.51V4.92s-1.37-.23-2.68-.23c-2.74 0-4.54 1.66-4.54 4.67V12H7.1v3.47h3.04v8.38a12.1 12.1 0 0 0 3.76 0v-8.38h2.8Z" />
      </svg>
    );
  }
  return (
    <svg aria-hidden="true" className="size-[18px] shrink-0" viewBox="0 0 24 24">
      <path fill="currentColor" d="M17.05 12.54c.03 3.05 2.68 4.06 2.71 4.08-.02.07-.42 1.45-1.39 2.87-.84 1.23-1.72 2.46-3.1 2.49-1.35.02-1.79-.8-3.34-.8-1.54 0-2.03.78-3.31.82-1.33.05-2.34-1.33-3.19-2.56-1.74-2.52-3.08-7.12-1.29-10.22a4.96 4.96 0 0 1 4.19-2.54c1.32-.03 2.56.89 3.36.89.81 0 2.32-1.1 3.91-.94.67.03 2.54.27 3.73 2.02-1.18.73-2.3 1.99-2.28 3.89ZM14.56 4.95c.71-.86 1.18-2.05 1.05-3.23-1.02.04-2.25.69-2.98 1.54-.65.75-1.22 1.96-1.07 3.11 1.14.09 2.3-.58 3-1.42Z" />
    </svg>
  );
}

export function SocialButtons({
  providers,
  disabled,
  next,
  onBusyChange,
}: {
  providers: readonly SocialProvider[];
  disabled: boolean;
  next?: string;
  onBusyChange: (busy: boolean) => void;
}) {
  const { t } = useI18n();
  const request = useAuthRequest();
  const [active, setActive] = React.useState<SocialProvider | null>(null);
  if (!providers.length) return null;

  async function start(provider: SocialProvider) {
    await request.run(async () => {
      setActive(provider);
      onBusyChange(true);
      try {
        const { url } = await postAuth<{ url: string }>("/auth/oauth", { provider, next });
        window.location.assign(url);
      } finally {
        setActive(null);
        onBusyChange(false);
      }
    });
  }

  return (
    <>
      <div className="relative flex items-center justify-center py-1">
        <Separator />
        <span className="bg-card text-muted-foreground absolute px-2.5 text-xs">{t("auth.or")}</span>
      </div>
      <div className="grid gap-2">
        {providers.map((provider) => (
          <Button
            key={provider}
            type="button"
            variant="outline"
            className="min-h-11 w-full"
            disabled={disabled || request.busy || request.waiting}
            aria-busy={active === provider}
            onClick={() => void start(provider)}
          >
            {active === provider
              ? <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" />
              : <ProviderMark provider={provider} />}
            <span>{t(labels[provider])}</span>
          </Button>
        ))}
      </div>
      <AuthError error={request.error} retrySeconds={request.retrySeconds} />
    </>
  );
}
