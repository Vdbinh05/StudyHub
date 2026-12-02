import "server-only";

import { getSupabaseEnv } from "@/lib/supabase/env";
import { oauthProviderSchema, type SocialProvider } from "@/lib/validation/auth";

export async function getSocialProviders(): Promise<SocialProvider[]> {
  // Enabling a hosted provider alone would allow GoTrue to automatically
  // attach a new provider identity to an existing matching email.
  if (process.env.STUDYHUB_SOCIAL_IDENTITY_POLICY_VERIFIED !== "true") return [];
  const selected = (process.env.STUDYHUB_SOCIAL_AUTH_PROVIDERS ?? "").split(",").map((entry) => entry.trim());
  const permitted = oauthProviderSchema.options.filter((provider) => selected.includes(provider));
  const env = getSupabaseEnv();
  if (!env || !permitted.length) return [];

  try {
    const response = await fetch(new URL("/auth/v1/settings", env.url), {
      headers: { apikey: env.publishableKey },
      next: { revalidate: 60 },
    });
    if (!response.ok) return [];
    const settings = (await response.json()) as { external?: Record<string, unknown> };
    return permitted.filter((provider) => settings.external?.[provider] === true);
  } catch {
    return [];
  }
}
