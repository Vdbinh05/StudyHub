import { z } from "zod";

export const authEmailSchema = z.string().trim().max(254).email().toLowerCase();
export const registrationNameSchema = z.string().trim().min(2).max(100);
export const registrationUsernameSchema = z.string().trim().toLowerCase().regex(/^(?:[a-z0-9_]{3,30})?$/);
export const registrationPasswordSchema = z.string().min(8).refine(
  (value) => new TextEncoder().encode(value).byteLength <= 72,
  "Password must be 72 UTF-8 bytes or fewer.",
);
export const loginPasswordSchema = z.string().min(1).max(1024);

export const authEmailRequestSchema = z.object({ email: authEmailSchema });

export const authLoginRequestSchema = authEmailRequestSchema.extend({
  password: loginPasswordSchema,
});

export const authRegistrationRequestSchema = authEmailRequestSchema
  .extend({
    displayName: registrationNameSchema,
    username: registrationUsernameSchema.default(""),
    password: registrationPasswordSchema,
    confirmPassword: z.string().max(72),
  })
  .refine(({ password, confirmPassword }) => password === confirmPassword, {
    path: ["confirmPassword"],
    message: "Passwords must match.",
  });

export const oauthProviderSchema = z.enum(["google", "facebook", "apple"]);
export type SocialProvider = z.infer<typeof oauthProviderSchema>;

export const oauthStartSchema = z.object({
  provider: oauthProviderSchema,
  mode: z.enum(["sign-in", "link"]).default("sign-in"),
  next: z.string().max(1024).optional(),
});

export const oauthTransactionSchema = z.object({
  flowId: z.string().regex(/^[a-f0-9]{32}$/),
  provider: oauthProviderSchema,
  next: z.string().max(1024),
  userId: z.uuid().nullable(),
});

export const authCallbackSchema = z.object({
  code: z.string().min(1).max(2048).optional(),
  next: z.string().max(1024).optional(),
  error: z.string().max(128).optional(),
  error_code: z.string().max(128).optional(),
});

export const authConfirmSchema = z.object({
  token_hash: z.string().min(1).max(2048),
  type: z.enum(["signup", "invite", "magiclink", "recovery", "email_change", "email"]),
  next: z.string().max(1024).optional(),
});

export const unlinkIdentitySchema = z.object({ identityId: z.uuid() });
