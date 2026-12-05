import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "@/lib/i18n";
import { ImportWizard } from "@/components/import/ImportWizard";
import { StepCommit, type CommitProgressState } from "@/components/import/StepImportOptionsAndCommit";
import type {
  ImportCommitRequestBody,
  ImportCommitResponse,
  OccurrenceCommitOutcome,
  ParsedQuestion,
} from "@/types/import";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    prefetch: vi.fn(),
  }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/sets/11111111-1111-4111-8111-111111111111/import",
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => null,
  tryCreateClient: () => null,
  isSupabaseConfigured: () => false,
}));

function installDomStubs() {
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (typeof globalThis.IntersectionObserver === "undefined") {
    globalThis.IntersectionObserver = class IntersectionObserver {
      readonly root = null;
      readonly rootMargin = "";
      readonly thresholds = [];
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    };
  }
  if (!window.matchMedia) {
    window.matchMedia = (query: string) =>
      ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }) as MediaQueryList;
  }
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = vi.fn();
  }
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () =>
      ({
        width: 1024,
        height: 768,
        top: 0,
        left: 0,
        bottom: 768,
        right: 1024,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect,
  );
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get: () => 800,
  });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get: () => 800,
  });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get: () => 1024,
  });
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get: () => 1024,
  });
}

function renderWithProviders(
  ui: React.ReactElement,
  locale: "vi" | "en" = "vi",
) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <I18nProvider defaultLocale={locale}>{ui}</I18nProvider>
    </QueryClientProvider>,
  );
}

function makeChoiceQuestion(
  num: number,
  prompt: string,
  options: Array<{ label: string; content: string; isCorrect: boolean }>,
  overrides: Partial<ParsedQuestion> = {},
): ParsedQuestion {
  const occId = `occ-q-${num}`;
  return {
    tempId: occId,
    occurrenceId: occId,
    occurrenceIndex: num - 1,
    index: num - 1,
    localQuestionNumber: num,
    questionType: "single_choice",
    prompt,
    options: options.map((opt, idx) => ({
      id: `opt-${num}-${idx}`,
      label: opt.label,
      content: opt.content,
      isCorrect: opt.isCorrect,
      detectedBy: opt.isCorrect ? ["asterisk_prefix"] : [],
    })),
    acceptedAnswers: [],
    tags: [],
    difficulty: "medium",
    detectedBy: options.some((o) => o.isCorrect) ? ["asterisk_prefix"] : ["none"],
    issues: [],
    source: {
      fileName: "AIRLAW_500_StudyHub.txt",
      sourceFormat: "eduquiz_txt",
      questionIndexInFile: num,
    },
    ...overrides,
  };
}

