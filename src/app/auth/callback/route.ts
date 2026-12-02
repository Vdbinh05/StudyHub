import { NextResponse, type NextRequest } from "next/server";
import { createAuthUpstream } from "@/lib/auth/server-request";
import { getAuthRequestOrigin } from "@/lib/auth/request-origin";
import { authCallbackSchema } from "@/lib/validation/auth";
import { isSafeRelativeRedirect } from "@/lib/security/authz";
import { limitAuthRequest } from "@/lib/security/auth-rate-limit";

function redirectNoStore(url: string): NextResponse {
  const res = NextResponse.redirect(url);
  res.headers.set("Cache-Control", "no-store");
  return res;
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const limited = await limitAuthRequest(request, "callback");
  if (limited) {
    limited.headers.set("Cache-Control", "no-store");
    return limited;
  }

  const { searchParams } = request.nextUrl;
  const origin = getAuthRequestOrigin(request) ?? request.nextUrl.origin;
  const callback = authCallbackSchema.safeParse(Object.fromEntries(searchParams));
  if (!callback.success || !callback.data.code) {
    return redirectNoStore(`${origin}/login?error=auth_callback_failed`);
  }
  const { code, next } = callback.data;
  const safeNext = isSafeRelativeRedirect(next, "/dashboard");

  const { client: supabase } = await createAuthUpstream(request);
  if (!supabase) {
    return redirectNoStore(`${origin}/login?error=supabase_not_configured`);
  }

  const { error } = await supabase.auth.exchangeCodeForSession(code);
  if (!error) {
    return redirectNoStore(`${origin}${safeNext}`);
  }

  return redirectNoStore(`${origin}/login?error=auth_callback_failed`);
}
