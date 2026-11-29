"use client";

import * as React from "react";
import { usePathname } from "next/navigation";
import { Flame } from "lucide-react";
import { useTheme } from "next-themes";
import { useUserPreferences } from "@/lib/preferences";
import { cn } from "@/lib/utils";
import {
  createInitialStreakState,
  recordStreakOutcome,
  type SessionStreakState,
} from "@/lib/vfx/streak";
import type {
  ComboEvent,
  ComboMilestone,
  VfxMode,
  VfxPoint,
  VfxSettings,
} from "@/lib/vfx/types";
import { vfxManager } from "@/lib/vfx/vfx-manager";

export interface VfxContextValue {
  settings: VfxSettings;
  effectiveMode: VfxMode;
  shouldAnimate: boolean;
  triggerCorrect: (anchor?: HTMLElement | VfxPoint | null) => void;
  triggerCombo: (
    milestone: ComboMilestone,
    streak: number,
    eventId: string,
    anchor?: HTMLElement | VfxPoint | null,
  ) => void;
  triggerFlashcardRate: (
    known: boolean,
    anchor?: HTMLElement | VfxPoint | null,
  ) => void;
  triggerComplete: (anchor?: HTMLElement | VfxPoint | null) => void;
  triggerActionSuccess: (anchor?: HTMLElement | VfxPoint | null) => void;
  clear: () => void;
}

const DEFAULT_VFX_SETTINGS: VfxSettings = {
  mode: "balanced",
  comboEffects: true,
  mangaEffects: true,
  reducedMotion: false,
};

const FALLBACK_VFX_CONTEXT: VfxContextValue = {
  settings: DEFAULT_VFX_SETTINGS,
  effectiveMode: "performance",
  shouldAnimate: false,
  triggerCorrect: () => {},
  triggerCombo: () => {},
  triggerFlashcardRate: () => {},
  triggerComplete: () => {},
  triggerActionSuccess: () => {},
  clear: () => {},
};

const VfxContext = React.createContext<VfxContextValue | null>(null);

function subscribeSystemReducedMotion(callback: () => void): () => void {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const mql = window.matchMedia("(prefers-reduced-motion: reduce)");
  mql.addEventListener("change", callback);
  return () => mql.removeEventListener("change", callback);
}

