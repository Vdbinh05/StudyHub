import * as React from "react";
import { headers } from "next/headers";
import { AppShell } from "@/components/layout/app-shell";
import { VERIFIED_UID_HEADER } from "@/lib/supabase/middleware";
import { tryCreateClient } from "@/lib/supabase/server";
import { AuthenticatedProviders } from "./authenticated-providers";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function AuthenticatedAppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  let initialUserId: string | null = null;

  try {
    const headerStore = await headers();
    const proxyUid = headerStore.get(VERIFIED_UID_HEADER)?.trim() ?? "";
    if (UUID_REGEX.test(proxyUid)) {
      initialUserId = proxyUid;
    } else {
      const supabase = await tryCreateClient();
      if (supabase) {
        const { data } = await supabase.auth.getUser();
        initialUserId = data.user?.id ?? null;
      }
    }
  } catch {
    initialUserId = null;
  }

  return (
    <AuthenticatedProviders initialUserId={initialUserId}>
      <AppShell initialUserId={initialUserId}>{children}</AppShell>
    </AuthenticatedProviders>
  );
}
