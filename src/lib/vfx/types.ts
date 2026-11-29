import type { VfxMode } from "@/types/v3";

export type { VfxMode };

export interface VfxSettings {
  mode: VfxMode;
  comboEffects: boolean;
  mangaEffects: boolean;
  reducedMotion: boolean;
}

export type ComboMilestone = 3 | 5 | 10 | 20;

export interface ComboEvent {
  id: string;
  streak: number;
  milestone: ComboMilestone;
  label: string;
  mode: VfxMode;
}

export interface VfxPoint {
  x: number;
  y: number;
}

export interface VfxDebugStats {
  canvasCount: number;
  activeEffects: number;
  rafRunning: boolean;
  engineLoaded: boolean;
  effectiveMode: VfxMode;
}
