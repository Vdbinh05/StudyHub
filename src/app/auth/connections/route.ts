import type { NextResponse } from "next/server";
import { connectedIdentities } from "@/lib/auth/connections";
import { createAuthUpstream } from "@/lib/auth/server-request";
import { apiError, apiSuccess, supabaseNotConfiguredResponse } from "@/lib/security/errors";

export async function GET(request: Request): Promise<NextResponse> {
  const { client } = await createAuthUpstream(request);
  if (!client) return supabaseNotConfiguredResponse();
  const { data: { user } } = await client.auth.getUser();
  if (!user || user.is_anonymous) return apiError("AUTH_REQUIRED", "Sign in to manage accounts.", 401);
  return apiSuccess(connectedIdentities(user));
}
