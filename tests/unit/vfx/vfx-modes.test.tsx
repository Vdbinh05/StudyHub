import * as React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "next-themes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PracticeClient } from "@/components/learning/PracticeClient";
import { FlashcardsClient } from "@/components/learning/FlashcardsClient";
import { VFXProvider } from "@/components/vfx/VFXProvider";
import { I18nProvider } from "@/lib/i18n";
import {
  PreferencesProvider,
  resetLocalPreferencesCache,
} from "@/lib/preferences";
import { vfxManager } from "@/lib/vfx/vfx-manager";
import type { Question, StudySet } from "@/types/domain";

vi.mock("next/navigation", () => ({
  usePathname: () => "/sets/set-1/practice",
  useSearchParams: () => new URLSearchParams("fresh=1"),
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    prefetch: vi.fn(),
  }),
}));

vi.mock("@/lib/learning/api-client", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/learning/api-client")>();
  return {
    ...actual,
    createStudySession: vi.fn().mockResolvedValue({ id: "sess-1" }),
    recordStudySessionAnswer: vi.fn().mockResolvedValue({}),
    updateStudySession: vi.fn().mockResolvedValue({}),
    upsertQuestionProgress: vi.fn().mockResolvedValue({}),
    listCheckpoints: vi.fn().mockResolvedValue([]),
    upsertCheckpoint: vi.fn().mockResolvedValue({}),
    upsertCheckpointKeepalive: vi.fn(),
    deleteCheckpoint: vi.fn().mockResolvedValue({}),
  };
});

function makeQuestions(count: number): Question[] {
  return Array.from({ length: count }, (_, idx) => {
    const qId = `q-${idx + 1}`;
    return {
      id: qId,
      study_set_id: "set-1",
      question_type: "single_choice",
      position: idx,
      chapter: "Ch 1",
      prompt: `Question prompt ${idx + 1}`,
      prompt_image_url: null,
      back_text: `Answer ${idx + 1}`,
      back_image_url: null,
      explanation: null,
      hint: null,
      difficulty: "medium",
      source_metadata: {},
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
      options: [
        {
          id: `${qId}-a`,
          question_id: qId,
          study_set_id: "set-1",
          position: 0,
          label: "A",
          content: `Correct option ${idx + 1}`,
          image_url: null,
          is_correct: true,
          created_at: "2026-01-01T00:00:00Z",
        },
        {
          id: `${qId}-b`,
          question_id: qId,
          study_set_id: "set-1",
          position: 1,
          label: "B",
          content: `Wrong option ${idx + 1}`,
          image_url: null,
          is_correct: false,
          created_at: "2026-01-01T00:00:00Z",
        },
      ],
    };
  });
}

let mockQuestions: Question[] = [];

vi.mock("@/components/learning/useStudySetBundle", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/components/learning/useStudySetBundle")
    >();
  return {
    ...actual,
    useAuthenticatedUserId: () => "user-test-1",
    useStudySetBundle: () => {
      const studySet: StudySet = {
        id: "set-1",
        owner_id: "user-test-1",
        folder_id: null,
        title: "Sakuga Stress Set",
        description: null,
        subject: "General",
        set_type: "multiple_choice",
        visibility: "private",
        source_language: "en",
        question_count: mockQuestions.length,
        default_exam_duration_minutes: 30,
        default_pass_threshold: 70,
        is_archived: false,
        last_studied_at: null,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      };
      return {
        data: {
          studySet,
          questions: mockQuestions,
          progressMap: new Map(),
          starredIds: new Set<string>(),
          chapters: ["Ch 1"],
          totalQuestions: mockQuestions.length,
          isLoadingMore: false,
          fetchId: 1,
        },
        isLoading: false,
        isError: false,
        error: null,
        refetch: vi.fn(),
        canEdit: false,
        toggleStar: vi.fn(),
        updateLocalProgress: vi.fn(),
        updateLocalQuestion: vi.fn(),
      };
    },
  };
});

function renderMode(ui: React.ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <ThemeProvider attribute="class" defaultTheme="light">
      <I18nProvider defaultLocale="en">
        <QueryClientProvider client={queryClient}>
          <PreferencesProvider deferRemoteFetch>
            <VFXProvider>{ui}</VFXProvider>
          </PreferencesProvider>
        </QueryClientProvider>
      </I18nProvider>
    </ThemeProvider>,
  );
}

