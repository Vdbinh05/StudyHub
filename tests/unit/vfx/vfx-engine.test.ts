import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COMBO_MILESTONES,
  createInitialStreakState,
  recordStreakOutcome,
} from "@/lib/vfx/streak";
import { SakugaCanvasEngine } from "@/lib/vfx/sakuga-engine";
import { vfxManager } from "@/lib/vfx/vfx-manager";
import { modePreferencesSchema } from "@/lib/validation/v3";

describe("Sakuga VFX — Streak & Combo Logic", () => {
  it("triggers combo milestones at 3, 5, 10, and 20 and resets on wrong answer", () => {
    let state = createInitialStreakState();

    for (let i = 1; i <= 20; i++) {
      const res = recordStreakOutcome(state, `q-${i}`, true);
      state = res.nextState;
      expect(state.streak).toBe(i);
      if (i === 3 || i === 5 || i === 10 || i === 20) {
        expect(res.milestone).toBe(i);
        expect(res.label).toBe(COMBO_MILESTONES[i]);
        expect(res.eventId).toBeTruthy();
      } else {
        expect(res.milestone).toBeNull();
      }
    }

    // Deduplicate rapid duplicate clicks for the same key
    const dup = recordStreakOutcome(state, "q-20", true);
    expect(dup.nextState).toBe(state);
    expect(dup.milestone).toBeNull();

    // Wrong answer resets current streak while preserving bestStreak
    const wrong = recordStreakOutcome(state, "q-21", false);
    state = wrong.nextState;
    expect(state.streak).toBe(0);
    expect(state.bestStreak).toBe(20);

    // Subsequent streak can earn milestones again
    for (let i = 1; i <= 3; i++) {
      const res = recordStreakOutcome(state, `q-next-${i}`, true);
      state = res.nextState;
      if (i === 3) {
        expect(res.milestone).toBe(3);
        expect(res.label).toBe("Nice!");
      }
    }
  });
});

describe("Sakuga VFX — Validation Schema", () => {
  it("accepts valid vfx preferences and rejects unknown presets", () => {
    const ok = modePreferencesSchema.safeParse({
      vfx: {
        mode: "anime",
        combo_effects: true,
        manga_effects: false,
      },
    });
    expect(ok.success).toBe(true);

    const bad = modePreferencesSchema.safeParse({
      vfx: {
        mode: "ultra_neon",
      },
    });
    expect(bad.success).toBe(false);
  });
});

