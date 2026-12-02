import * as React from "react";
import type { Metadata } from "next";
import { RegisterForm } from "@/components/auth/register-form";
import { getSocialProviders } from "@/lib/auth/social-config";

export const metadata: Metadata = {
  title: "Đăng ký",
};

export default async function RegisterPage() {
  return <RegisterForm providers={await getSocialProviders()} />;
}
