import { authPost, safeAuthError } from "@/lib/auth/server-request";
import { maskMailAccountError } from "@/lib/auth/auth-result";
import { sendAuthEmail } from "@/lib/auth/email";
import { limitAuthTarget } from "@/lib/security/auth-rate-limit";
import { apiSuccess } from "@/lib/security/errors";
import { authEmailRequestSchema } from "@/lib/validation/auth";

export const POST = authPost("recovery", authEmailRequestSchema, async ({ email }, supabase, request, upstream) => {
  const limited = await limitAuthTarget(request, "recovery", email);
  if (limited) return limited;
  if (upstream.useBrowserTransport) return apiSuccess({ transport: "browser" });

  const { error } = await sendAuthEmail(supabase.auth, "recovery", email, upstream.origin);
  if (error && !maskMailAccountError(error)) return safeAuthError(error, upstream, "recovery");
  return apiSuccess({});
});
