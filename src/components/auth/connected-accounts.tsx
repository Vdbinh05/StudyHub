"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link2, Loader2 } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { AuthError, AuthMessage } from "@/components/auth/auth-error";
import { postAuth, useAuthRequest } from "@/components/auth/auth-request";
import { ProviderMark, providerErrorKey, providerNames } from "@/components/auth/social-buttons";
import { apiFetch } from "@/components/layout/api-client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { ConnectedIdentities } from "@/lib/auth/connections";
import { useI18n } from "@/lib/i18n";
import type { SocialProvider } from "@/lib/validation/auth";

export function ConnectedAccounts({ providers }: { providers: readonly SocialProvider[] }) {
  const { t } = useI18n();
  const params = useSearchParams();
  const callbackError = providerErrorKey(params.get("auth_error"));
  const request = useAuthRequest();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["connected-accounts"],
    queryFn: ({ signal }) => apiFetch<ConnectedIdentities>("/auth/connections", { signal }).then((response) => response.data),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });

  async function connect(provider: SocialProvider) {
    if (!window.confirm(t("auth.linkConfirmation", { provider: providerNames[provider] }))) return;
    await request.run(async () => {
      const { url } = await postAuth<{ url: string }>("/auth/oauth", { provider, mode: "link" });
      window.location.assign(url);
    });
  }

  async function disconnect(provider: SocialProvider, identityId: string) {
    if (!window.confirm(t("auth.unlinkConfirmation", { provider: providerNames[provider] }))) return;
    await request.run(async () => {
      const identities = await postAuth<ConnectedIdentities>("/auth/connections/remove", { identityId });
      queryClient.setQueryData(["connected-accounts"], identities);
    });
  }

  const pending = query.isPending || request.busy;
  const disabled = pending || query.isError || request.waiting;
  const connections = query.data;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Link2 className="size-4" aria-hidden="true" />
          {t("auth.connectedAccounts")}
        </CardTitle>
        <CardDescription>{t("auth.connectedAccountsDesc")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3" aria-busy={pending}>
        {callbackError && <AuthMessage>{t(callbackError)}</AuthMessage>}
        {params.get("auth_linked") === "1" && <p role="status" className="text-muted-foreground text-sm">{t("auth.providerLinked")}</p>}
        <AuthError error={query.error ?? request.error} retrySeconds={request.retrySeconds} />
        {query.isError && (
          <Button type="button" variant="outline" className="min-h-11" onClick={() => void query.refetch()}>
            {t("common.retry")}
          </Button>
        )}
        {pending && <Loader2 className="text-muted-foreground size-4 motion-safe:animate-spin" aria-hidden="true" />}
        {connections?.identities.map((identity) => (
          <div key={identity.id} className="flex flex-wrap items-center justify-between gap-2">
            <p className="flex items-center gap-2 text-sm">
              <ProviderMark provider={identity.provider} />
              {providerNames[identity.provider]} · {t("auth.linkedProvider")}
            </p>
            {connections.manualLinkingAvailable && (
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                disabled={disabled || !connections.hasEmailFallback}
                onClick={() => void disconnect(identity.provider, identity.id)}
              >
                {t("auth.disconnectProvider", { provider: providerNames[identity.provider] })}
              </Button>
            )}
          </div>
        ))}
        {connections?.manualLinkingAvailable && connections.identities.length > 0 && !connections.hasEmailFallback && (
          <p className="text-muted-foreground text-sm">{t("auth.keepAuthMethod")}</p>
        )}
        {connections?.manualLinkingAvailable && providers.filter((provider) => !connections.identities.some((identity) => identity.provider === provider)).map((provider) => (
          <Button key={provider} type="button" variant="outline" className="mr-2 min-h-11" disabled={disabled} onClick={() => void connect(provider)}>
            <ProviderMark provider={provider} />
            {t("auth.connectProvider", { provider: providerNames[provider] })}
          </Button>
        ))}
      </CardContent>
    </Card>
  );
}
