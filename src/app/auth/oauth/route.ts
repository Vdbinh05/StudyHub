import { isManualIdentityLinkingVerified } from "@/lib/auth/connections";
import { authPost, safeAuthError } from "@/lib/auth/server-request";
import { getSocialProviders } from "@/lib/auth/social-config";
import { allowedOAuthStartUrl, CONNECTED_ACCOUNTS_PATH, OAUTH_CALLBACK, OAUTH_COOKIE } from "@/lib/auth/social-flow";
import { limitAuthTarget } from "@/lib/security/auth-rate-limit";
import { isSafeRelativeRedirect } from "@/lib/security/authz";
import { apiError, apiSuccess } from "@/lib/security/errors";
import { oauthStartSchema } from "@/lib/validation/auth";

export const POST = authPost("social", oauthStartSchema, async ({ provider, mode, next }, supabase, request, upstream) => {
  if (!(await getSocialProviders()).includes(provider)) {
    return apiError("AUTH_METHOD_UNAVAILABLE", "This authentication method is unavailable.", 503);
  }

  const linking = mode === "link";
  let userId: string | null = null;
  if (linking) {
    if (!isManualIdentityLinkingVerified()) {
      return apiError("AUTH_METHOD_UNAVAILABLE", "Manual account linking is unavailable.", 503);
    }
    const { data: { user } } = await supabase.auth.getUser();
    if (!user || user.is_anonymous) return apiError("AUTH_REQUIRED", "Sign in before linking an account.", 401);
    const limited = await limitAuthTarget(request, "social", user.id);
    if (limited) return limited;
    userId = user.id;
  }

  const options = {
    redirectTo: new URL(OAUTH_CALLBACK, upstream.origin).href,
    skipBrowserRedirect: true,
    // Ask Google for an ID token so GoTrue can verify the Workspace hd claim.
    ...(provider === "google" ? { scopes: "openid" } : {}),
  };
  const result = linking
    ? await supabase.auth.linkIdentity({ provider, options })
    : await supabase.auth.signInWithOAuth({ provider, options });
  if (result.error) return safeAuthError(result.error, upstream, "social");
  const { url, flowId } = result.data;
  if (!url || !flowId || !allowedOAuthStartUrl(url, provider, linking)) {
    return apiError("AUTH_UNAVAILABLE", "Unable to start authentication.", 503);
  }
  const response = apiSuccess({ url });
  response.cookies.set(OAUTH_COOKIE, JSON.stringify({
    flowId,
    provider,
    next: linking ? CONNECTED_ACCOUNTS_PATH : isSafeRelativeRedirect(next),
    userId,
  }), {
    path: OAUTH_CALLBACK,
    maxAge: 600,
    sameSite: "lax",
    secure: upstream.origin.startsWith("https://"),
    httpOnly: true,
  });
  return response;
});
