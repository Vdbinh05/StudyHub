import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  buildSynthetic900LosslessValidBatch,
  buildSynthetic900SameGroupTxtBatch,
  SYNTHETIC_FIXTURE_NOTICE,
} from "../../fixtures/lossless-import-900";
import { I18nProvider } from "@/lib/i18n";
import { ImportWizard } from "@/components/import/ImportWizard";
import { parseImportInput } from "@/lib/import/index";
import { computeQuestionDuplicateFingerprint } from "@/lib/import/validator";
import type { ParsedQuestion } from "@/types/import";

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
  if (!URL.createObjectURL) {
    URL.createObjectURL = vi.fn(() => "blob:mock-url");
  }
  if (!URL.revokeObjectURL) {
    URL.revokeObjectURL = vi.fn();
  }
}

interface CapturedCommitCall {
  chunkIndex: number;
  totalChunks: number;
  idempotencyKey: string;
  importBatchId?: string;
  duplicatePolicy: string;
  mode: string;
  prompts: string[];
  questionCount: number;
}

/**
 * Simulates `/api/import/parse`, `/api/import/check-duplicates`, and stateful `/api/import/commit`
 * reproducing current backend skip-filtering across chunks so UI assertions prove actual stored items.
 */
function createMockFetchPipeline(options: {
  overrideQuestionsForRawParse?: ParsedQuestion[];
  shouldFailCommitCall?: (
    callIndex: number,
    payload: { chunkIndex?: number; idempotencyKey?: string },
  ) => boolean;
}) {
  const persistedFingerprints = new Set<string>();
  const storedQuestions: Array<{ prompt: string; chunkIndex: number }> = [];
  const commitCalls: CapturedCommitCall[] = [];

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();

    if (url.includes("/api/import/parse")) {
      if (init?.body instanceof FormData) {
        const fileEntry = init.body.get("file");
        if (fileEntry instanceof File) {
          const text = await fileEntry.text();
          const parsed = await parseImportInput({
            rawText: text,
            fileName: fileEntry.name,
          });
          return new Response(JSON.stringify({ data: parsed }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
      }

      const bodyRaw = typeof init?.body === "string" ? JSON.parse(init.body) : {};
      const parsed = options.overrideQuestionsForRawParse
        ? {
            format: "eduquiz",
            detectedEncoding: "utf-8",
            questions: options.overrideQuestionsForRawParse,
            summary: {
              totalCount: options.overrideQuestionsForRawParse.length,
              validCount: options.overrideQuestionsForRawParse.length,
              warningCount: 0,
              errorCount: 0,
              duplicateCount: 0,
              existingBankDuplicateCount: 0,
              mediaIssueCount: 0,
              conflictCount: 0,
            },
            warnings: [],
          }
        : await parseImportInput({
            rawText: String(bodyRaw?.rawText ?? ""),
            fileName: bodyRaw?.fileName,
          });

      return new Response(JSON.stringify({ data: parsed }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (url.includes("/api/import/check-duplicates")) {
      return new Response(
        JSON.stringify({
          data: {
            matches: [],
            existingCount: 0,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    if (url.includes("/api/import/commit")) {
      const payload = JSON.parse(String(init?.body ?? "{}")) as {
        chunkIndex: number;
        totalChunks: number;
        idempotencyKey: string;
        importBatchId?: string;
        duplicatePolicy: string;
        mode: string;
        questions: Array<{
          prompt: string;
          promptImageUrl?: string | null;
          promptMedia?: ParsedQuestion["promptMedia"];
          options?: Array<{ content?: string; text?: string; isCorrect?: boolean }>;
          acceptedAnswers?: ParsedQuestion["acceptedAnswers"];
        }>;
      };

      const callRecord: CapturedCommitCall = {
        chunkIndex: payload.chunkIndex,
        totalChunks: payload.totalChunks,
        idempotencyKey: payload.idempotencyKey,
        importBatchId: payload.importBatchId,
        duplicatePolicy: payload.duplicatePolicy,
        mode: payload.mode,
        prompts: payload.questions.map((q) => q.prompt),
        questionCount: payload.questions.length,
      };
      const callIdx = commitCalls.length;
      commitCalls.push(callRecord);

      if (options.shouldFailCommitCall?.(callIdx, payload)) {
        return new Response(
          JSON.stringify({
            error: {
              code: "INTERNAL_ERROR",
              message: "Simulated Chunk 1 failure",
            },
          }),
          { status: 500, headers: { "content-type": "application/json" } },
        );
      }

      let importedCount = 0;
      let skippedCount = 0;
      const seenInChunk = new Set<string>();
      for (const q of payload.questions) {
        if (payload.duplicatePolicy === "skip") {
          const fp =
            computeQuestionDuplicateFingerprint({
              prompt: q.prompt,
              promptImageUrl: q.promptImageUrl ?? undefined,
              promptMedia: q.promptMedia,
              options: (q.options ?? []).map((o) => ({
                content: o.content ?? o.text ?? "",
                isCorrect: Boolean(o.isCorrect),
              })),
            }) ?? q.prompt;
          if (persistedFingerprints.has(fp) || seenInChunk.has(fp)) {
            skippedCount += 1;
            continue;
          }
          persistedFingerprints.add(fp);
          seenInChunk.add(fp);
        }
        storedQuestions.push({ prompt: q.prompt, chunkIndex: payload.chunkIndex });
        importedCount += 1;
      }

      return new Response(
        JSON.stringify({
          data: {
            importedCount,
            skippedCount,
            replacedCount: 0,
            idempotentReplay: false,
            questionCount: storedQuestions.length,
            totalSetQuestions: storedQuestions.length,
            totalQuestionsInSet: storedQuestions.length,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    return new Response(JSON.stringify({ data: {} }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });

  return { fetchMock, commitCalls, storedQuestions };
}

function renderWithProviders(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <I18nProvider>{ui}</I18nProvider>
    </QueryClientProvider>,
  );
}

function isOnStep2Preview(): boolean {
  const step2Btn = screen
    .queryAllByRole("button")
    .find((b) => /Xem trước/i.test(b.textContent ?? ""));
  return step2Btn?.getAttribute("aria-current") === "step";
}

function getButtonLabel(b: Element): string {
  return [
    b.textContent ?? "",
    b.getAttribute("aria-label") ?? "",
    b.getAttribute("title") ?? "",
  ]
    .join(" ")
    .trim();
}

function findEnabledButton(patterns: RegExp[]): HTMLElement | null {
  const buttons = screen.getAllByRole("button");
  for (const pat of patterns) {
    const match = buttons.find(
      (b) => pat.test(getButtonLabel(b)) && !b.hasAttribute("disabled"),
    );
    if (match) return match;
  }
  return null;
}

async function clickNextOrSubmitByText(
  user: ReturnType<typeof userEvent.setup>,
  patterns: RegExp[],
) {
  const match = findEnabledButton(patterns);
  if (match) {
    await user.click(match);
    return match;
  }
  const available = screen
    .getAllByRole("button")
    .map((b) => `${getButtonLabel(b)}[disabled=${b.hasAttribute("disabled")}]`)
    .filter(Boolean);
  throw new Error(
    `Could not find enabled button matching ${patterns.map(String).join(" | ")}. Available buttons: ${JSON.stringify(available)}`,
  );
}

describe("P0 Lossless UI Reproduction (ImportWizard & Virtualized Preview)", () => {
  beforeEach(() => {
    installDomStubs();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("UI-BUG-1 [Wizard hidden default skip contradiction on 900Q + UI perf baseline]: wizard displays 900 ready questions while silently sending duplicatePolicy='skip', losing 35+ stored items", async () => {
    const user = userEvent.setup();
    const dataset = buildSynthetic900SameGroupTxtBatch();
    expect(SYNTHETIC_FIXTURE_NOTICE).toBeTruthy();
    const combined900RawText = dataset.files.map((f) => f.content).join("\n\n");

    const { fetchMock, commitCalls, storedQuestions } = createMockFetchPipeline(
      {},
    );
    vi.stubGlobal("fetch", fetchMock);

    const renderStart = performance.now();
    renderWithProviders(
      <ImportWizard
        studySetId="11111111-1111-4111-8111-111111111111"
        studySetTitle="Học phần kiểm thử lô lớn"
        existingQuestionCount={0}
      />,
    );

    const pasteControl = screen
      .queryAllByRole("tab")
      .concat(screen.queryAllByRole("button"))
      .find((el) => /Dán|Văn bản|Paste/i.test(el.textContent ?? ""));
    if (pasteControl) {
      await user.click(pasteControl);
    }

    const ta = await waitFor(() => {
      const node = document.querySelector("textarea");
      expect(node).toBeTruthy();
      return node!;
    });
    fireEvent.change(ta, { target: { value: combined900RawText } });

    await clickNextOrSubmitByText(user, [/Phân tích|Xem trước|Tiếp tục/i]);

    await waitFor(
      () => {
        expect(isOnStep2Preview()).toBe(true);
        expect(document.body.textContent ?? "").toMatch(/900/);
      },
      { timeout: 15_000 },
    );

    const previewReadyMs = performance.now() - renderStart;

    const filterStart = performance.now();
    const dupCard = findEnabledButton([/^Trùng lặp/i]);
    if (dupCard) {
      await user.click(dupCard);
    }
    const allCard = findEnabledButton([/^Tất cả câu hỏi/i]);
    if (allCard) {
      await user.click(allCard);
    }
    const searchInput =
      screen.queryByRole("searchbox") ??
      Array.from(document.querySelectorAll("input")).find((inp) =>
        /tìm|search|lọc/i.test(inp.placeholder ?? ""),
      );
    if (searchInput) {
      fireEvent.change(searchInput, { target: { value: "SYN-VALID-MULTIIMG" } });
      fireEvent.change(searchInput, { target: { value: "" } });
    }
    const uiFilterSwitchMs = performance.now() - filterStart;

    console.info(
      "[BASELINE_UI_PERF_900Q]",
      JSON.stringify(
        {
          synthetic: true,
          step1PasteParseAndPreview900Ms: Number(previewReadyMs.toFixed(2)),
          uiFilterAndSearchToggleMs: Number(uiFilterSwitchMs.toFixed(2)),
        },
        null,
        2,
      ),
    );

    // Step 2 -> click "Nhập 900 câu hỏi" (without expanding collapsed duplicate options)
    await clickNextOrSubmitByText(user, [/Nhập\s+900\s+câu hỏi/i]);

    const extraConfirm = findEnabledButton([/Bắt đầu nhập|Xác nhận nhập/i]);
    if (extraConfirm) {
      await user.click(extraConfirm);
    }

    await waitFor(
      () => {
        expect(commitCalls.length).toBeGreaterThanOrEqual(2);
        expect(document.body.textContent ?? "").toMatch(
          /Hoàn tất nhập câu hỏi|thành công/i,
        );
      },
      { timeout: 15_000 },
    );

    // LOSSLESS EXPECTATION: Wizard promised 900 items and user never opted into skipping;
    // all 900 items must actually be stored in the backend (proving silent 35-item loss).
    expect(storedQuestions).toHaveLength(900);
    expect(commitCalls[0]?.duplicatePolicy).not.toBe("skip");
  }, 30_000);

  it("UI-BUG-2 [Stale commitSessionRef after Back to Preview + Chunk 0 edit]: editing a Chunk 0 question after Chunk 1 fails skips Chunk 0 on retry and drops the edit", async () => {
    const user = userEvent.setup();
    const full = buildSynthetic900LosslessValidBatch();
    const subset520 = full.questions.slice(0, 520);
    let failSecondChunk = true;
    const { fetchMock, commitCalls } = createMockFetchPipeline({
      overrideQuestionsForRawParse: subset520,
      shouldFailCommitCall: (callIdx, payload) =>
        failSecondChunk &&
        (callIdx >= 1 || payload.chunkIndex === 1 || /-chunk-1$/i.test(payload.idempotencyKey ?? "")),
    });
    vi.stubGlobal("fetch", fetchMock);

    renderWithProviders(
      <ImportWizard
        studySetId="11111111-1111-4111-8111-111111111111"
        studySetTitle="Học phần kiểm thử retry"
        existingQuestionCount={0}
      />,
    );

    const pasteControl = screen
      .queryAllByRole("tab")
      .concat(screen.queryAllByRole("button"))
      .find((el) => /Dán|Văn bản|Paste/i.test(el.textContent ?? ""));
    if (pasteControl) {
      await user.click(pasteControl);
    }

    const ta = await waitFor(() => {
      const node = document.querySelector("textarea");
      expect(node).toBeTruthy();
      return node!;
    });
    fireEvent.change(ta, { target: { value: full.files[0]!.content } });

    await clickNextOrSubmitByText(user, [/Phân tích|Xem trước|Tiếp tục/i]);

    await waitFor(
      () => {
        expect(isOnStep2Preview()).toBe(true);
        expect(document.body.textContent ?? "").toMatch(/520/);
      },
      { timeout: 15_000 },
    );

    // Step 2 "Nhập 520 câu hỏi" immediately launches commit
    await clickNextOrSubmitByText(user, [/Nhập\s+520\s+câu hỏi/i]);
    const maybeStep3Btn = findEnabledButton([/Bắt đầu nhập|Xác nhận nhập/i]);
    if (maybeStep3Btn) {
      await user.click(maybeStep3Btn);
    }

    await waitFor(
      () => {
        expect(commitCalls.length).toBeGreaterThanOrEqual(2);
        expect(document.body.textContent ?? "").toMatch(/Quay lại/i);
      },
      { timeout: 15_000 },
    );

    failSecondChunk = false;
    await clickNextOrSubmitByText(user, [/Quay lại xem trước|Quay lại/i]);

    const editBtn = await waitFor(() => {
      const btn = screen
        .getAllByRole("button")
        .find((b) => /Chỉnh sửa|Sửa|Edit/i.test(getButtonLabel(b)) && !b.hasAttribute("disabled"));
      expect(btn).toBeTruthy();
      return btn!;
    });
    await user.click(editBtn);

    const promptInput = await waitFor(() => {
      const fields = Array.from(
        document.querySelectorAll("textarea, input[type='text']"),
      ) as Array<HTMLInputElement | HTMLTextAreaElement>;
      const target = fields.find((el) => el.value.includes("SYN-VALID-F1-"));
      expect(target).toBeTruthy();
      return target!;
    });

    fireEvent.change(promptInput, {
      target: { value: "[EDITED-IN-CHUNK-0] Đã chỉnh sửa sau khi chunk 1 lỗi" },
    });

    await clickNextOrSubmitByText(user, [/Xong|Lưu thay đổi|Lưu/i]);

    const callsBeforeRetry = commitCalls.length;
    await clickNextOrSubmitByText(user, [/Nhập\s+520\s+câu hỏi/i]);
    const retryConfirm = findEnabledButton([
      /Thử lại|Bắt đầu nhập|Xác nhận nhập|Tiếp tục nhập/i,
    ]);
    if (retryConfirm) {
      await user.click(retryConfirm);
    }

    await waitFor(
      () => {
        expect(commitCalls.length).toBeGreaterThan(callsBeforeRetry);
      },
      { timeout: 15_000 },
    );

    const callsAfterEdit = commitCalls.slice(callsBeforeRetry);
    const sentPromptsAfterEdit = callsAfterEdit.flatMap((c) => c.prompts);

    // LOSSLESS EXPECTATION: Chunk 0 edit MUST be re-committed rather than skipped
    expect(
      sentPromptsAfterEdit.some((p) => p.includes("[EDITED-IN-CHUNK-0]")),
    ).toBe(true);
  }, 30_000);
});
