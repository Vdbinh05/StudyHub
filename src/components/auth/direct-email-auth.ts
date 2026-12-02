"use client";

import { createBrowserClient } from "@supabase/ssr";
import type { AuthError } from "@supabase/supabase-js";
import { AuthRequestError } from "@/components/auth/auth-request";
import { authErrorResult, maskMailAccountError } from "@/lib/auth/auth-result";
import { registerWithEmail, sendAuthEmail, type EmailAuthRequest } from "@/lib/auth/email";
import { parseRetryAfter } from "@/lib/auth/retry-after";
import { getSupabaseEnv } from "@/lib/supabase/env";
import type { Database } from "@/types/database";

export async function submitDirectEmailAuth(request: EmailAuthRequest): Promise<{ userId: string | null }> {
  const env = getSupabaseEnv();
  if (!env) throw new AuthRequestError("SUPABASE_NOT_CONFIGURED", 503);

  let retryAfter: number | undefined;
  let limited = false;
  const client = createBrowserClient<Database>(env.url, env.publishableKey, {
    isSingleton: false,
    cookieOptions: { secure: window.location.protocol === "https:" },
    global: {
      fetch: async (input, init) => {
        const response = await fetch(input, init);
        if (response.status === 429) {
          limited = true;
          retryAfter = parseRetryAfter(response.headers.get("Retry-After"));
        }
        return response;
      },
    },
  });
  function report(error: AuthError): never {
    const { code, status } = authErrorResult(error, limited, request.action);
    throw new AuthRequestError(code, status, retryAfter);
  }

  const origin = window.location.origin;
  const email = request.input.email.trim().toLowerCase();
  try {
    switch (request.action) {
      case "register": {
        const { data, error } = await registerWithEmail(client.auth, request.input, origin);
        if (error?.code === "user_already_exists" || error?.code === "email_exists") return { userId: null };
        if (error) report(error);
        return { userId: data.session?.user.id ?? null };
      }
      case "login": {
        const { data, error } = await client.auth.signInWithPassword({ email, password: request.input.password });
        if (error) report(error);
        if (!data.session) throw new AuthRequestError("AUTH_FAILED", 422);
        return { userId: data.session.user.id };
      }
      default: {
        const { error } = await sendAuthEmail(client.auth, request.action, email, origin);
        if (error && !maskMailAccountError(error)) report(error);
        return { userId: null };
      }
    }
  } finally {
    await client.auth.dispose();
  }
}
