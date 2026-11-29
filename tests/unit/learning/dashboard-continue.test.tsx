import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DashboardView } from "@/components/analytics/dashboard-view";
import type { DashboardSummary } from "@/components/analytics/analytics-types";
import { I18nProvider } from "@/lib/i18n";
import type { StudySet } from "@/types/domain";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), prefetch: vi.fn() }),
}));
vi.mock("@/components/layout/api-client", async (original) => ({
  ...(await original<typeof import("@/components/layout/api-client")>()),
  isSupabaseConfiguredClient: () => true,
}));
vi.mock("@/components/pwa/PwaProvider", () => ({ useOptionalPwa: () => null }));

afterEach(cleanup);

describe("dashboard continue learning", () => {
  it("uses flashcards as the first continue action for a studied flashcard set", () => {
    const set = {
      id: "c324246c-fcb0-47be-aeba-2410d6d829a3",
      title: "My vocabulary",
      set_type: "flashcards",
      question_count: 12,
      last_studied_at: "2026-11-29T01:00:00Z",
    } as StudySet;
    const summary: DashboardSummary = {
      totalSets: 1, totalQuestions: 12, masteredQuestions: 0, dueForReview: 0,
      studyAccuracy: 0, streakDays: 0, dailyGoal: 20, todayAnswered: 0,
      continueSet: set, recentSets: [], recentExams: [], recentSessions: [],
      activeCheckpoints: [], activitySeries: [],
    };
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
    client.setQueryData(["dashboard"], summary);
    render(
      <QueryClientProvider client={client}>
        <I18nProvider defaultLocale="en"><DashboardView /></I18nProvider>
      </QueryClientProvider>,
    );
    const card = screen.getByText("Continue learning").closest("[data-slot='card']");
    expect(card).not.toBeNull();
    const links = within(card as HTMLElement).getAllByRole("link");
    expect(links[1]).toHaveAttribute("href", `/sets/${set.id}/flashcards`);
    expect(links[1]).toHaveAccessibleName(/flashcards/i);
  });
});
