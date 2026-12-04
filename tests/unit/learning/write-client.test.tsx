import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { WriteClient } from "@/components/learning/WriteClient";
import { I18nProvider } from "@/lib/i18n";
import type { Question } from "@/types/domain";

const { createSession, recordAnswer, completeSession } = vi.hoisted(() => ({
  createSession: vi.fn(async () => ({ id: "write-session" })),
  recordAnswer: vi.fn(),
  completeSession: vi.fn(async () => ({})),
}));

vi.mock("@/lib/learning/api-client", () => ({
  createStudySession: createSession,
  recordStudySessionAnswer: recordAnswer,
  updateStudySession: completeSession,
  upsertQuestionProgress: vi.fn(async () => ({})),
}));

vi.mock("@/lib/preferences", () => ({
  useUserPreferences: () => ({
    preferences: { reduced_motion: true },
    playFeedbackSound: vi.fn(),
  }),
}));

vi.mock("@/components/learning/useStudySetBundle", () => {
  const question: Question = {
    id: "vocabulary-card",
    study_set_id: "vocabulary-set",
    question_type: "flashcard",
    position: 0,
    chapter: null,
    prompt: "environment",
    prompt_image_url: null,
    back_text: "môi trường",
    back_image_url: null,
    explanation: null,
    hint: null,
    difficulty: "medium",
    source_metadata: {},
    created_at: "",
    updated_at: "",
  };

  const bundle = {
    studySet: { id: "vocabulary-set", title: "English vocabulary" },
    questions: [question],
    chapters: [],
    progressMap: new Map(),
    starredIds: new Set(),
  };
  return {
    useStudySetBundle: () => ({ data: bundle, updateLocalProgress: vi.fn() }),
    StudyEmptyState: () => null,
    StudyErrorState: () => null,
    StudyLoadingSkeleton: () => null,
  };
});

vi.mock("@/components/learning/ContextualQuestionEditorModal", () => ({
  ContextualQuestionEditorModal: () => null,
}));
vi.mock("@/components/learning/QuestionNotesAndReportBar", () => ({
  QuestionNotesAndReportBar: () => null,
}));

beforeEach(() => {
  vi.clearAllMocks();
});

it.each([
  {
    locale: "vi",
    switchLabel: "Đổi sang xem nghĩa, gõ từ",
    inputLabel: "Nhập từ tương ứng",
    feedback: "Đáp án gần khớp. Bạn muốn tính là đúng hay sai?",
    decision: "Tính là đúng",
    isCorrect: true,
  },
  {
    locale: "en",
    switchLabel: "Switch to typing the term",
    inputLabel: "Type the term",
    feedback: "Close match. Mark it correct or incorrect?",
    decision: "Mark incorrect",
    isCorrect: false,
  },
] as const)("records $decision once after a near match", async ({
  locale, switchLabel, inputLabel, feedback, decision, isCorrect,
}) => {
  const pendingSave = Promise.withResolvers<{ progress: null }>();
  recordAnswer.mockReturnValueOnce(pendingSave.promise);
  const user = userEvent.setup();
  render(
    <I18nProvider defaultLocale={locale}>
      <QueryClientProvider client={new QueryClient()}>
        <WriteClient setId="vocabulary-set" />
      </QueryClientProvider>
    </I18nProvider>,
  );

  expect(screen.getByRole("heading", { name: "environment" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: switchLabel }));
  expect(screen.getByRole("heading", { name: "môi trường" })).toBeInTheDocument();
  await user.type(screen.getByRole("textbox", { name: inputLabel }), "enviroment{Enter}");
  expect(screen.getByText(feedback)).toBeInTheDocument();
  expect(screen.getByText("environment")).toBeInTheDocument();
  expect(recordAnswer).not.toHaveBeenCalled();

  await user.click(screen.getByRole("button", { name: decision }));
  expect(recordAnswer).toHaveBeenCalledExactlyOnceWith(
    "write-session",
    expect.objectContaining({ typed_answer: "enviroment", is_correct: isCorrect }),
  );
  expect(completeSession).not.toHaveBeenCalled();
  pendingSave.resolve({ progress: null });
  await waitFor(() => expect(completeSession).toHaveBeenCalledWith(
    "write-session",
    expect.objectContaining({ completed_items: 1, correct_items: Number(isCorrect) }),
  ));
});