function getSystemReducedMotionSnapshot(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function getSystemReducedMotionServerSnapshot(): boolean {
  return false;
}

export function VFXProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? "/";
  const { resolvedTheme } = useTheme();
  const { preferences } = useUserPreferences();

  const systemReducedMotion = React.useSyncExternalStore(
    subscribeSystemReducedMotion,
    getSystemReducedMotionSnapshot,
    getSystemReducedMotionServerSnapshot,
  );

  const reducedMotion =
    systemReducedMotion ||
    preferences.reduced_motion ||
    Boolean(preferences.mode_preferences?.accessibility?.reduce_motion_override);

  const vfxPrefs = preferences.mode_preferences?.vfx;
  const mode: VfxMode = vfxPrefs?.mode ?? "balanced";
  const comboEffects = vfxPrefs?.combo_effects ?? true;
  const mangaEffects = vfxPrefs?.manga_effects ?? true;
  const effectiveMode: VfxMode = reducedMotion ? "performance" : mode;
  const shouldAnimate = effectiveMode !== "performance";

  const [comboEvent, setComboEvent] = React.useState<ComboEvent | null>(null);

  React.useEffect(() => {
    vfxManager.configure({
      mode,
      comboEffects,
      mangaEffects,
      reducedMotion,
    });
    if (typeof document !== "undefined") {
      document.documentElement.dataset.vfxMode = effectiveMode;
    }
  }, [comboEffects, effectiveMode, mangaEffects, mode, reducedMotion]);

  React.useEffect(() => {
    vfxManager.refreshTheme();
  }, [resolvedTheme]);

  React.useEffect(() => {
    vfxManager.clear();
  }, [pathname]);

  React.useEffect(() => {
    return vfxManager.subscribeCombo(setComboEvent);
  }, []);

  React.useEffect(() => {
    return () => {
      vfxManager.destroy();
    };
  }, []);

  const triggerCorrect = React.useCallback(
    (anchor?: HTMLElement | VfxPoint | null) => {
      vfxManager.triggerCorrect(anchor);
    },
    [],
  );

  const triggerCombo = React.useCallback(
    (
      milestone: ComboMilestone,
      streak: number,
      eventId: string,
      anchor?: HTMLElement | VfxPoint | null,
    ) => {
      vfxManager.triggerCombo(milestone, streak, eventId, anchor);
    },
    [],
  );

  const triggerFlashcardRate = React.useCallback(
    (known: boolean, anchor?: HTMLElement | VfxPoint | null) => {
      vfxManager.triggerFlashcardRate(known, anchor);
    },
    [],
  );

  const triggerComplete = React.useCallback(
    (anchor?: HTMLElement | VfxPoint | null) => {
      vfxManager.triggerComplete(anchor);
    },
    [],
  );

  const triggerActionSuccess = React.useCallback(
    (anchor?: HTMLElement | VfxPoint | null) => {
      vfxManager.triggerActionSuccess(anchor);
    },
    [],
  );

  const clear = React.useCallback(() => {
    vfxManager.clear();
  }, []);

  const contextValue = React.useMemo<VfxContextValue>(
    () => ({
      settings: {
        mode,
        comboEffects,
        mangaEffects,
        reducedMotion,
      },
      effectiveMode,
      shouldAnimate,
      triggerCorrect,
      triggerCombo,
      triggerFlashcardRate,
      triggerComplete,
      triggerActionSuccess,
      clear,
    }),
    [
      clear,
      comboEffects,
      effectiveMode,
      mangaEffects,
      mode,
      reducedMotion,
      shouldAnimate,
      triggerActionSuccess,
      triggerCombo,
      triggerComplete,
      triggerCorrect,
      triggerFlashcardRate,
    ],
  );

  return (
    <VfxContext.Provider value={contextValue}>
      {children}
      {comboEvent && shouldAnimate && comboEffects ? (
        <div
          aria-live="polite"
          role="status"
          data-testid="vfx-combo-banner"
          className="pointer-events-none fixed inset-x-0 top-16 z-35 flex justify-center px-4"
        >
          <div
            key={comboEvent.id}
            className={cn(
              "vfx-combo-badge inline-flex items-center gap-2 rounded-full border px-4 py-1.5 text-sm font-bold shadow-md",
              comboEvent.mode === "anime"
                ? "border-primary/50 bg-card text-foreground ring-2 ring-brand-gold/45"
                : "border-border bg-card/95 text-foreground",
            )}
          >
            <Flame
              className={cn(
                "size-4 shrink-0",
                comboEvent.milestone >= 10
                  ? "text-brand-gold"
                  : "text-primary",
              )}
              aria-hidden="true"
            />
            <span className="tabular-nums text-primary">
              {comboEvent.streak}×
            </span>
            <span>{comboEvent.label}</span>
          </div>
        </div>
      ) : null}
    </VfxContext.Provider>
  );
}

export function useVfx(): VfxContextValue {
  const ctx = React.useContext(VfxContext);
  return ctx ?? FALLBACK_VFX_CONTEXT;
}

export function useSessionStreak() {
  const vfx = useVfx();
  const stateRef = React.useRef<SessionStreakState>(createInitialStreakState());
  const [streak, setStreak] = React.useState(0);
  const [bestStreak, setBestStreak] = React.useState(0);

  const recordOutcome = React.useCallback(
    (
      key: string,
      isCorrect: boolean,
      comboAnchor?: HTMLElement | VfxPoint | null,
    ) => {
      const outcome = recordStreakOutcome(stateRef.current, key, isCorrect);
      stateRef.current = outcome.nextState;
      setStreak(outcome.nextState.streak);
      setBestStreak(outcome.nextState.bestStreak);

      if (outcome.milestone && outcome.eventId) {
        vfx.triggerCombo(
          outcome.milestone,
          outcome.nextState.streak,
          outcome.eventId,
          comboAnchor,
        );
      }
      return outcome;
    },
    [vfx],
  );

  const resetStreak = React.useCallback(() => {
    const fresh = createInitialStreakState();
    stateRef.current = fresh;
    setStreak(0);
    setBestStreak(0);
  }, []);

  return {
    streak,
    bestStreak,
    recordOutcome,
    resetStreak,
  };
}
