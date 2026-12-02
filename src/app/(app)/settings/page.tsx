import * as React from "react";
import type { Metadata } from "next";
import { SettingsView } from "@/components/layout/settings-view";
import { getSocialProviders } from "@/lib/auth/social-config";

export const metadata: Metadata = {
  title: "Cài đặt",
};

export default async function SettingsPage() {
  return <SettingsView socialProviders={await getSocialProviders()} />;
}
