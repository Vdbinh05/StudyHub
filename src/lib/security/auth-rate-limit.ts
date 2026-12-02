import { createHash } from "node:crypto";
import { isIP } from "node:net";
import type { NextResponse } from "next/server";
import type { ApiErrorEnvelope } from "@/lib/security/errors";
import { enforceDistributedRateLimit } from "@/lib/security/rate-limit";

const minute = 60_000;

export const AUTH_LIMITS = {
  register: { limit: 40, windowMs: 5 * minute },
  login: { limit: 120, windowMs: 5 * minute },
  recovery: { limit: 45, windowMs: 5 * minute },
  resend: { limit: 45, windowMs: 5 * minute },
  confirm: { limit: 80, windowMs: 5 * minute },
  callback: { limit: 80, windowMs: 5 * minute },
  social_callback: { limit: 80, windowMs: 5 * minute },
  social: { limit: 40, windowMs: 5 * minute },
  disconnect: { limit: 40, windowMs: 5 * minute },
} as const;

const AUTH_TARGET_LIMITS = {
  register: { limit: 6, windowMs: 10 * minute },
  login: { limit: 12, windowMs: 2 * minute },
  recovery: { limit: 4, windowMs: 10 * minute },
  resend: { limit: 4, windowMs: 10 * minute },
  social: { limit: 12, windowMs: 5 * minute },
  disconnect: { limit: 12, windowMs: 5 * minute },
} as const;

export type AuthRequestAction = keyof typeof AUTH_LIMITS;

export function getTrustedAuthIp(request: Request): string | null {
  if (process.env.VERCEL !== "1") return null;
  const ip = request.headers.get("x-vercel-forwarded-for")?.trim();
  return ip && isIP(ip) ? ip : null;
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function limitAuthRequest(
  request: Request,
  action: AuthRequestAction,
): Promise<NextResponse<ApiErrorEnvelope> | null> {
  return enforceDistributedRateLimit(request, {
    bucket: `auth_request_${action}`,
    key: digest(getTrustedAuthIp(request) ?? "unknown"),
    ...AUTH_LIMITS[action],
  });
}

export function limitAuthTarget(
  request: Request,
  action: keyof typeof AUTH_TARGET_LIMITS,
  target: string,
): Promise<NextResponse<ApiErrorEnvelope> | null> {
  // A distributed password attacker cannot lock a victim out from other networks.
  // Delivery operations also need independent recipient buckets to limit email abuse.
  const network = getTrustedAuthIp(request) ?? "unknown";
  const actor = action === "register" || action === "login" ? `${network}:${target}` : target;
  return enforceDistributedRateLimit(request, {
    bucket: `auth_target_${action}`,
    key: digest(actor),
    ...AUTH_TARGET_LIMITS[action],
  });
}
