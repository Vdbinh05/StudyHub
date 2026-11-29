import type {
  ComboEvent,
  ComboMilestone,
  VfxDebugStats,
  VfxMode,
  VfxPoint,
  VfxSettings,
} from "./types";
import { COMBO_MILESTONES } from "./streak";
import type { SakugaCanvasEngine } from "./sakuga-engine";

type ComboListener = (event: ComboEvent | null) => void;

const DEFAULT_SETTINGS: VfxSettings = {
  mode: "balanced",
  comboEffects: true,
  mangaEffects: true,
  reducedMotion: false,
};

const MAX_SEEN_EVENT_IDS = 32;

class VfxManager {
  private settings: VfxSettings = { ...DEFAULT_SETTINGS };
  private engine: SakugaCanvasEngine | null = null;
  private loadingPromise: Promise<SakugaCanvasEngine | null> | null = null;
  private disabledOnError = false;
  private comboListeners = new Set<ComboListener>();
  private comboTimer: ReturnType<typeof setTimeout> | null = null;
  private seenEventIds: string[] = [];

  configure(next: Partial<VfxSettings>): void {
    this.settings = {
      ...this.settings,
      ...next,
    };
    if (this.getEffectiveMode() === "performance") {
      this.clear();
    } else if (this.engine) {
      this.engine.refreshPalette();
    }
  }

  getSettings(): VfxSettings {
    return { ...this.settings };
  }

  getEffectiveMode(): VfxMode {
    if (this.settings.reducedMotion || this.settings.mode === "performance") {
      return "performance";
    }
    return this.settings.mode;
  }

  subscribeCombo(listener: ComboListener): () => void {
    this.comboListeners.add(listener);
    return () => {
      this.comboListeners.delete(listener);
    };
  }

  private emitCombo(event: ComboEvent | null): void {
    for (const listener of this.comboListeners) {
      listener(event);
    }
  }

  private resolvePoint(
    anchor?: HTMLElement | VfxPoint | null,
    fallbackRatio: { x: number; y: number } = { x: 0.5, y: 0.45 },
  ): VfxPoint {
    if (
      anchor &&
      typeof anchor === "object" &&
      "x" in anchor &&
      "y" in anchor &&
      typeof anchor.x === "number" &&
      typeof anchor.y === "number"
    ) {
      return anchor;
    }
    if (
      anchor &&
      typeof HTMLElement !== "undefined" &&
      anchor instanceof HTMLElement &&
      anchor.isConnected
    ) {
      try {
        const rect = anchor.getBoundingClientRect();
        if (rect.width > 0 || rect.height > 0) {
          return {
            x: rect.left + rect.width * 0.5,
            y: rect.top + rect.height * 0.5,
          };
        }
      } catch {
        // Fallback below
      }
    }
    if (typeof window !== "undefined") {
      return {
        x: window.innerWidth * fallbackRatio.x,
        y: window.innerHeight * fallbackRatio.y,
      };
    }
    return { x: 0, y: 0 };
  }

  private async loadEngine(): Promise<SakugaCanvasEngine | null> {
    if (
      typeof window === "undefined" ||
      this.disabledOnError ||
      this.getEffectiveMode() === "performance"
    ) {
      return null;
    }
    if (this.engine) return this.engine;
    if (this.loadingPromise) return this.loadingPromise;

    this.loadingPromise = import("./sakuga-engine")
      .then((mod) => {
        if (this.getEffectiveMode() === "performance") {
          return null;
        }
        const instance = new mod.SakugaCanvasEngine();
        this.engine = instance;
        return instance;
      })
      .catch(() => {
        this.disabledOnError = true;
        return null;
      })
      .finally(() => {
        this.loadingPromise = null;
      });

    return this.loadingPromise;
  }

  private markEventSeen(eventId: string): boolean {
    if (this.seenEventIds.includes(eventId)) return false;
    this.seenEventIds.push(eventId);
    if (this.seenEventIds.length > MAX_SEEN_EVENT_IDS) {
      this.seenEventIds.shift();
    }
    return true;
  }