describe("Sakuga VFX — Practice 100-Question Stress & Flashcards Integration", () => {
  beforeEach(() => {
    resetLocalPreferencesCache();
    vfxManager.destroy();
    window.localStorage.setItem(
      "studyhub-user-preferences",
      JSON.stringify({
        language: "en",
        default_shuffle_questions: false,
        default_shuffle_options: false,
        mode_preferences: {
          mc: { shuffle_options: false, auto_advance_ms: null },
          vfx: { mode: "anime", combo_effects: true, manga_effects: true },
        },
      }),
    );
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
    vi.restoreAllMocks();
  });

  it("simulates a 100-question Practice session with streaks, wrong reset, instant question switching, and single completion burst", async () => {
    mockQuestions = makeQuestions(100);
    const correctSpy = vi.spyOn(vfxManager, "triggerCorrect");
    const comboSpy = vi.spyOn(vfxManager, "triggerCombo");
    const completeSpy = vi.spyOn(vfxManager, "triggerComplete");

    renderMode(<PracticeClient setId="set-1" />);

    await waitFor(() => {
      expect(screen.getByText("Question prompt 1")).toBeInTheDocument();
    });

    for (let i = 1; i <= 100; i++) {
      // Answer #22 wrong to verify streak reset, all others right to hit 3/5/10/20 milestones
      const isRight = i !== 22;
      const optionRegex = isRight
        ? new RegExp(`Correct option ${i}$`)
        : new RegExp(`Wrong option ${i}$`);
      const opt = screen.getByRole("radio", { name: optionRegex });
      fireEvent.click(opt);

      if (i === 3) {
        expect(screen.getByTestId("vfx-combo-banner").textContent).toContain(
          "Nice!",
        );
      }
      if (i === 20) {
        expect(screen.getByTestId("vfx-combo-banner").textContent).toContain(
          "Unstoppable!",
        );
      }
      if (i === 25) {
        // After reset at 22: 23(1), 24(2), 25(3 -> Nice!)
        expect(screen.getByTestId("vfx-combo-banner").textContent).toContain(
          "Nice!",
        );
      }

      const buttons = screen.getAllByRole("button", {
        name: i < 100 ? /Next/i : /Finish/i,
      });
      fireEvent.click(buttons[buttons.length - 1]);
    }

    await waitFor(() => {
      expect(screen.getByText(/Session Complete/i)).toBeInTheDocument();
    });

    expect(correctSpy).toHaveBeenCalledTimes(99);
    expect(comboSpy).toHaveBeenCalled();
    expect(completeSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("99%")).toBeInTheDocument();
  }, 30_000);

  it("handles Flashcards flip, Know/Again rating feedback without delay, and single completion", async () => {
    mockQuestions = makeQuestions(3);
    const rateSpy = vi.spyOn(vfxManager, "triggerFlashcardRate");
    const completeSpy = vi.spyOn(vfxManager, "triggerComplete");

    renderMode(<FlashcardsClient setId="set-1" />);

    await waitFor(() => {
      expect(screen.getByText("Question prompt 1")).toBeInTheDocument();
    });

    // Flip card 1
    fireEvent.click(
      screen.getByRole("button", { name: /Flip card to reveal answer/i }),
    );
    expect(screen.getByText("Answer 1")).toBeInTheDocument();

    // Rate card 1 as Know it (Good / 3)
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Good/i }));
    });
    expect(rateSpy).toHaveBeenCalledWith(true, expect.anything());

    // Rate card 2 as Again (Still learning)
    await waitFor(() => {
      expect(screen.getByText("Question prompt 2")).toBeInTheDocument();
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Again/i }));
    });
    expect(rateSpy).toHaveBeenCalledWith(false, expect.anything());

    // Rate card 3 as Easy -> completes deck
    await waitFor(() => {
      expect(screen.getByText("Question prompt 3")).toBeInTheDocument();
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Easy/i }));
    });

    await waitFor(() => {
      expect(screen.getByText(/Session Complete/i)).toBeInTheDocument();
    });
    expect(completeSpy).toHaveBeenCalledTimes(1);
  });
});
