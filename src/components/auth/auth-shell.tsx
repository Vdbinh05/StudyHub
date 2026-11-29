"use client";

import * as React from "react";
import Link from "next/link";
import { isSupabaseConfiguredClient } from "@/components/layout/api-client";
import { BrandLogo } from "@/components/layout/brand-logo";
import { LanguageToggle } from "@/components/layout/language-toggle";
import { ServiceSetupNotice } from "@/components/layout/service-setup-notice";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import Image from "next/image";
import styles from "@/components/auth/auth-atlas.module.css";
import { useI18n } from "@/lib/i18n";

export function AuthShell({ children }: { children: React.ReactNode }) {
  const configured = isSupabaseConfiguredClient();
  const { locale } = useI18n();
  const vi = locale === "vi";

  return (
    <div className="bg-background text-foreground flex min-h-dvh flex-col">
      <header className="border-border bg-background border-b">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
          <Link
            href="/"
            prefetch={false}
            aria-label="StudyHub"
            className="inline-flex min-h-11 items-center"
          >
            <BrandLogo />
          </Link>
          <div className="flex items-center gap-1.5">
            <LanguageToggle />
            <ThemeToggle compact />
          </div>
        </div>
      </header>

      <main
        id="main-content"
        className={styles.spread}
      >
        <div className={styles.plate}>
          <Image src="/brand/atlas-detail.webp" alt="" fill loading="eager" sizes="(min-width: 900px) 32rem, 100vw" className="object-cover" />
          <div className={styles.caption}>
            <h2>
              {vi ? "Mỗi ngày, một chút hiểu sâu hơn." : "A little more understanding, every day."}
            </h2>
            <p>
              {vi ? "Tài liệu trên lớp, thẻ ghi nhớ và bài luyện tập — cùng một nơi, theo nhịp học của bạn." : "Your class notes, flashcards and practice sessions — together in one place, at your own pace."}
            </p>
          </div>
        </div>
        <div className={styles.form}>
          {!configured && <ServiceSetupNotice />}
          {children}
        </div>
      </main>
    </div>
  );
}
