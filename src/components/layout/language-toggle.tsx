"use client";

import * as React from "react";
import { Languages } from "lucide-react";
import { Button } from "@/components/ui/button";
import { preloadEnDictionary, useI18n } from "@/lib/i18n";
import type { Locale } from "@/types/domain";

interface LanguageToggleProps {
  onPersist?: (locale: Locale) => void;
  className?: string;
}

export function LanguageToggle({ onPersist, className }: LanguageToggleProps) {
  const { locale, setLocale } = useI18n();

  const handleToggle = () => {
    const next: Locale = locale === "vi" ? "en" : "vi";
    setLocale(next);
    onPersist?.(next);
  };

  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={handleToggle}
      onMouseEnter={preloadEnDictionary}
      onFocus={preloadEnDictionary}
      aria-label={
        locale === "vi"
          ? "VI · Chuyển ngôn ngữ giao diện sang tiếng Anh"
          : "EN · Switch interface language to Vietnamese"
      }
      className={
        className ??
        "min-h-11 min-w-11 gap-1.5 px-2.5 font-mono text-xs font-semibold sm:min-h-9 sm:min-w-9"
      }
    >
      <Languages className="size-4" aria-hidden="true" />
      <span>{locale.toUpperCase()}</span>
    </Button>
  );
}