describe("Sakuga VFX — Centralized Manager, Fallbacks & Stress Test", () => {
  beforeEach(() => {
    vfxManager.destroy();
    vfxManager.configure({
      mode: "balanced",
      comboEffects: true,
      mangaEffects: true,
      reducedMotion: false,
    });
  });

  afterEach(() => {
    vfxManager.destroy();
    vi.restoreAllMocks();
  });

  it("does not create canvas or load effects in Performance Mode or Reduced Motion", async () => {
    vfxManager.configure({ mode: "performance", reducedMotion: false });
    vfxManager.triggerCorrect({ x: 100, y: 100 });
    vfxManager.triggerCombo(3, 3, "evt-perf", { x: 100, y: 100 });
    vfxManager.triggerComplete({ x: 100, y: 100 });
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 15));

    expect(vfxManager.getDebugStats()).toMatchObject({
      canvasCount: 0,
      activeEffects: 0,
      rafRunning: false,
      engineLoaded: false,
      effectiveMode: "performance",
    });

    // Reduced motion overrides even Anime mode
    vfxManager.configure({ mode: "anime", reducedMotion: true });
    vfxManager.triggerCorrect({ x: 120, y: 120 });
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 15));

    expect(vfxManager.getDebugStats()).toMatchObject({
      canvasCount: 0,
      activeEffects: 0,
      rafRunning: false,
      effectiveMode: "performance",
    });
  });

  it("degrades safely when Canvas 2D context or Path2D is unavailable", () => {
    const getCtxSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(null);

    // 1. Missing Path2D fallback (e.g. jsdom / restricted environments)
    const engineNoPath = new SakugaCanvasEngine();
    expect(() => {
      engineNoPath.playCorrect(120, 120, { mode: "anime", mangaEffects: true });
      engineNoPath.playCombo(120, 120, 10, { mode: "anime", mangaEffects: true });
      engineNoPath.playComplete(120, 120, { mode: "anime", mangaEffects: true });
      engineNoPath.clear();
      engineNoPath.destroy();
    }).not.toThrow();

    // 2. Path2D present, getContext("2d") returns null fallback
    const originalPath2D = globalThis.Path2D;
    globalThis.Path2D = class MockPath2D {
      moveTo() {}
      lineTo() {}
      quadraticCurveTo() {}
      arc() {}
      closePath() {}
    } as unknown as typeof Path2D;

    try {
      const engineNoCtx = new SakugaCanvasEngine();
      expect(() => {
        engineNoCtx.playCorrect(120, 120, { mode: "anime", mangaEffects: true });
        engineNoCtx.clear();
        engineNoCtx.destroy();
      }).not.toThrow();
      expect(getCtxSpy).toHaveBeenCalled();
    } finally {
      globalThis.Path2D = originalPath2D;
    }
  });

  it("handles 120+ rapid answers, mode switches, tab hide, and full cleanup with zero leaked canvas or rAF", async () => {
    const mockCtx = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      arc: vi.fn(),
      ellipse: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      clip: vi.fn(),
      fillRect: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      drawImage: vi.fn(),
      createPattern: vi.fn(() => null),
      lineJoin: "round",
      lineCap: "round",
      lineWidth: 1,
      strokeStyle: "",
      fillStyle: "",
    } as unknown as CanvasRenderingContext2D;

    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(mockCtx);
    const originalPath2D = globalThis.Path2D;
    globalThis.Path2D = class MockPath2D {
      moveTo() {}
      lineTo() {}
      quadraticCurveTo() {}
      arc() {}
      closePath() {}
    } as unknown as typeof Path2D;

    try {
      const rafSpy = vi
        .spyOn(window, "requestAnimationFrame")
        .mockImplementation(() => 42);
      const cancelSpy = vi
        .spyOn(window, "cancelAnimationFrame")
        .mockImplementation(() => {});

      const modes = ["balanced", "anime", "performance"] as const;

      for (let i = 0; i < 120; i++) {
        if (i % 6 === 0) {
          vfxManager.configure({ mode: modes[(i / 6) % modes.length] });
        }
        if (vfxManager.getEffectiveMode() === "performance") {
          vfxManager.configure({ mode: "anime" });
        }
        vfxManager.triggerCorrect({ x: 100 + (i % 50), y: 120 });
        if (i % 10 === 0) {
          vfxManager.triggerCombo(5, 5, `stress-combo-${i}`, { x: 200, y: 100 });
        }
        await Promise.resolve();
      }

      // Allow dynamic import microtask to settle
      await new Promise((r) => setTimeout(r, 20));
      vfxManager.triggerCorrect({ x: 150, y: 150 });
      await new Promise((r) => setTimeout(r, 10));

      const duringBurst = vfxManager.getDebugStats();
      expect(duringBurst.canvasCount).toBeLessThanOrEqual(1);
      expect(duringBurst.activeEffects).toBeLessThanOrEqual(48);

      const canvas = document.querySelector<HTMLCanvasElement>(
        'canvas[data-studyhub-vfx="true"]',
      );
      if (canvas) {
        expect(canvas.style.pointerEvents).toBe("none");
        expect(Number(canvas.style.zIndex)).toBeLessThanOrEqual(40);
      }

      // Simulate route change cleanup
      vfxManager.clear();
      expect(vfxManager.getDebugStats().activeEffects).toBe(0);
      expect(vfxManager.getDebugStats().rafRunning).toBe(false);

      // Simulate tab hidden visibilitychange pausing & clearing active effects
      vfxManager.triggerCorrect({ x: 160, y: 160 });
      await new Promise((r) => setTimeout(r, 10));
      expect(vfxManager.getDebugStats().activeEffects).toBeGreaterThan(0);
      Object.defineProperty(document, "hidden", {
        configurable: true,
        get: () => true,
      });
      document.dispatchEvent(new Event("visibilitychange"));
      expect(vfxManager.getDebugStats().activeEffects).toBe(0);
      expect(vfxManager.getDebugStats().rafRunning).toBe(false);
      Object.defineProperty(document, "hidden", {
        configurable: true,
        get: () => false,
      });

      // Full destroy cleanup removes singleton canvas and listeners cleanly
      vfxManager.destroy();
      const afterDestroy = vfxManager.getDebugStats();
      expect(afterDestroy.canvasCount).toBe(0);
      expect(afterDestroy.activeEffects).toBe(0);
      expect(afterDestroy.rafRunning).toBe(false);
      expect(afterDestroy.engineLoaded).toBe(false);

      expect(rafSpy).toHaveBeenCalled();
      expect(cancelSpy).toHaveBeenCalled();
    } finally {
      globalThis.Path2D = originalPath2D;
    }
  });
});
