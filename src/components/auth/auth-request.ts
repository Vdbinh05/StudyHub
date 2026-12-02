"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { parseRetryAfter } from "@/lib/auth/retry-after";
import type { ApiEnvelope, ApiErrorPayload } from "@/components/layout/api-client";
import type { EmailAuthRequest } from "@/lib/auth/email";

export class AuthRequestError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    readonly retryAfter?: number,
  ) {
    super(code);
  }
}

export async function postAuth<T>(path: string, input: object): Promise<T> {
  const response = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as ApiErrorPayload | null;
    throw new AuthRequestError(
      payload?.error?.code ?? "HTTP_ERROR",
      response.status,
      parseRetryAfter(response.headers.get("Retry-After")),
    );
  }
  const payload = (await response.json()) as ApiEnvelope<T>;
  return payload.data;
}

const emailAuthPaths = {
  login: "/auth/login",
  register: "/auth/register",
  recovery: "/auth/password-reset-request",
  resend: "/auth/resend",
} as const;

export async function postEmailAuth(request: EmailAuthRequest): Promise<{ userId: string | null }> {
  const result = await postAuth<{ userId?: string | null; transport?: "browser" }>(
    emailAuthPaths[request.action],
    request.input,
  );
  if (result.transport === "browser") {
    const { submitDirectEmailAuth } = await import("@/components/auth/direct-email-auth");
    return submitDirectEmailAuth(request);
  }
  return { userId: result.userId ?? null };
}

export function useAuthRequest(): {
  busy: boolean;
  error: unknown;
  waiting: boolean;
  retrySeconds: number | null;
  clearError: () => void;
  run: <T>(submit: () => Promise<T>) => Promise<T | undefined>;
} {
  const pending = useRef(false);
  const nextRetryAt = useRef(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [deadline, setDeadline] = useState(0);
  const [retrySeconds, setRetrySeconds] = useState<number | null>(null);

  useEffect(() => {
    if (!deadline) return;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    function reconcile() {
      clearTimeout(timeout);
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        nextRetryAt.current = 0;
        setDeadline(0);
        setRetrySeconds(null);
        setError(null);
      } else if (!document.hidden) {
        timeout = setTimeout(reconcile, Math.min(remaining, 2_147_483_647));
      }
    }
    reconcile();
    document.addEventListener("visibilitychange", reconcile);
    window.addEventListener("pageshow", reconcile);
    return () => {
      clearTimeout(timeout);
      document.removeEventListener("visibilitychange", reconcile);
      window.removeEventListener("pageshow", reconcile);
    };
  }, [deadline]);

  const run = useCallback(async <T>(submit: () => Promise<T>): Promise<T | undefined> => {
    if (pending.current || Date.now() < nextRetryAt.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      return await submit();
    } catch (error) {
      setError(error);
      if (error instanceof AuthRequestError && error.status === 429 && error.retryAfter) {
        nextRetryAt.current = Date.now() + error.retryAfter * 1000;
        setDeadline(nextRetryAt.current);
        setRetrySeconds(error.retryAfter);
      }
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }, []);
  const clearError = useCallback(() => {
    if (!nextRetryAt.current) setError(null);
  }, []);
  return { busy, error, waiting: deadline > 0, retrySeconds, run, clearError };
}
