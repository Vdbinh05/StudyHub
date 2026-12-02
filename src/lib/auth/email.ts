import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";
import type { Database } from "@/types/database";
import type { authLoginRequestSchema, authRegistrationRequestSchema } from "@/lib/validation/auth";

type Auth = SupabaseClient<Database>["auth"];

export type EmailAuthRequest =
  | { action: "login"; input: z.input<typeof authLoginRequestSchema> }
  | { action: "register"; input: z.input<typeof authRegistrationRequestSchema> }
  | { action: "recovery" | "resend"; input: { email: string } };

export async function sendAuthEmail(auth: Auth, action: "recovery" | "resend", email: string, origin: string) {
  if (action === "recovery") {
    const redirectTo = new URL("/auth/callback?next=/reset-password", origin).href;
    return auth.resetPasswordForEmail(email, { redirectTo });
  }
  const callback = new URL("/auth/callback", origin).href;
  return auth.resend({ type: "signup", email, options: { emailRedirectTo: callback } });
}

export function registerWithEmail(auth: Auth, input: z.input<typeof authRegistrationRequestSchema>, origin: string) {
  return auth.signUp({
    email: input.email.trim().toLowerCase(),
    password: input.password,
    options: {
      emailRedirectTo: new URL("/auth/callback", origin).href,
      data: {
        display_name: input.displayName.trim(),
        username: input.username?.trim().toLowerCase() || undefined,
      },
    },
  });
}
