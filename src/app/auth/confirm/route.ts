import { NextResponse, type NextRequest } from "next/server";
import { createAuthUpstream } from "@/lib/auth/server-request";
import { getAuthRequestOrigin } from "@/lib/auth/request-origin";
import { authConfirmSchema } from "@/lib/validation/auth";
import { isSafeRelativeRedirect } from "@/lib/security/authz";
import { limitAuthRequest } from "@/lib/security/auth-rate-limit";

function redirectNoStore(url: string): NextResponse {
  const res = NextResponse.redirect(url);
  res.headers.set("Cache-Control", "no-store");
  return res;
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const limited = await limitAuthRequest(request, "confirm");
  if (limited) {
    limited.headers.set("Cache-Control", "no-store");
    return limited;
  }

  const { searchParams } = request.nextUrl;
  const origin = getAuthRequestOrigin(request) ?? request.nextUrl.origin;
  const input = authConfirmSchema.safeParse(Object.fromEntries(searchParams));
  if (!input.success) return redirectNoStore(`${origin}/login?error=confirmation_failed`);
  const { token_hash, type, next } = input.data;
  const safeNext = isSafeRelativeRedirect(next, "/dashboard");

  const { client: supabase } = await createAuthUpstream(request);
  if (!supabase) {
    return redirectNoStore(`${origin}/login?error=supabase_not_configured`);
  }

  const { error } = await supabase.auth.verifyOtp({ type, token_hash });
  if (!error) {
    if (type === "recovery") return redirectNoStore(`${origin}/reset-password`);
    return redirectNoStore(`${origin}${safeNext}`);
  }

  return redirectNoStore(`${origin}/login?error=confirmation_failed`);
}
