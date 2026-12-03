import { connectedIdentities, isManualIdentityLinkingVerified } from "@/lib/auth/connections";
import { authPost, safeAuthError } from "@/lib/auth/server-request";
import { limitAuthTarget } from "@/lib/security/auth-rate-limit";
import { apiError, apiSuccess } from "@/lib/security/errors";
import { unlinkIdentitySchema } from "@/lib/validation/auth";

export const POST = authPost("disconnect", unlinkIdentitySchema, async ({ identityId }, supabase, request, upstream) => {
  if (!isManualIdentityLinkingVerified()) {
    return apiError("AUTH_METHOD_UNAVAILABLE", "Manual account linking is unavailable.", 503);
  }
  const { data: { user } } = await supabase.auth.getUser();
  if (!user || user.is_anonymous) return apiError("AUTH_REQUIRED", "Sign in to manage accounts.", 401);

  const limited = await limitAuthTarget(request, "disconnect", user.id);
  if (limited) return limited;
  const connections = connectedIdentities(user);
  if (!connections.identities.some((identity) => identity.id === identityId)) {
    return apiError("NOT_FOUND", "Connected account not found.", 404);
  }
  // Keep a stable, independently recoverable method even if two tabs
  // request unlinking different providers concurrently.
  if (!connections.hasEmailFallback) {
    return apiError("LAST_AUTH_METHOD", "A confirmed email sign-in method is required.", 409);
  }
  const identity = user.identities?.find((candidate) => candidate.identity_id === identityId);
  if (!identity) return apiError("NOT_FOUND", "Connected account not found.", 404);
  const { error } = await supabase.auth.unlinkIdentity(identity);
  if (error) return safeAuthError(error, upstream, "disconnect");
  return apiSuccess({
    ...connections,
    identities: connections.identities.filter((candidate) => candidate.id !== identityId),
  });
});
