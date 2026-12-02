import { authPost, safeAuthError } from "@/lib/auth/server-request";
import { limitAuthTarget } from "@/lib/security/auth-rate-limit";
import { apiError, apiSuccess } from "@/lib/security/errors";
import { authLoginRequestSchema } from "@/lib/validation/auth";

export const POST = authPost("login", authLoginRequestSchema, async (input, supabase, request, upstream) => {
  const limited = await limitAuthTarget(request, "login", input.email);
  if (limited) return limited;
  if (upstream.useBrowserTransport) return apiSuccess({ transport: "browser" });

  const { data, error } = await supabase.auth.signInWithPassword(input);
  if (error) return safeAuthError(error, upstream, "login");
  if (!data.session) return apiError("AUTH_FAILED", "Unable to sign in.", 422);
  return apiSuccess({ userId: data.session.user.id });
});
