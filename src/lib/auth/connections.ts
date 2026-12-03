import "server-only";

import type { User } from "@supabase/supabase-js";
import { oauthProviderSchema, type SocialProvider } from "@/lib/validation/auth";

export interface ConnectedIdentity {
  id: string;
  provider: SocialProvider;
}

export interface ConnectedIdentities {
  identities: ConnectedIdentity[];
  hasEmailFallback: boolean;
  manualLinkingAvailable: boolean;
}

export function isManualIdentityLinkingVerified(): boolean {
  return process.env.STUDYHUB_MANUAL_IDENTITY_LINKING_VERIFIED === "true";
}

export function connectedIdentities(user: User): ConnectedIdentities {
  const identities = (user.identities ?? []).flatMap((identity) => {
    const provider = oauthProviderSchema.safeParse(identity.provider);
    return provider.success ? [{ provider: provider.data, id: identity.identity_id }] : [];
  });
  return {
    identities,
    hasEmailFallback: Boolean(user.email_confirmed_at && user.email
      && user.identities?.some((identity) => identity.provider === "email")),
    manualLinkingAvailable: isManualIdentityLinkingVerified(),
  };
}
