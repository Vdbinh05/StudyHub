"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { useVfx } from "./VFXProvider";

export interface AnimatedScoreProps {
  value: number;
  suffix?: string;
  decimals?: number;
  className?: string;
}

export function AnimatedScore({
  value,
  suffix = "",
  decimals = 0,
  className,
}: AnimatedScoreProps) {
  const { shouldAnimate, effectiveMode } = useVfx();
  const safeTarget = Number.isFinite(value) ? value : 0;
  const factor = 10 ** decimals;
  const target = Math.round(safeTarget * factor) / factor;
  const [displayValue, setDisplayValue] = React.useState<number>(() =>
    shouldAnimate ? 0 : target,
  );

  React.useEffect(() => {
    if (!shouldAnimate || typeof window === "undefined") {
      return;
    }

    const duration = effectiveMode === "anime" ? 460 : 320;
    const startMs = performance.now();
    let rafId = 0;

    const step = (now: number) => {
      const progress = Math.min(1, Math.max(0, (now - startMs) / duration));
      const eased = 1 - (1 - progress) ** 3;
      const nextVal = Math.round(target * eased * factor) / factor;
      setDisplayValue(nextVal);
      if (progress < 1) {
        rafId = window.requestAnimationFrame(step);
      }
    };

    rafId = window.requestAnimationFrame(step);
    return () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [effectiveMode, factor, shouldAnimate, target]);

  const rendered = shouldAnimate ? displayValue : target;
  const formattedTarget = decimals > 0 ? target.toFixed(decimals) : String(target);
  const formattedRendered =
    decimals > 0 ? rendered.toFixed(decimals) : String(rendered);

  return (
    <span
      className={cn(
        "inline-block tabular-nums",
        shouldAnimate && "vfx-score-highlight",
        className,
      )}
      aria-label={`${formattedTarget}${suffix}`}
    >
      <span aria-hidden="true">
        {formattedRendered}
        {suffix}
      </span>
    </span>
  );
}