  triggerCorrect(anchor?: HTMLElement | VfxPoint | null): void {
    const mode = this.getEffectiveMode();
    if (mode === "performance") return;
    const pt = this.resolvePoint(anchor, { x: 0.5, y: 0.5 });
    const mangaEffects = this.settings.mangaEffects;
    void this.loadEngine().then((engine) => {
      if (!engine || this.getEffectiveMode() === "performance") return;
      engine.playCorrect(pt.x, pt.y, { mode: this.getEffectiveMode(), mangaEffects });
    });
  }

  triggerCombo(
    milestone: ComboMilestone,
    streak: number,
    eventId: string,
    anchor?: HTMLElement | VfxPoint | null,
  ): void {
    const mode = this.getEffectiveMode();
    if (mode === "performance" || !this.settings.comboEffects) return;
    if (!this.markEventSeen(eventId)) return;

    const label = COMBO_MILESTONES[milestone];
    const event: ComboEvent = {
      id: eventId,
      streak,
      milestone,
      label,
      mode,
    };

    if (this.comboTimer) {
      clearTimeout(this.comboTimer);
    }
    this.emitCombo(event);
    const duration = mode === "anime" ? 1350 : 1100;
    this.comboTimer = setTimeout(() => {
      this.comboTimer = null;
      this.emitCombo(null);
    }, duration);

    const pt = this.resolvePoint(anchor, { x: 0.5, y: 0.2 });
    const mangaEffects = this.settings.mangaEffects;
    void this.loadEngine().then((engine) => {
      if (!engine || this.getEffectiveMode() === "performance") return;
      engine.playCombo(pt.x, pt.y, milestone, {
        mode: this.getEffectiveMode(),
        mangaEffects,
      });
    });
  }

  triggerFlashcardRate(
    known: boolean,
    anchor?: HTMLElement | VfxPoint | null,
  ): void {
    const mode = this.getEffectiveMode();
    if (mode === "performance") return;
    const pt = this.resolvePoint(anchor, { x: 0.5, y: 0.52 });
    const mangaEffects = this.settings.mangaEffects;
    void this.loadEngine().then((engine) => {
      if (!engine || this.getEffectiveMode() === "performance") return;
      engine.playFlashcardRate(pt.x, pt.y, known, {
        mode: this.getEffectiveMode(),
        mangaEffects,
      });
    });
  }

  triggerComplete(anchor?: HTMLElement | VfxPoint | null): void {
    const mode = this.getEffectiveMode();
    if (mode === "performance") return;
    const pt = this.resolvePoint(anchor, { x: 0.5, y: 0.36 });
    const mangaEffects = this.settings.mangaEffects;
    void this.loadEngine().then((engine) => {
      if (!engine || this.getEffectiveMode() === "performance") return;
      engine.playComplete(pt.x, pt.y, {
        mode: this.getEffectiveMode(),
        mangaEffects,
      });
    });
  }

  triggerActionSuccess(anchor?: HTMLElement | VfxPoint | null): void {
    const mode = this.getEffectiveMode();
    if (mode === "performance") return;
    const pt = this.resolvePoint(anchor, { x: 0.82, y: 0.14 });
    const mangaEffects = this.settings.mangaEffects;
    void this.loadEngine().then((engine) => {
      if (!engine || this.getEffectiveMode() === "performance") return;
      engine.playActionSuccess(pt.x, pt.y, {
        mode: this.getEffectiveMode(),
        mangaEffects,
      });
    });
  }

  refreshTheme(): void {
    this.engine?.refreshPalette();
  }

  clear(): void {
    if (this.comboTimer) {
      clearTimeout(this.comboTimer);
      this.comboTimer = null;
    }
    this.emitCombo(null);
    this.engine?.clear();
  }

  destroy(): void {
    this.clear();
    this.engine?.destroy();
    this.engine = null;
    this.loadingPromise = null;
    this.seenEventIds = [];
  }

  getDebugStats(): VfxDebugStats {
    const engineStats = this.engine?.getStats() ?? {
      canvasCount:
        typeof document !== "undefined"
          ? document.querySelectorAll('canvas[data-studyhub-vfx="true"]').length
          : 0,
      activeEffects: 0,
      rafRunning: false,
    };
    return {
      ...engineStats,
      engineLoaded: Boolean(this.engine),
      effectiveMode: this.getEffectiveMode(),
    };
  }
}

export const vfxManager = new VfxManager();
