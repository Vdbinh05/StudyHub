import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExamTimer } from "@/components/exam/ExamTimer";
import { MatchClient } from "@/components/learning/MatchClient";
import { I18nProvider } from "@/lib/i18n";

vi.mock("sonner", () => ({ toast: { warning: vi.fn() } }));
vi.mock("@/lib/preferences", () => ({
  useUserPreferences: () => ({ preferences: { reduced_motion: true }, playFeedbackSound: vi.fn() }),
}));
vi.mock("@/lib/learning/api-client", () => ({
  createStudySession: vi.fn().mockResolvedValue({ id: "match-session" }),
  updateStudySession: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/components/learning/FocusModeShell", () => ({
  FocusModeShell: ({ children, headerRight }: { children: ReactNode; headerRight: ReactNode }) => (
    <main>{headerRight}{children}</main>
  ),
}));
vi.mock("@/components/learning/useStudySetBundle", () => ({
  useStudySetBundle: () => ({
    data: {
      studySet: { title: "Vocabulary" },
      chapters: [],
      questions: [{ id: "card", prompt: "Assimilate", back_text: "Absorb and integrate" }],
    },
  }),
}));

let visibility: DocumentVisibilityState;
function setVisibility(state: DocumentVisibilityState) {
  act(() => {
    visibility = state;
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

function restorePage() {
  act(() => {
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
}

function advance(ms: number) {
  act(() => vi.advanceTimersByTime(ms));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("Visible study clocks and restored study pages", () => {
  it("suspends exam countdown paints while hidden and still submits at the original deadline", () => {
    const onExpire = vi.fn();
    render(
      <I18nProvider defaultLocale="en">
        <ExamTimer expiresAtIso={new Date(Date.now() + 65_000).toISOString()} serverClockOffsetMs={0} active onExpire={onExpire} />
      </I18nProvider>,
    );

    expect(screen.getByRole("timer")).toHaveTextContent("01:05");
    setVisibility("hidden");
    advance(9_000);
    expect(screen.getByRole("timer")).toHaveTextContent("01:05");
    expect(onExpire).not.toHaveBeenCalled();

    visibility = "visible"; // A history restore may precede visibilitychange.
    restorePage();
    expect(screen.getByRole("timer")).toHaveTextContent("00:56");
    setVisibility("hidden");
    advance(56_000);
    expect(screen.getByRole("timer")).toHaveTextContent("00:56");
    expect(onExpire).toHaveBeenCalledTimes(1);

    setVisibility("visible");
    restorePage();
    act(() => window.dispatchEvent(new Event("online")));
    advance(5_000);
    expect(screen.getByRole("timer")).toHaveTextContent("00:00");
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it("retries a failed exam submission after expiry and cancels the pending retry on unmount", () => {
    const onExpire = vi.fn().mockReturnValue(false);
    const { unmount } = render(
      <I18nProvider defaultLocale="en">
        <ExamTimer expiresAtIso={new Date(Date.now() + 1_000).toISOString()} serverClockOffsetMs={0} active onExpire={onExpire} />
      </I18nProvider>,
    );

    setVisibility("hidden");
    advance(1_000);
    expect(onExpire).toHaveBeenCalledTimes(1);
    advance(4_000);
    expect(onExpire).toHaveBeenCalledTimes(1);
    act(() => window.dispatchEvent(new Event("online")));
    expect(onExpire).toHaveBeenCalledTimes(2);
    advance(4_999);
    expect(onExpire).toHaveBeenCalledTimes(2);
    advance(1);
    expect(onExpire).toHaveBeenCalledTimes(3);
    unmount();
    advance(10_000);
    expect(onExpire).toHaveBeenCalledTimes(3);
  });

  function renderMatch() {
    return render(
      <QueryClientProvider client={new QueryClient()}>
        <I18nProvider defaultLocale="en"><MatchClient setId="match-qa" /></I18nProvider>
      </QueryClientProvider>,
    );
  }

  it("keeps the timed Match clock dormant when the player opts out", () => {
    const interval = vi.spyOn(window, "setInterval");
    renderMatch();
    fireEvent.click(screen.getByRole("switch", { name: "Show live timer" }));
    fireEvent.click(screen.getByRole("button", { name: "Start Matching" }));
    expect(screen.getByRole("button", { name: "Prompt: Assimilate" })).toBeInTheDocument();
    expect(screen.queryByText("00:00.0")).toBeNull();
    expect(interval.mock.calls.some(([, delay]) => delay === 100)).toBe(false);
  });

  it("reconciles the Match clock by elapsed time after hiding and history restore", () => {
    renderMatch();
    fireEvent.click(screen.getByRole("button", { name: "Start Matching" }));
    advance(400);
    expect(screen.getByText("00:00.4")).toBeVisible();
    setVisibility("hidden");
    advance(3_600);
    expect(screen.getByText("00:00.4")).toBeVisible();
    visibility = "visible";
    restorePage();
    expect(screen.getByText("00:04.0")).toBeVisible();
    advance(100);
    expect(screen.getByText("00:04.1")).toBeVisible();
  });
});
