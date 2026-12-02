import type { NextRequest, NextResponse } from "next/server";
import { createAuthUpstream } from "@/lib/auth/server-request";
import { getSocialProviders } from "@/lib/auth/social-config";
import {
  authRedirect,
  CONNECTED_ACCOUNTS_PATH,
  OAUTH_CALLBACK,
  OAUTH_COOKIE,
  oauthFailureCode,
  readOAuthTransaction,
} from "@/lib/auth/social-flow";
import { limitAuthRequest } from "@/lib/security/auth-rate-limit";
import { isSafeRelativeRedirect } from "@/lib/security/authz";
import { authCallbackSchema } from "@/lib/validation/auth";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const limited = await limitAuthRequest(request, "social_callback");
  if (limited) return limited;

  const transaction = readOAuthTransaction(request.cookies.get(OAUTH_COOKIE)?.value);
  function finish(path: string): NextResponse {
    const response = authRedirect(request, path);
    response.cookies.set(OAUTH_COOKIE, "", { path: OAUTH_CALLBACK, maxAge: 0 });
    return response;
  }
  function fail(reason: string): NextResponse {
    return finish(transaction?.userId
      ? `${CONNECTED_ACCOUNTS_PATH}&auth_error=${reason}`
      : `/login?error=${reason}`);
  }

  const callback = authCallbackSchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!transaction || !callback.success) return fail("oauth_expired");
  const { code, error, error_code: errorCode } = callback.data;
  if (!code || error || errorCode) return fail(oauthFailureCode(error, errorCode));
  if (!(await getSocialProviders()).includes(transaction.provider)) return fail("oauth_unavailable");

  const { client: supabase } = await createAuthUpstream(request);
  if (!supabase) return fail("oauth_unavailable");
  if (transaction.userId) {
    const { data: { user } } = await supabase.auth.getUser();
    if (user?.id !== transaction.userId) return fail("oauth_expired");
  }

  const result = await supabase.auth.exchangeCodeForSession(code, { flowId: transaction.flowId });
  if (result.error) return fail(oauthFailureCode(undefined, result.error.code));
  if (transaction.userId && result.data.user.id !== transaction.userId) {
    await supabase.auth.signOut({ scope: "local" });
    return fail("oauth_expired");
  }
  return finish(transaction.userId
    ? `${CONNECTED_ACCOUNTS_PATH}&auth_linked=1`
    : isSafeRelativeRedirect(transaction.next));
}
