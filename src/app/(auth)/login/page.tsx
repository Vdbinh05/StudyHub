import * as React from "react";
import type { Metadata } from "next";
import { LoginForm } from "@/components/auth/login-form";
import { getSocialProviders } from "@/lib/auth/social-config";

export const metadata: Metadata = {
  title: "Đăng nhập",
};

export default async function LoginPage() {
  return <LoginForm providers={await getSocialProviders()} />;
}