describe(
  "Import Confirmation, Duplicate Choices & Step 3 4-Bucket Accounting UI",
  { timeout: 25_000 },
  () => {
  beforeEach(() => {
    installDomStubs();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("allows .md files in Step 1 file picker accept attribute and helper copy in both VI and EN", () => {
    const { unmount } = renderWithProviders(
      <ImportWizard
        studySetId="11111111-1111-4111-8111-111111111111"
        studySetTitle="Meteorology Set"
        existingQuestionCount={0}
      />,
      "vi",
    );

    const fileInputVi = document.querySelector(
      "#import-file-input",
    ) as HTMLInputElement;
    expect(fileInputVi).toBeTruthy();
    expect(fileInputVi.accept).toContain(".md");
    expect(document.body.textContent ?? "").toMatch(/\.md|Markdown/i);
    unmount();

    renderWithProviders(
      <ImportWizard
        studySetId="11111111-1111-4111-8111-111111111111"
        studySetTitle="Meteorology Set"
        existingQuestionCount={0}
      />,
      "en",
    );
    const fileInputEn = document.querySelector(
      "#import-file-input",
    ) as HTMLInputElement;
    expect(fileInputEn.accept).toContain(".md");
    expect(document.body.textContent ?? "").toMatch(/\.md|Markdown/i);
  });

  it("surfaces Duplicate Handling Panel outside <details> with separate Exact vs Similar counts, 3 clear user choices, and exact dynamic confirm counter", async () => {
    const user = userEvent.setup();
    // 4 questions:
    // #1: Anchor for exact duplicate
    // #2: Exact 100% duplicate of #1
    // #3: Anchor for near-duplicate
    // #4: Near-duplicate of #3 (different correct answer / distractor)
    const parsedQuestions: ParsedQuestion[] = [
      makeChoiceQuestion(1, "An aircraft intercepted by another aircraft shall immediately select Mode A:", [
        { label: "A", content: "Code 7000", isCorrect: false },
        { label: "B", content: "Code 7700", isCorrect: true },
        { label: "C", content: "Code 7500", isCorrect: false },
        { label: "D", content: "Code 7600", isCorrect: false },
      ]),
      makeChoiceQuestion(2, "An aircraft intercepted by another aircraft shall immediately select Mode A:", [
        { label: "A", content: "Code 7000", isCorrect: false },
        { label: "B", content: "Code 7700", isCorrect: true },
        { label: "C", content: "Code 7500", isCorrect: false },
        { label: "D", content: "Code 7600", isCorrect: false },
      ]),
      makeChoiceQuestion(3, "Which constant pressure chart is standard for flight level 100 in aviation meteorology?", [
        { label: "A", content: "850 hPa", isCorrect: false },
        { label: "B", content: "700 hPa", isCorrect: true },
        { label: "C", content: "500 hPa", isCorrect: false },
        { label: "D", content: "300 hPa", isCorrect: false },
      ]),
      makeChoiceQuestion(4, "Which constant pressure chart is standard for flight level 390 in aviation meteorology?", [
        { label: "A", content: "850 hPa", isCorrect: false },
        { label: "B", content: "200 hPa", isCorrect: true },
        { label: "C", content: "500 hPa", isCorrect: false },
        { label: "D", content: "300 hPa", isCorrect: false },
      ]),
    ];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/api/import/parse")) {
          return new Response(
            JSON.stringify({
              data: {
                format: "eduquiz_txt",
                questions: parsedQuestions,
                issues: [],
                ruleUsed: { mode: "auto" },
                summary: {
                  totalDetected: 4,
                  validCount: 4,
                  warningCount: 2,
                  errorCount: 0,
                  duplicateCount: 2,
                  missingAnswerCount: 0,
                  conflictCount: 0,
                },
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ data: {} }), { status: 200 });
      }),
    );

    renderWithProviders(
      <ImportWizard
        studySetId="11111111-1111-4111-8111-111111111111"
        studySetTitle="Air Law Set"
        existingQuestionCount={12}
      />,
      "vi",
    );

    await user.click(screen.getByRole("tab", { name: /Dán văn bản/i }));
    fireEvent.change(screen.getByLabelText(/Dán nội dung câu hỏi/i), {
      target: { value: "raw" },
    });
    await user.click(screen.getByRole("button", { name: /Phân tích & Tiếp tục/i }));

    const dupPanel = await screen.findByTestId("step2-duplicate-choice-panel");
    // Must NOT be inside a collapsed <details>
    expect(dupPanel.closest("details")).toBeNull();

    // Clearly separates "Câu trùng hoàn toàn" (1) and "Câu có nội dung tương tự" (1)
    expect(within(dupPanel).getByText(/^Câu trùng hoàn toàn$/i)).toBeInTheDocument();
    expect(within(dupPanel).getByText(/^Câu có nội dung tương tự$/i)).toBeInTheDocument();

    // Default choice is ALWAYS Keep All ("Giữ tất cả câu hỏi — mặc định") -> Confirm says "Nhập 4 câu hỏi"
    const keepAllRadio = within(dupPanel).getByRole("radio", {
      name: /Giữ tất cả câu hỏi/i,
    });
    expect(keepAllRadio).toHaveAttribute("aria-checked", "true");
    expect(
      screen.getAllByRole("button", { name: /^Nhập 4 câu hỏi$/i }).length,
    ).toBeGreaterThan(0);

    // Choice 2: "Bỏ qua câu trùng lặp" -> skips ONLY exact duplicate (1), confirm updates to "Nhập 3 câu hỏi"
    const skipExactRadio = within(dupPanel).getByRole("radio", {
      name: /Bỏ qua câu trùng lặp/i,
    });
    await user.click(skipExactRadio);
    expect(skipExactRadio).toHaveAttribute("aria-checked", "true");
    await waitFor(() => {
      expect(
        screen.getAllByRole("button", { name: /^Nhập 3 câu hỏi$/i }).length,
      ).toBeGreaterThan(0);
    });

    // Choice 3: "Xem xét và quyết định từng câu" -> switches back to keep_both ("Nhập 4 câu hỏi"), filters to duplicates & expands comparison
    const reviewEachRadio = within(dupPanel).getByRole("radio", {
      name: /Xem xét và quyết định từng câu/i,
    });
    await user.click(reviewEachRadio);
    expect(reviewEachRadio).toHaveAttribute("aria-checked", "true");
    await waitFor(() => {
      expect(
        screen.getAllByRole("button", { name: /^Nhập 4 câu hỏi$/i }).length,
      ).toBeGreaterThan(0);
    });
    // Expanded comparison drawer shows "Giữ bản này, bỏ bản khác"
    const keepOnlyBtns = await screen.findAllByRole("button", {
      name: /Giữ bản này, bỏ bản khác/i,
    });
    await user.click(keepOnlyBtns[0]!);

    // Manually skipping 1 item dynamically updates confirm button to "Nhập 3 câu hỏi"
    await waitFor(() => {
      expect(
        screen.getAllByRole("button", { name: /^Nhập 3 câu hỏi$/i }).length,
      ).toBeGreaterThan(0);
    });

    // Because existingQuestionCount > 0, "Ghi đè câu đã có trong học phần" is also offered explicitly
    expect(
      within(dupPanel).getByRole("radio", {
        name: /Ghi đè câu đã có trong học phần/i,
      }),
    ).toBeInTheDocument();
  }, 25_000);

  it("states '0 câu trùng hoàn toàn bị bỏ' when only similar/reordered questions exist and user selects Skip Duplicates", async () => {
    const user = userEvent.setup();
    const similarOnly: ParsedQuestion[] = [
      makeChoiceQuestion(1, "Which of the following statements about QNH and QFE is true?", [
        { label: "A", content: "QNH can be equal to QFE", isCorrect: true },
        { label: "B", content: "QNH is always greater", isCorrect: false },
      ]),
      makeChoiceQuestion(2, "Which of the following statements about QNH and QFE is true?", [
        { label: "A", content: "QNH is always equal to QFE", isCorrect: true },
        { label: "B", content: "QNH is never equal", isCorrect: false },
      ]),
    ];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/api/import/parse")) {
          return new Response(
            JSON.stringify({
              data: {
                format: "eduquiz_txt",
                questions: similarOnly,
                issues: [],
                ruleUsed: { mode: "auto" },
                summary: {
                  totalDetected: 2,
                  validCount: 2,
                  warningCount: 1,
                  errorCount: 0,
                  duplicateCount: 1,
                  missingAnswerCount: 0,
                  conflictCount: 0,
                },
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ data: {} }), { status: 200 });
      }),
    );

    renderWithProviders(
      <ImportWizard
        studySetId="11111111-1111-4111-8111-111111111111"
        studySetTitle="Meteorology Similar Only"
        existingQuestionCount={0}
      />,
      "vi",
    );

    await user.click(screen.getByRole("tab", { name: /Dán văn bản/i }));
    fireEvent.change(screen.getByLabelText(/Dán nội dung câu hỏi/i), {
      target: { value: "raw" },
    });
    await user.click(screen.getByRole("button", { name: /Phân tích & Tiếp tục/i }));

    const dupPanel = await screen.findByTestId("step2-duplicate-choice-panel");
    await user.click(
      within(dupPanel).getByRole("radio", { name: /Bỏ qua câu trùng lặp/i }),
    );

    expect(within(dupPanel).getByText(/0 câu trùng hoàn toàn bị bỏ/i)).toBeInTheDocument();
    expect(
      screen.getAllByRole("button", { name: /^Nhập 2 câu hỏi$/i }).length,
    ).toBeGreaterThan(0);
  }, 25_000);

  it("accumulates multi-chunk outcomes (500 + 400 = 900) without letting Chunk 1 fallback sessionAccounting (400) overwrite 900, and guards rapid double-clicks", async () => {
    const user = userEvent.setup();
    const questions900: ParsedQuestion[] = Array.from({ length: 900 }, (_, i) =>
      makeChoiceQuestion(i + 1, `Meteorology Question #${i + 1} unique stem ${i}`, [
        { label: "A", content: `Opt A ${i}`, isCorrect: true },
        { label: "B", content: `Opt B ${i}`, isCorrect: false },
      ]),
    );

    const commitPayloads: ImportCommitRequestBody[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/api/import/parse")) {
          return new Response(
            JSON.stringify({
              data: {
                format: "eduquiz_txt",
                questions: questions900,
                issues: [],
                ruleUsed: { mode: "auto" },
                summary: {
                  totalDetected: 900,
                  validCount: 900,
                  warningCount: 0,
                  errorCount: 0,
                  duplicateCount: 0,
                  missingAnswerCount: 0,
                  conflictCount: 0,
                },
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.includes("/api/import/commit")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as ImportCommitRequestBody;
          commitPayloads.push(body);
          const outcomes: OccurrenceCommitOutcome[] = body.questions.map((q, idx) => ({
            occurrenceId: q.occurrenceId,
            occurrenceIndex: q.occurrenceIndex ?? idx,
            persistenceResult: "persisted",
            committedQuestionId: `saved-${body.chunkIndex}-${idx}`,
          }));
          const cumulativeTotal =
            (body.chunkIndex ?? 0) === 0 ? outcomes.length : 500 + outcomes.length;
          // Simulate Bug W3 server fallback where single-chunk sessionAccounting only reflects current chunk (400 on Chunk 1)!
          const chunkOnlyAcc = {
            detected: outcomes.length,
            persisted: outcomes.length,
            excluded: 0,
            consolidated: 0,
            pendingCorrection: 0,
            failed: 0,
          };
          const resp: ImportCommitResponse = {
            importSessionId: body.importSessionId ?? "sess-900",
            importJobId: "job-900",
            studySetId: body.studySetId,
            chunkIndex: body.chunkIndex ?? 0,
            totalChunks: body.totalChunks ?? 2,
            importedCount: outcomes.length,
            skippedCount: 0,
            replacedCount: 0,
            failedCount: 0,
            replayedCount: 0,
            totalSetQuestions: cumulativeTotal,
            idempotentReplay: false,
            outcomes,
            chunkAccounting: { ...chunkOnlyAcc, submitted: outcomes.length },
            sessionAccounting: chunkOnlyAcc,
            reconciliation: {
              importSessionId: body.importSessionId ?? "sess-900",
              initialStudySetCount: (body.chunkIndex ?? 0) === 0 ? 0 : 500,
              deletedExistingRecords: 0,
              expectedNewRecords: outcomes.length,
              actualCommittedNewRecords: outcomes.length,
              updatedExistingRecords: 0,
              finalVisibleStudySetCount: cumulativeTotal,
              dbQuestionCount: cumulativeTotal,
              countTriggerSynced: true,
              isReconciled: true,
            },
            diagnostics: [],
            retainedTempPaths: [],
            errors: [],
          };
          return new Response(JSON.stringify({ data: resp }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ data: {} }), { status: 200 });
      }),
    );

    renderWithProviders(
      <ImportWizard
        studySetId="11111111-1111-4111-8111-111111111111"
        studySetTitle="Meteorology 900Q"
        existingQuestionCount={0}
      />,
      "vi",
    );

    await user.click(screen.getByRole("tab", { name: /Dán văn bản/i }));
    fireEvent.change(screen.getByLabelText(/Dán nội dung câu hỏi/i), {
      target: { value: "raw-900" },
    });
    await user.click(screen.getByRole("button", { name: /Phân tích & Tiếp tục/i }));

    const confirmButtons = await screen.findAllByRole("button", {
      name: /^Nhập 900 câu hỏi$/i,
    });
    // Rapid synchronous double-click MUST NOT start two concurrent sessions
    fireEvent.click(confirmButtons[0]!);
    fireEvent.click(confirmButtons[0]!);

    await waitFor(
      () => {
        expect(commitPayloads).toHaveLength(2);
      },
      { timeout: 15_000 },
    );

    expect(commitPayloads[0]?.importSessionId).toBe(
      commitPayloads[1]?.importSessionId,
    );

    const grid = await screen.findByLabelText(/Bảng đối soát số lượng nhập/i);
    // Must accumulate 500 + 400 = 900 (NOT 400!)
    expect(within(grid).getByTestId("bucket-total-source")).toHaveTextContent("900");
    expect(within(grid).getByTestId("bucket-added-success")).toHaveTextContent("900");
    expect(within(grid).getByTestId("bucket-overwritten")).toHaveTextContent("0");
    expect(within(grid).getByTestId("bucket-user-skipped")).toHaveTextContent("0");
    expect(within(grid).getByTestId("bucket-failed")).toHaveTextContent("0");
  }, 25_000);

  it("enforces 4-bucket invariant, suppresses false success banner on failure/mismatch, lists every unimported question with #sourceIndex + reason + duplicate target, and supports Sửa & Nhập lại without re-importing saved items", async () => {
    const user = userEvent.setup();
    // 4 questions:
    // #52: Valid anchor
    // #85: Exact duplicate of #52 (user will choose Skip Exact Duplicates -> userApprovedSkipped = 1)
    // #90: Valid question that fails media upload on first commit -> failed = 1, then succeeds on "Nhập lại"!
    // #95: Valid question manually excluded by user -> userApprovedSkipped = 1 (user will click "Sửa" -> edit & import!)
    const q52 = makeChoiceQuestion(52, "SSR transponder Mode A emergency code:", [
      { label: "A", content: "Code 7000", isCorrect: false },
      { label: "B", content: "Code 7700", isCorrect: true },
    ]);
    const q85 = makeChoiceQuestion(85, "SSR transponder Mode A emergency code:", [
      { label: "A", content: "Code 7000", isCorrect: false },
      { label: "B", content: "Code 7700", isCorrect: true },
    ]);
    const q90 = makeChoiceQuestion(90, "Runway threshold fixed unidirectional lights colour:", [
      { label: "A", content: "Green", isCorrect: true },
      { label: "B", content: "Yellow", isCorrect: false },
    ]);
    const q95 = makeChoiceQuestion(95, "Surface before runway threshold exceeding 60m markings:", [
      { label: "A", content: "Chevrons", isCorrect: true },
      { label: "B", content: "Arrows", isCorrect: false },
    ]);

    let failQ90Once = true;
    const commitCalls: ImportCommitRequestBody[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/api/import/parse")) {
          return new Response(
            JSON.stringify({
              data: {
                format: "eduquiz_txt",
                questions: [q52, q85, q90, q95],
                issues: [],
                ruleUsed: { mode: "auto" },
                summary: {
                  totalDetected: 4,
                  validCount: 4,
                  warningCount: 1,
                  errorCount: 0,
                  duplicateCount: 1,
                  missingAnswerCount: 0,
                  conflictCount: 0,
                },
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.includes("/api/import/commit")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as ImportCommitRequestBody;
          commitCalls.push(body);

          const outcomes: OccurrenceCommitOutcome[] = body.questions.map((item, idx) => {
            if (item.occurrenceId === "occ-q-90" && failQ90Once) {
              failQ90Once = false;
              return {
                occurrenceId: item.occurrenceId,
                occurrenceIndex: item.occurrenceIndex ?? idx,
                persistenceResult: "failed",
                errorCode: "MEDIA_UPLOAD_FAILED",
              };
            }
            if (item.userDecision?.action === "exclude") {
              return {
                occurrenceId: item.occurrenceId,
                occurrenceIndex: item.occurrenceIndex ?? idx,
                persistenceResult: "excluded",
              };
            }
            if (body.duplicatePolicy === "skip" && item.occurrenceId === "occ-q-85") {
              return {
                occurrenceId: item.occurrenceId,
                occurrenceIndex: item.occurrenceIndex ?? idx,
                persistenceResult: "excluded",
                errorCode: "EXACT_DUPLICATE_SKIPPED",
              };
            }
            return {
              occurrenceId: item.occurrenceId,
              occurrenceIndex: item.occurrenceIndex ?? idx,
              persistenceResult: "persisted",
              committedQuestionId: `db-${item.occurrenceId}`,
            };
          });

          const persisted = outcomes.filter((o) => o.persistenceResult === "persisted").length;
          const excluded = outcomes.filter((o) => o.persistenceResult === "excluded").length;
          const failed = outcomes.filter((o) => o.persistenceResult === "failed").length;

          const resp: ImportCommitResponse = {
            importSessionId: body.importSessionId ?? "sess-4",
            importJobId: "job-4",
            studySetId: body.studySetId,
            chunkIndex: 0,
            totalChunks: 1,
            importedCount: persisted,
            skippedCount: excluded,
            replacedCount: 0,
            failedCount: failed,
            replayedCount: 0,
            totalSetQuestions: persisted,
            idempotentReplay: false,
            outcomes,
            chunkAccounting: {
              submitted: outcomes.length,
              detected: outcomes.length,
              persisted,
              excluded,
              consolidated: 0,
              pendingCorrection: 0,
              failed,
            },
            sessionAccounting: {
              detected: outcomes.length,
              persisted,
              excluded,
              consolidated: 0,
              pendingCorrection: 0,
              failed,
            },
            reconciliation: {
              importSessionId: body.importSessionId ?? "sess-4",
              initialStudySetCount: 0,
              deletedExistingRecords: 0,
              expectedNewRecords: persisted + failed,
              actualCommittedNewRecords: persisted,
              updatedExistingRecords: 0,
              finalVisibleStudySetCount: persisted,
              dbQuestionCount: persisted,
              countTriggerSynced: true,
              isReconciled: failed === 0,
            },
            diagnostics: [],
            retainedTempPaths: [],
            errors:
              failed > 0
                ? [
                    {
                      index: 2,
                      occurrenceId: "occ-q-90",
                      code: "MEDIA_UPLOAD_FAILED",
                      message: "Media upload failed",
                    },
                  ]
                : [],
          };
          return new Response(JSON.stringify({ data: resp }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ data: {} }), { status: 200 });
      }),
    );

    renderWithProviders(
      <ImportWizard
        studySetId="11111111-1111-4111-8111-111111111111"
        studySetTitle="Air Law 4Q"
        existingQuestionCount={0}
      />,
      "vi",
    );

    await user.click(screen.getByRole("tab", { name: /Dán văn bản/i }));
    fireEvent.change(screen.getByLabelText(/Dán nội dung câu hỏi/i), {
      target: { value: "raw" },
    });
    await user.click(screen.getByRole("button", { name: /Phân tích & Tiếp tục/i }));

    // Choose "Bỏ qua câu trùng lặp" -> skips #85 (4 -> 3)
    const dupPanel = await screen.findByTestId("step2-duplicate-choice-panel");
    await user.click(
      within(dupPanel).getByRole("radio", { name: /Bỏ qua câu trùng lặp/i }),
    );

    // Also manually exclude #95 (4th row "Bỏ qua") -> confirm counter becomes "Nhập 2 câu hỏi" (#52 and #90)
    const rowSkipBtns = screen.getAllByRole("button", { name: /^Bỏ qua$/i });
    await user.click(rowSkipBtns[3]!);

    await waitFor(() => {
      expect(
        screen.getAllByRole("button", { name: /^Nhập 2 câu hỏi$/i }).length,
      ).toBeGreaterThan(0);
    });

    await user.click(screen.getAllByRole("button", { name: /^Nhập 2 câu hỏi$/i })[0]!);

    // Step 3: #52 persisted (1), #85 + #95 user-skipped (2), #90 failed (1) => Total 4 = 1 + 0 + 2 + 1!
    const grid = await screen.findByLabelText(/Bảng đối soát số lượng nhập/i);
    expect(within(grid).getByTestId("bucket-total-source")).toHaveTextContent("4");
    expect(within(grid).getByTestId("bucket-added-success")).toHaveTextContent("1");
    expect(within(grid).getByTestId("bucket-overwritten")).toHaveTextContent("0");
    expect(within(grid).getByTestId("bucket-user-skipped")).toHaveTextContent("2");
    expect(within(grid).getByTestId("bucket-failed")).toHaveTextContent("1");

    // MUST NOT show false complete-success banner while failedCount > 0!
    expect(
      screen.queryByText(/Nhập & đối soát dữ liệu hoàn tất/i),
    ).not.toBeInTheDocument();

    // Detailed Unimported List shows all 3 unimported items (#85, #90, #95) with #sourceIndex, prompt, reason, and colliding #52!
    const unimportedList = screen.getByTestId("unimported-questions-list");
    expect(within(unimportedList).getByText(/#85/)).toBeInTheDocument();
    expect(within(unimportedList).getByText(/Trùng với Câu #52/i)).toBeInTheDocument();
    expect(within(unimportedList).getByText(/#90/)).toBeInTheDocument();
    expect(
      within(unimportedList).getByText(/Runway threshold fixed unidirectional lights/i),
    ).toBeInTheDocument();
    expect(within(unimportedList).getByText(/#95/)).toBeInTheDocument();

    // Click "Nhập lại" on #90 -> retries ONLY #90 (does NOT re-import #52!)
    const item90Card = within(unimportedList).getByTestId("unimported-item-occ-q-90");
    await user.click(within(item90Card).getByRole("button", { name: /Nhập lại/i }));

    await waitFor(() => {
      expect(commitCalls).toHaveLength(2);
    });
    expect(commitCalls[1]?.questions.map((q) => q.occurrenceId)).toEqual([
      "occ-q-90",
    ]);

    // Now 2 persisted (#52, #90), 2 user-skipped (#85, #95), 0 failed!
    await waitFor(() => {
      const refreshedGrid = screen.getByLabelText(/Bảng đối soát số lượng nhập/i);
      expect(within(refreshedGrid).getByTestId("bucket-added-success")).toHaveTextContent("2");
      expect(within(refreshedGrid).getByTestId("bucket-failed")).toHaveTextContent("0");
    });

    // Now click "Sửa" on #95 -> returns to Step 2 focused on #95 with inline editor open and re-included!
    const item95Card = within(
      screen.getByTestId("unimported-questions-list"),
    ).getByTestId("unimported-item-occ-q-95");
    await user.click(within(item95Card).getByRole("button", { name: /^Sửa$/i }));

    // Step 2 editor is open for #95, and Confirm button imports ONLY the 1 newly re-included question (#95)!
    const promptTextarea = await screen.findByLabelText(/Nội dung câu hỏi \/ Mặt trước/i);
    expect((promptTextarea as HTMLTextAreaElement).value).toContain(
      "Surface before runway threshold",
    );
    fireEvent.change(promptTextarea, {
      target: { value: "Surface before runway threshold exceeding 60m [EDITED]" },
    });
    fireEvent.blur(promptTextarea);

    const importRemainingBtns = await screen.findAllByRole("button", {
      name: /^Nhập 1 câu hỏi$/i,
    });
    await user.click(importRemainingBtns[0]!);

    await waitFor(() => {
      expect(commitCalls).toHaveLength(3);
    });
    // Must ONLY send #95, NEVER re-sending already-persisted #52 or #90!
    expect(
      commitCalls[2]?.questions.filter((q) => !q.isStub).map((q) => q.occurrenceId),
    ).toEqual(["occ-q-95"]);
  }, 25_000);

  it("never renders complete-success banner when reconciliation is unbalanced or persisted count differs from confirmed count", () => {
    const mismatchProgress: CommitProgressState = {
      status: "completed",
      importSessionId: "sess-mismatch",
      completedChunks: 1,
      totalChunks: 1,
      confirmedImportCount: 900,
      importedCount: 898,
      skippedCount: 2,
      replacedCount: 0,
      failedCount: 0,
      pendingCorrectionCount: 0,
      totalSetQuestions: 898,
      accounting: {
        detected: 900,
        persisted: 898,
        excluded: 2,
        consolidated: 0,
        pendingCorrection: 0,
        failed: 0,
      },
      reconciliation: {
        importSessionId: "sess-mismatch",
        initialStudySetCount: 0,
        deletedExistingRecords: 0,
        expectedNewRecords: 898,
        actualCommittedNewRecords: 898,
        updatedExistingRecords: 0,
        finalVisibleStudySetCount: 898,
        dbQuestionCount: 898,
        countTriggerSynced: true,
        isReconciled: true,
      },
      errorMessage: null,
    };

    renderWithProviders(
      <StepCommit
        locale="vi"
        studySetId="11111111-1111-4111-8111-111111111111"
        studySetTitle="Meteorology Mismatch Check"
        progress={mismatchProgress}
        onBack={vi.fn()}
        onRetryCommit={vi.fn()}
        onImportAnother={vi.fn()}
      />,
      "vi",
    );

    expect(
      screen.queryByText(/Nhập & đối soát dữ liệu hoàn tất/i),
    ).not.toBeInTheDocument();
    expect(
      screen.getAllByText(/Đã lưu một phần|Cần kiểm tra lại|lệch đối soát/i).length,
    ).toBeGreaterThan(0);
  });

  it("renders English duplicate warning panel, reordered-options near-duplicate badge, and English 4-bucket Step 3 unimported list", async () => {
    const user = userEvent.setup();
    const reorderedPair: ParsedQuestion[] = [
      makeChoiceQuestion(37, "Which constant pressure chart is standard for FL 100?", [
        { label: "A", content: "850 hPa", isCorrect: false },
        { label: "B", content: "700 hPa", isCorrect: true },
        { label: "C", content: "300 hPa", isCorrect: false },
        { label: "D", content: "500 hPa", isCorrect: false },
      ]),
      makeChoiceQuestion(893, "Which constant pressure chart is standard for FL 100?", [
        { label: "A", content: "300 hPa", isCorrect: false },
        { label: "B", content: "700 hPa", isCorrect: true },
        { label: "C", content: "500 hPa", isCorrect: false },
        { label: "D", content: "850 hPa", isCorrect: false },
      ]),
    ];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/api/import/parse")) {
          return new Response(
            JSON.stringify({
              data: {
                format: "eduquiz_txt",
                questions: reorderedPair,
                issues: [],
                ruleUsed: { mode: "auto" },
                summary: {
                  totalDetected: 2,
                  validCount: 2,
                  warningCount: 1,
                  errorCount: 0,
                  duplicateCount: 1,
                  missingAnswerCount: 0,
                  conflictCount: 0,
                },
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.includes("/api/import/commit")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as ImportCommitRequestBody;
          const outcomes: OccurrenceCommitOutcome[] = body.questions.map((item, idx) =>
            item.userDecision?.action === "exclude"
              ? {
                  occurrenceId: item.occurrenceId,
                  occurrenceIndex: item.occurrenceIndex ?? idx,
                  sourceIndex: idx === 0 ? 37 : 893,
                  persistenceResult: "excluded",
                  reasonKind: "manual_excluded",
                }
              : {
                  occurrenceId: item.occurrenceId,
                  occurrenceIndex: item.occurrenceIndex ?? idx,
                  sourceIndex: idx === 0 ? 37 : 893,
                  persistenceResult: "persisted",
                  committedQuestionId: `en-saved-${idx}`,
                },
          );
          const persisted = outcomes.filter((o) => o.persistenceResult === "persisted").length;
          const excluded = outcomes.filter((o) => o.persistenceResult === "excluded").length;
          return new Response(
            JSON.stringify({
              data: {
                importSessionId: body.importSessionId ?? "sess-en",
                importJobId: "job-en",
                studySetId: body.studySetId,
                chunkIndex: 0,
                totalChunks: 1,
                importedCount: persisted,
                skippedCount: excluded,
                replacedCount: 0,
                failedCount: 0,
                replayedCount: 0,
                totalSetQuestions: persisted,
                idempotentReplay: false,
                outcomes,
                chunkAccounting: {
                  submitted: outcomes.length,
                  detected: outcomes.length,
                  persisted,
                  excluded,
                  consolidated: 0,
                  pendingCorrection: 0,
                  failed: 0,
                },
                sessionAccounting: {
                  detected: outcomes.length,
                  persisted,
                  excluded,
                  consolidated: 0,
                  pendingCorrection: 0,
                  failed: 0,
                },
                reconciliation: {
                  importSessionId: body.importSessionId ?? "sess-en",
                  initialStudySetCount: 0,
                  deletedExistingRecords: 0,
                  expectedNewRecords: persisted,
                  actualCommittedNewRecords: persisted,
                  updatedExistingRecords: 0,
                  finalVisibleStudySetCount: persisted,
                  dbQuestionCount: persisted,
                  countTriggerSynced: true,
                  isReconciled: true,
                  isBalanced: true,
                },
                diagnostics: [],
                retainedTempPaths: [],
                errors: [],
              } satisfies ImportCommitResponse,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ data: {} }), { status: 200 });
      }),
    );

    renderWithProviders(
      <ImportWizard
        studySetId="11111111-1111-4111-8111-111111111111"
        studySetTitle="Meteorology EN"
        existingQuestionCount={0}
      />,
      "en",
    );

    await user.click(screen.getByRole("tab", { name: /Paste Text/i }));
    fireEvent.change(screen.getByLabelText(/Paste questions/i), {
      target: { value: "raw" },
    });
    await user.click(screen.getByRole("button", { name: /Analyze & Continue/i }));

    const dupPanel = await screen.findByTestId("step2-duplicate-choice-panel");
    expect(within(dupPanel).getByText(/^Exact duplicates$/i)).toBeInTheDocument();
    expect(
      within(dupPanel).getByText(/^Similar content questions$/i),
    ).toBeInTheDocument();
    expect(
      within(dupPanel).getByRole("radio", { name: /Keep all questions — default/i }),
    ).toHaveAttribute("aria-checked", "true");

    // Reordered options classified as near_duplicate with subReason: "reordered_options" -> keeps both ("Import 2 Question(s)")!
    expect(
      screen.getAllByText(/Same question — Reordered options/i).length,
    ).toBeGreaterThan(0);
    expect(
      screen.getAllByRole("button", { name: /^Import 2 Question\(s\)$/i }).length,
    ).toBeGreaterThan(0);

    // Manually skip #893 -> "Import 1 Question(s)" -> Step 3 renders English 4-bucket & Unimported list!
    const skipBtns = screen.getAllByRole("button", { name: /^Skip$/i });
    await user.click(skipBtns[1]!);

    await waitFor(() => {
      expect(
        screen.getAllByRole("button", { name: /^Import 1 Question\(s\)$/i }).length,
      ).toBeGreaterThan(0);
    });
    await user.click(
      screen.getAllByRole("button", { name: /^Import 1 Question\(s\)$/i })[0]!,
    );

    const enGrid = await screen.findByLabelText(/Import lossless accounting summary/i);
    expect(within(enGrid).getByTestId("bucket-total-source")).toHaveTextContent("2");
    expect(within(enGrid).getByTestId("bucket-added-success")).toHaveTextContent("1");
    expect(within(enGrid).getByTestId("bucket-user-skipped")).toHaveTextContent("1");
    expect(within(enGrid).getByTestId("bucket-failed")).toHaveTextContent("0");

    const unimportedList = screen.getByTestId("unimported-questions-list");
    expect(within(unimportedList).getByText(/Question #893/i)).toBeInTheDocument();
    expect(within(unimportedList).getByText(/Manually excluded by user/i)).toBeInTheDocument();
    expect(within(unimportedList).getByRole("button", { name: /^Edit$/i })).toBeInTheDocument();
    expect(within(unimportedList).getByRole("button", { name: /Retry Import/i })).toBeInTheDocument();
  }, 25_000);
});
