import { authPost, safeAuthError } from "@/lib/auth/server-request";
import { registerWithEmail } from "@/lib/auth/email";
import { limitAuthTarget } from "@/lib/security/auth-rate-limit";
import { apiSuccess } from "@/lib/security/errors";
import { authRegistrationRequestSchema } from "@/lib/validation/auth";

export const POST = authPost("register", authRegistrationRequestSchema, async (input, supabase, request, upstream) => {
  const limited = await limitAuthTarget(request, "register", input.email);
  if (limited) return limited;
  if (upstream.useBrowserTransport) return apiSuccess({ transport: "browser" });

  const { data, error } = await registerWithEmail(supabase.auth, input, upstream.origin);
  if (error?.code === "user_already_exists" || error?.code === "email_exists") {
    return apiSuccess({ userId: null });
  }
  if (error) return safeAuthError(error, upstream, "register");
  return apiSuccess({ userId: data.session?.user.id ?? null });
});
