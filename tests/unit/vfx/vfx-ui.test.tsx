import * as React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "next-themes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnimatedScore } from "@/components/vfx/AnimatedScore";
import { SettingsView } from "@/components/layout/settings-view";
import {
  VFXProvider,
  useSessionStreak,
  useVfx,
} from "@/components/vfx/VFXProvider";
import { I18nProvider } from "@/lib/i18n";
import {
  PreferencesProvider,
  resetLocalPreferencesCache,
  useUserPreferences,
} from "@/lib/preferences";
import { vfxManager } from "@/lib/vfx/vfx-manager";

vi.mock("next/navigation", () => ({
  usePathname: () => "/settings",
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    prefetch: vi.fn(),
  }),
  useSearchParams: () => new URLSearchParams("tab=preferences"),
}));

function Harness() {
  const { preferences, updatePreferences } = useUserPreferences();
  const vfx = useVfx();
  const { streak, bestStreak, recordOutcome, resetStreak } = useSessionStreak();
  const [answerIdx, setAnswerIdx] = React.useState(0);

  return (
    <div>
      <div data-testid="effective-mode">{vfx.effectiveMode}</div>
      <div data-testid="pref-mode">
        {preferences.mode_preferences?.vfx?.mode ?? "balanced"}
      </div>
      <div data-testid="streak">{streak}</div>
      <div data-testid="best-streak">{bestStreak}</div>
      <AnimatedScore value={88} suffix="%" />
      <button
        type="button"
        onClick={() => {
          const next = answerIdx + 1;
          setAnswerIdx(next);
          recordOutcome(`item-${next}`, true);
        }}
      >
        Answer Correct
      </button>
      <button
        type="button"
        onClick={() => {
          recordOutcome("item-dup", true);
          recordOutcome("item-dup", true);
        }}
      >
        Duplicate Click
      </button>
      <button
        type="button"
        onClick={() => {
          const next = answerIdx + 1;
          setAnswerIdx(next);
          recordOutcome(`item-${next}`, false);
        }}
      >
        Answer Wrong
      </button>
      <button type="button" onClick={() => resetStreak()}>
        Reset Streak
      </button>
      <button
        type="button"
        onClick={() =>
          void updatePreferences(
            { mode_preferences: { vfx: { mode: "performance" } } },
            { persistRemote: false },
          )
        }
      >
        Set Performance
      </button>
      <button
        type="button"
        onClick={() =>
          void updatePreferences(
            { mode_preferences: { vfx: { mode: "anime" } } },
            { persistRemote: false },
          )
        }
      >
        Set Anime
      </button>
    </div>
  );
}

function renderWithProviders(ui: React.ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <ThemeProvider attribute="class" defaultTheme="light">
      <I18nProvider defaultLocale="vi">
        <QueryClientProvider client={queryClient}>
          <PreferencesProvider deferRemoteFetch>
            <VFXProvider>{ui}</VFXProvider>
          </PreferencesProvider>
        </QueryClientProvider>
      </I18nProvider>
    </ThemeProvider>,
  );
}

describe("Sakuga VFX — UI Provider, Combo Banner & Persistence", () => {
  beforeEach(() => {
    resetLocalPreferencesCache();
    vfxManager.destroy();
    globalThis.ResizeObserver = class MockResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  });

  afterEach(() => {
    vfxManager.destroy();
    resetLocalPreferencesCache();
    delete document.documentElement.dataset.vfxMode;
    delete document.documentElement.dataset.reducedMotion;
    vi.restoreAllMocks();
  });

  it("shows combo callouts at 3 and 5, avoids duplicate triggers, and updates VFX mode live without reload", async () => {
    renderWithProviders(<Harness />);

    expect(screen.getByTestId("effective-mode").textContent).toBe("balanced");
    expect(document.documentElement.dataset.vfxMode).toBe("balanced");

    const correctBtn = screen.getByRole("button", { name: "Answer Correct" });
    fireEvent.click(correctBtn);
    fireEvent.click(correctBtn);
    expect(screen.queryByTestId("vfx-combo-banner")).toBeNull();

    fireEvent.click(correctBtn);
    expect(screen.getByTestId("streak").textContent).toBe("3");
    expect(screen.getByTestId("vfx-combo-banner").textContent).toContain("Nice!");

    fireEvent.click(correctBtn);
    fireEvent.click(correctBtn);
    expect(screen.getByTestId("streak").textContent).toBe("5");
    expect(screen.getByTestId("vfx-combo-banner").textContent).toContain(
      "Great Combo!",
    );

    // Duplicate click on same item does not increment streak twice
    const dupBtn = screen.getByRole("button", { name: "Duplicate Click" });
    fireEvent.click(dupBtn);
    expect(screen.getByTestId("streak").textContent).toBe("6");

    // Wrong answer resets streak
    fireEvent.click(screen.getByRole("button", { name: "Answer Wrong" }));
    expect(screen.getByTestId("streak").textContent).toBe("0");
    expect(screen.getByTestId("best-streak").textContent).toBe("6");

    // Switching to Performance mode updates data-vfx-mode & AnimatedScore immediately
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Set Performance" }));
    });
    expect(screen.getByTestId("effective-mode").textContent).toBe("performance");
    expect(document.documentElement.dataset.vfxMode).toBe("performance");
    expect(screen.getByLabelText("88%").textContent).toBe("88%");

    // Persists to localStorage
    const stored = JSON.parse(
      window.localStorage.getItem("studyhub-user-preferences") ?? "{}",
    );
    expect(stored.mode_preferences?.vfx?.mode).toBe("performance");

    // Switching to Anime mode updates immediately
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Set Anime" }));
    });
    expect(screen.getByTestId("effective-mode").textContent).toBe("anime");
    expect(document.documentElement.dataset.vfxMode).toBe("anime");
  });

  it("forces performance mode when OS prefers-reduced-motion is enabled", async () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    renderWithProviders(<Harness />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Set Anime" }));
    });
    expect(screen.getByTestId("effective-mode").textContent).toBe("performance");
    expect(document.documentElement.dataset.vfxMode).toBe("performance");
    expect(screen.getByLabelText("88%").textContent).toBe("88%");
  });

  it("renders Visual Effects controls in SettingsView and updates mode + switches live", async () => {
    renderWithProviders(<SettingsView />);

    const perfRadio = await screen.findByRole("radio", {
      name: /Chế độ Hiệu năng|Performance Mode/i,
    });
    const balancedRadio = screen.getByRole("radio", {
      name: /Chế độ Cân bằng|Balanced Mode/i,
    });
    const animeRadio = screen.getByRole("radio", {
      name: /Chế độ Anime|Anime Mode/i,
    });

    expect(balancedRadio.getAttribute("aria-checked")).toBe("true");
    expect(document.documentElement.dataset.vfxMode).toBe("balanced");

    await act(async () => {
      fireEvent.click(animeRadio);
    });
    expect(animeRadio.getAttribute("aria-checked")).toBe("true");
    expect(document.documentElement.dataset.vfxMode).toBe("anime");

    const comboSwitch = screen.getByRole("switch", {
      name: /Hiệu ứng Combo|Combo Effects/i,
    });
    const mangaSwitch = screen.getByRole("switch", {
      name: /Hiệu ứng Manga|Manga Effects/i,
    });
    expect(comboSwitch).not.toBeDisabled();
    expect(mangaSwitch).not.toBeDisabled();

    await act(async () => {
      fireEvent.click(comboSwitch);
    });
    const storedAfterCombo = JSON.parse(
      window.localStorage.getItem("studyhub-user-preferences") ?? "{}",
    );
    expect(storedAfterCombo.mode_preferences?.vfx?.mode).toBe("anime");
    expect(storedAfterCombo.mode_preferences?.vfx?.combo_effects).toBe(false);

    await act(async () => {
      fireEvent.click(perfRadio);
    });
    expect(perfRadio.getAttribute("aria-checked")).toBe("true");
    expect(document.documentElement.dataset.vfxMode).toBe("performance");
    expect(comboSwitch).toBeDisabled();
    expect(mangaSwitch).toBeDisabled();
  });
});
