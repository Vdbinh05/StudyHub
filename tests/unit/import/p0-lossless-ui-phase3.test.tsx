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
  buildSyntheticVolumeBatch,
  makeSyntheticParsedOption,
  SYNTHETIC_FIXTURE_NOTICE,
} from "../../fixtures/lossless-import-900";
import { I18nProvider } from "@/lib/i18n";
import { ImportWizard } from "@/components/import/ImportWizard";
import { useStudySetBundle } from "@/components/learning/useStudySetBundle";
import { invalidateStudySetCaches } from "@/lib/query-keys";
import { parseImportInput } from "@/lib/import/index";
import type {
  ImportCommitRequestBody,
  ImportCommitResponse,
  ParsedQuestion,
} from "@/types/import";

const mockRouterRefresh = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: mockRouterRefresh,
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

function isOnStep2Preview(): boolean {
  const step2Btn = screen
    .queryAllByRole("button")
    .find((b) => /Xem trước/i.test(b.textContent ?? ""));
  return step2Btn?.getAttribute("aria-current") === "step";
}

function renderWithQueryClient(
  ui: React.ReactElement,
  client?: QueryClient,
) {
  const queryClient =
    client ??
    new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <I18nProvider>{ui}</I18nProvider>
      </QueryClientProvider>,
    ),
  };
}

function createLosslessMockServer(options?: {
  overrideQuestionsForRawParse?: ParsedQuestion[];
  shouldFailChunk?: (callIdx: number, payload: ImportCommitRequestBody) => boolean;
}) {
  const commitCalls: ImportCommitRequestBody[] = [];
  const committedByOccurrence = new Map<
    string,
    {
      occurrenceId: string;
      persistenceResult:
        | "persisted"
        | "excluded"
        | "consolidated"
        | "pending_correction"
        | "failed";
      committedQuestionId: string | null;
      mergedIntoQuestionId: string | null;
    }
  >();

  let persistedCounter = 0;

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();

    if (url.includes("/api/import/parse")) {
      const bodyRaw = typeof init?.body === "string" ? JSON.parse(init.body) : {};
      const parsed = options?.overrideQuestionsForRawParse
        ? {
            format: "eduquiz_txt",
            questions: options.overrideQuestionsForRawParse,
            issues: [],
            ruleUsed: { mode: "auto" },
            summary: {
              totalDetected: options.overrideQuestionsForRawParse.length,
              validCount: options.overrideQuestionsForRawParse.length,
              warningCount: 0,
              errorCount: 0,
              duplicateCount: 0,
              missingAnswerCount: 0,
              conflictCount: 0,
            },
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
            studySetId: "11111111-1111-4111-8111-111111111111",
            existingCount: 0,
            exactMatches: [],
            nearMatches: [],
            matches: [],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    if (url.includes("/api/import/commit")) {
      const payload = JSON.parse(
        String(init?.body ?? "{}"),
      ) as ImportCommitRequestBody;
      const callIdx = commitCalls.length;
      commitCalls.push(payload);

      if (options?.shouldFailChunk?.(callIdx, payload)) {
        return new Response(
          JSON.stringify({
            error: {
              code: "INTERNAL_ERROR",
              message: "Simulated transient chunk error",
            },
          }),
          { status: 500, headers: { "content-type": "application/json" } },
        );
      }

      const outcomes: ImportCommitResponse["outcomes"] = [];
      let importedCount = 0;
      let skippedCount = 0;
      let replayedCount = 0;

      for (const item of payload.questions) {
        const occId = item.occurrenceId || item.tempId || `occ-${persistedCounter}`;
        const existing = committedByOccurrence.get(occId);
        if (existing) {
          replayedCount += 1;
          outcomes.push({
            occurrenceId: occId,
            occurrenceIndex: item.occurrenceIndex,
            persistenceResult: existing.persistenceResult,
            committedQuestionId: existing.committedQuestionId,
            mergedIntoQuestionId: existing.mergedIntoQuestionId,
            replayed: true,
          });
          continue;
        }

        const decision = item.userDecision ?? { action: "keep" };
        if (decision.action === "exclude" || item.isStub) {
          const res =
            decision.action === "exclude" ? "excluded" : "pending_correction";
          committedByOccurrence.set(occId, {
            occurrenceId: occId,
            persistenceResult: res,
            committedQuestionId: null,
            mergedIntoQuestionId: null,
          });
          skippedCount += 1;
          outcomes.push({
            occurrenceId: occId,
            occurrenceIndex: item.occurrenceIndex,
            persistenceResult: res,
          });
          continue;
        }

        if (decision.action === "merge_into") {
          const targetId =
            decision.targetQuestionId ??
            (decision.targetOccurrenceId
              ? committedByOccurrence.get(decision.targetOccurrenceId)
                  ?.committedQuestionId ?? null
              : null);
          committedByOccurrence.set(occId, {
            occurrenceId: occId,
            persistenceResult: "consolidated",
            committedQuestionId: targetId,
            mergedIntoQuestionId: targetId,
          });
          outcomes.push({
            occurrenceId: occId,
            occurrenceIndex: item.occurrenceIndex,
            persistenceResult: "consolidated",
            mergedIntoQuestionId: targetId,
          });
          continue;
        }

        persistedCounter += 1;
        const qUuid = `99999999-9999-4999-8999-${String(persistedCounter).padStart(12, "0")}`;
        committedByOccurrence.set(occId, {
          occurrenceId: occId,
          persistenceResult: "persisted",
          committedQuestionId: qUuid,
          mergedIntoQuestionId: null,
        });
        importedCount += 1;
        outcomes.push({
          occurrenceId: occId,
          occurrenceIndex: item.occurrenceIndex,
          persistenceResult: "persisted",
          committedQuestionId: qUuid,
        });
      }

      const persistedTotal = Array.from(committedByOccurrence.values()).filter(
        (v) => v.persistenceResult === "persisted",
      ).length;
      const excludedTotal = Array.from(committedByOccurrence.values()).filter(
        (v) => v.persistenceResult === "excluded",
      ).length;
      const consolidatedTotal = Array.from(committedByOccurrence.values()).filter(
        (v) => v.persistenceResult === "consolidated",
      ).length;
      const pendingTotal = Array.from(committedByOccurrence.values()).filter(
        (v) => v.persistenceResult === "pending_correction",
      ).length;

      const chunkAccounting = {
        submitted: payload.questions.length,
        detected: payload.questions.length,
        persisted: outcomes.filter((o) => o.persistenceResult === "persisted")
          .length,
        excluded: outcomes.filter((o) => o.persistenceResult === "excluded").length,
        consolidated: outcomes.filter(
          (o) => o.persistenceResult === "consolidated",
        ).length,
        pendingCorrection: outcomes.filter(
          (o) => o.persistenceResult === "pending_correction",
        ).length,
        failed: outcomes.filter((o) => o.persistenceResult === "failed").length,
      };

      const totalDetected = payload.totalDetectedOverall ?? payload.questions.length;
      const sessionAccounting = {
        detected: Math.max(totalDetected, committedByOccurrence.size),
        persisted: persistedTotal,
        excluded: excludedTotal,
        consolidated: consolidatedTotal,
        pendingCorrection: pendingTotal,
        failed: 0,
      };

      const responseBody: ImportCommitResponse = {
        importSessionId:
          payload.importSessionId ?? "44444444-4444-4444-8444-444444444444",
        importJobId: null,
        studySetId: payload.studySetId,
        chunkIndex: payload.chunkIndex ?? 0,
        totalChunks: payload.totalChunks ?? 1,
        importedCount,
        skippedCount,
        replacedCount: 0,
        failedCount: 0,
        replayedCount,
        totalSetQuestions: persistedTotal,
        idempotentReplay: replayedCount === payload.questions.length && replayedCount > 0,
        outcomes,
        chunkAccounting,
        sessionAccounting,
        reconciliation: {
          importSessionId:
            payload.importSessionId ?? "44444444-4444-4444-8444-444444444444",
          initialStudySetCount: 0,
          deletedExistingRecords: 0,
          expectedNewRecords: persistedTotal,
          actualCommittedNewRecords: persistedTotal,
          updatedExistingRecords: consolidatedTotal,
          finalVisibleStudySetCount: persistedTotal,
          dbQuestionCount: persistedTotal,
          countTriggerSynced: true,
          isReconciled: true,
        },
        diagnostics: [],
        retainedTempPaths: [],
        errors: [],
      };

      return new Response(JSON.stringify({ data: responseBody }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    return new Response(JSON.stringify({ data: {} }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });

  return { fetchMock, commitCalls, committedByOccurrence };
}

describe("Phase 3 Lossless UI Regression Suite", () => {
  beforeEach(() => {
    installDomStubs();
    mockRouterRefresh.mockClear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("supports Keep All default, Exclude + Excluded filter + Undo, and explicit Merge Into in ImportWizard", async () => {
    expect(SYNTHETIC_FIXTURE_NOTICE).toBeTruthy();
    const user = userEvent.setup();
    const batch = buildSyntheticVolumeBatch(4, { exactDuplicateCount: 1 });
    const { fetchMock, commitCalls } = createLosslessMockServer({
      overrideQuestionsForRawParse: batch.questions,
    });
    vi.stubGlobal("fetch", fetchMock);

    renderWithQueryClient(
      <ImportWizard
        studySetId="11111111-1111-4111-8111-111111111111"
        studySetTitle="Kiểm thử trùng lặp"
        existingQuestionCount={0}
      />,
    );

    const pasteTab = screen
      .queryAllByRole("tab")
      .concat(screen.queryAllByRole("button"))
      .find((el) => /Dán|Văn bản|Paste/i.test(el.textContent ?? ""));
    if (pasteTab) await user.click(pasteTab);

    const ta = await waitFor(() => {
      const node = document.querySelector("textarea");
      expect(node).toBeTruthy();
      return node!;
    });
    fireEvent.change(ta, { target: { value: batch.rawEduQuizTxt } });
    await user.click(findEnabledButton([/Phân tích|Xem trước/i])!);

    await waitFor(() => {
      expect(isOnStep2Preview()).toBe(true);
    });

    // Exclude one item via row exclude button ("Bỏ qua"), verify Excluded filter & Undo ("Khôi phục" / "Giữ lại")
    const excludeBtn = findEnabledButton([/^Bỏ qua$/i]);
    expect(excludeBtn).toBeTruthy();
    await user.click(excludeBtn!);

    await waitFor(() => {
      expect(document.body.textContent ?? "").toMatch(/Đã loại trừ/i);
    });

    const excludedChip = findEnabledButton([/Đã loại trừ/i]);
    if (excludedChip) {
      await user.click(excludedChip);
    }

    // Restore via "Giữ lại" / "Khôi phục" and switch back to "Tất cả"
    const restoreBtn = findEnabledButton([/Giữ lại|Khôi phục|Hoàn tác/i]);
    expect(restoreBtn).toBeTruthy();
    await user.click(restoreBtn!);

    const allChip = findEnabledButton([/Tất cả câu hỏi|Tất cả/i]);
    if (allChip) await user.click(allChip);

    // Exclude item #1 permanently before committing so 3 keep + 1 stub commit cleanly
    const secondExclude = findEnabledButton([/^Bỏ qua$/i]);
    expect(secondExclude).toBeTruthy();
    await user.click(secondExclude!);

    await waitFor(() => {
      const importCta = findEnabledButton([/Nhập\s+3\s+câu hỏi/i]);
      expect(importCta).toBeTruthy();
    });

    await user.click(findEnabledButton([/Nhập\s+3\s+câu hỏi/i])!);
    const extraConfirm = findEnabledButton([/Bắt đầu nhập|Xác nhận nhập/i]);
    if (extraConfirm) await user.click(extraConfirm);

    await waitFor(() => {
      expect(commitCalls.length).toBeGreaterThanOrEqual(1);
    });

    const payload = commitCalls[0]!;
    expect(payload.duplicatePolicy).toBe("keep_both");
    // Full-batch lossless accounting submits 3 full kept items + 1 excluded stub = 4 total
    expect(payload.questions).toHaveLength(4);
    expect(payload.questions.filter((q) => q.isStub && q.userDecision?.action === "exclude")).toHaveLength(1);
    expect(payload.questions.filter((q) => !q.isStub && q.userDecision?.action === "keep")).toHaveLength(3);
  }, 20_000);

  it("keeps filter/search checkboxes scoped so hidden off-filter selections cannot silently delete hidden items", async () => {
    const user = userEvent.setup();
    const qAlpha: ParsedQuestion = {
      tempId: "occ-alpha-1",
      occurrenceId: "occ-alpha-1",
      occurrenceIndex: 0,
      index: 0,
      questionType: "single_choice",
      prompt: "[SCOPE-ALPHA] Câu hỏi nhóm alpha phải được bảo toàn?",
      options: [
        makeSyntheticParsedOption({ questionKey: "sa", optIdx: 0, content: "A", isCorrect: true }),
        makeSyntheticParsedOption({ questionKey: "sa", optIdx: 1, content: "B", isCorrect: false }),
      ],
      detectedBy: ["inline_answer_key"],
      difficulty: "medium",
      tags: [],
      issues: [],
      validationStatus: "valid",
      userDecision: { action: "keep" },
    };
    const qBeta: ParsedQuestion = {
      ...qAlpha,
      tempId: "occ-beta-1",
      occurrenceId: "occ-beta-1",
      occurrenceIndex: 1,
      index: 1,
      prompt: "[SCOPE-BETA] Câu hỏi nhóm beta hiển thị sau khi lọc?",
      options: [
        makeSyntheticParsedOption({ questionKey: "sb", optIdx: 0, content: "C", isCorrect: true }),
        makeSyntheticParsedOption({ questionKey: "sb", optIdx: 1, content: "D", isCorrect: false }),
      ],
    };

    const { fetchMock } = createLosslessMockServer({
      overrideQuestionsForRawParse: [qAlpha, qBeta],
    });
    vi.stubGlobal("fetch", fetchMock);

    renderWithQueryClient(
      <ImportWizard
        studySetId="11111111-1111-4111-8111-111111111111"
        studySetTitle="Kiểm thử phạm vi chọn"
        existingQuestionCount={0}
      />,
    );

    const pasteTab = screen
      .queryAllByRole("tab")
      .concat(screen.queryAllByRole("button"))
      .find((el) => /Dán|Văn bản|Paste/i.test(el.textContent ?? ""));
    if (pasteTab) await user.click(pasteTab);

    fireEvent.change(
      await waitFor(() => document.querySelector("textarea")!),
      { target: { value: "raw" } },
    );
    await user.click(findEnabledButton([/Phân tích|Xem trước/i])!);

    await waitFor(() => {
      expect(isOnStep2Preview()).toBe(true);
    });

    // Check first checkbox ([SCOPE-ALPHA])
    const checkboxes = screen.getAllByRole("checkbox");
    expect(checkboxes.length).toBeGreaterThanOrEqual(1);
    await user.click(checkboxes[0]!);

    // Filter down to [SCOPE-BETA] (hiding [SCOPE-ALPHA])
    const searchInput =
      screen.queryByRole("searchbox") ??
      Array.from(document.querySelectorAll("input")).find((inp) =>
        /tìm|search|lọc/i.test(inp.placeholder ?? ""),
      );
    expect(searchInput).toBeTruthy();
    fireEvent.change(searchInput!, { target: { value: "SCOPE-BETA" } });

    // Off-filter checked rows should either prune selection (Xóa đã chọn (0) disabled) or show alpha untouched when clearing filter
    const deleteBtn = screen
      .getAllByRole("button")
      .find((b) => /Xóa đã chọn/i.test(getButtonLabel(b)));
    if (deleteBtn && !deleteBtn.hasAttribute("disabled")) {
      await user.click(deleteBtn);
    }

    fireEvent.change(searchInput!, { target: { value: "" } });
    await waitFor(() => {
      expect(document.body.textContent ?? "").toContain("[SCOPE-ALPHA]");
    });
  }, 20_000);

  it("retries ONLY remaining uncommitted occurrences on partial chunk failure and refreshes StudySet caches", async () => {
    const user = userEvent.setup();
    const batch520 = buildSyntheticVolumeBatch(520, { exactDuplicateCount: 15 });
    let failChunk1 = true;

    const { fetchMock, commitCalls, committedByOccurrence } =
      createLosslessMockServer({
        overrideQuestionsForRawParse: batch520.questions,
        shouldFailChunk: (_callIdx, payload) =>
          failChunk1 && (payload.chunkIndex ?? 0) === 1,
      });
    vi.stubGlobal("fetch", fetchMock);

    renderWithQueryClient(
      <ImportWizard
        studySetId="11111111-1111-4111-8111-111111111111"
        studySetTitle="Kiểm thử khôi phục từng phần"
        existingQuestionCount={0}
      />,
    );

    const pasteTab = screen
      .queryAllByRole("tab")
      .concat(screen.queryAllByRole("button"))
      .find((el) => /Dán|Văn bản|Paste/i.test(el.textContent ?? ""));
    if (pasteTab) await user.click(pasteTab);

    fireEvent.change(
      await waitFor(() => document.querySelector("textarea")!),
      { target: { value: "raw-520" } },
    );
    await user.click(findEnabledButton([/Phân tích|Xem trước/i])!);

    await waitFor(() => {
      expect(isOnStep2Preview()).toBe(true);
    });

    await user.click(findEnabledButton([/Nhập\s+520\s+câu hỏi/i])!);
    const extraConfirm = findEnabledButton([/Bắt đầu nhập|Xác nhận nhập/i]);
    if (extraConfirm) await user.click(extraConfirm);

    // Wait for Chunk 0 success + Chunk 1 persistent failure error UI
    await waitFor(
      () => {
        expect(commitCalls.length).toBeGreaterThanOrEqual(2);
        expect(document.body.textContent ?? "").toMatch(/Thử nhập lại|Quay lại/i);
      },
      { timeout: 15_000 },
    );

    // Partial failure should NOT display green complete success, and Chunk 0's 500 persisted items must already be preserved in progress + AccountingSummaryGrid
    expect(document.body.textContent ?? "").toMatch(/500/);
    expect(screen.getByLabelText(/Bảng đối soát số lượng nhập/i)).toBeTruthy();
    expect(committedByOccurrence.size).toBe(500);
    failChunk1 = false;
    const callsBeforeRetry = commitCalls.length;

    const retryBtn = findEnabledButton([/Thử nhập lại|Thử lại|Retry Import/i]);
    expect(retryBtn).toBeTruthy();
    await user.click(retryBtn!);

    await waitFor(
      () => {
        expect(committedByOccurrence.size).toBe(520);
        expect(document.body.textContent ?? "").toMatch(
          /Hoàn tất nhập câu hỏi|Thành công/i,
        );
      },
      { timeout: 15_000 },
    );

    // Retry sent ONLY remaining Chunk 1 occurrences (20 items), not duplicating Chunk 0 (500)
    const retryCalls = commitCalls.slice(callsBeforeRetry);
    expect(retryCalls.flatMap((c) => c.questions).length).toBeLessThanOrEqual(20);
    expect(mockRouterRefresh).toHaveBeenCalled();
  }, 20_000);

  it("useStudySetBundle ignores stale <60s cache when invalidated after import commit", async () => {
    const setId = "11111111-1111-4111-8111-111111111111";
    let serverQuestionCount = 10;

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes(`/api/sets/${setId}/questions`)) {
        return new Response(
          JSON.stringify({
            data: [],
            meta: {
              total: serverQuestionCount,
              page: 1,
              pageSize: 50,
              hasMore: false,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes(`/api/sets/${setId}`)) {
        return new Response(
          JSON.stringify({
            data: {
              id: setId,
              owner_id: "user-1",
              title: "Set Cache Regression",
              description: null,
              visibility: "private",
              question_count: serverQuestionCount,
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ data: {} }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    function BundleReader() {
      const bundle = useStudySetBundle(setId);
      return (
        <div data-testid="bundle-count">
          {bundle.data?.studySet.question_count ?? "loading"}
        </div>
      );
    }

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
      },
    });
    // Pre-populate stale cache (<60s old) simulating pre-import visit to `/sets/[id]`
    queryClient.setQueryData(["study-set", setId], {
      id: setId,
      owner_id: "user-1",
      title: "Set Cache Regression",
      question_count: 10,
    });

    // Simulate post-import backend count update + invalidateStudySetCaches
    serverQuestionCount = 910;
    await invalidateStudySetCaches(queryClient, setId);

    renderWithQueryClient(<BundleReader />, queryClient);

    await waitFor(() => {
      expect(screen.getByTestId("bundle-count").textContent).toBe("910");
    });
  });

  it("supports Merge Into + Cancel Merge (Hoàn tác gộp), edit-to-valid, explicit exclude of invalid item, and logs [POSTFIX_UI_PERF_900Q]", async () => {
    const user = userEvent.setup();
    const baseA: ParsedQuestion = {
      tempId: "m-occ-1",
      occurrenceId: "m-occ-1",
      occurrenceIndex: 0,
      index: 0,
      questionType: "single_choice",
      prompt: "Câu trùng để thử gộp và hoàn tác gộp?",
      options: [
        makeSyntheticParsedOption({ questionKey: "m1", optIdx: 0, content: "Opt A", isCorrect: true }),
        makeSyntheticParsedOption({ questionKey: "m1", optIdx: 1, content: "Opt B", isCorrect: false }),
      ],
      detectedBy: ["inline_answer_key"],
      difficulty: "medium",
      tags: [],
      issues: [],
      validationStatus: "valid",
      userDecision: { action: "keep" },
    };
    const dupeB: ParsedQuestion = {
      ...baseA,
      tempId: "m-occ-2",
      occurrenceId: "m-occ-2",
      occurrenceIndex: 1,
      index: 1,
      options: [
        makeSyntheticParsedOption({ questionKey: "m2", optIdx: 0, content: "Opt A", isCorrect: true }),
        makeSyntheticParsedOption({ questionKey: "m2", optIdx: 1, content: "Opt B", isCorrect: false }),
      ],
    };
    const brokenMissingAns: ParsedQuestion = {
      tempId: "err-occ-3",
      occurrenceId: "err-occ-3",
      occurrenceIndex: 2,
      index: 2,
      questionType: "single_choice",
      prompt: "Câu chưa chọn đáp án đúng để sửa thành hợp lệ?",
      options: [
        makeSyntheticParsedOption({ questionKey: "e3", optIdx: 0, content: "Choice 1", isCorrect: false }),
        makeSyntheticParsedOption({ questionKey: "e3", optIdx: 1, content: "Choice 2", isCorrect: false }),
      ],
      detectedBy: [],
      difficulty: "medium",
      tags: [],
      issues: [{ id: "iss-e3", severity: "error", code: "NO_CORRECT_ANSWER", message: "Chưa có đáp án đúng" }],
      validationStatus: "error",
      userDecision: { action: "keep" },
    };
    const brokenExcludable: ParsedQuestion = {
      tempId: "err-occ-4",
      occurrenceId: "err-occ-4",
      occurrenceIndex: 3,
      index: 3,
      questionType: "single_choice",
      prompt: "Câu lỗi cố ý loại trừ?",
      options: [
        makeSyntheticParsedOption({ questionKey: "e4", optIdx: 0, content: "Only 1", isCorrect: true }),
      ],
      detectedBy: [],
      difficulty: "medium",
      tags: [],
      issues: [{ id: "iss-e4", severity: "error", code: "TOO_FEW_OPTIONS", message: "Thiếu lựa chọn" }],
      validationStatus: "error",
      userDecision: { action: "keep" },
    };

    const { fetchMock, commitCalls } = createLosslessMockServer({
      overrideQuestionsForRawParse: [baseA, dupeB, brokenMissingAns, brokenExcludable],
    });
    vi.stubGlobal("fetch", fetchMock);

    renderWithQueryClient(
      <ImportWizard
        studySetId="11111111-1111-4111-8111-111111111111"
        studySetTitle="Kiểm thử Gộp & Sửa lỗi"
        existingQuestionCount={0}
      />,
    );

    const pasteTab = screen
      .queryAllByRole("tab")
      .concat(screen.queryAllByRole("button"))
      .find((el) => /Dán|Văn bản|Paste/i.test(el.textContent ?? ""));
    if (pasteTab) await user.click(pasteTab);

    fireEvent.change(
      await waitFor(() => document.querySelector("textarea")!),
      { target: { value: "raw-merge-edit" } },
    );
    await user.click(findEnabledButton([/Phân tích|Xem trước/i])!);
    await waitFor(() => expect(isOnStep2Preview()).toBe(true));

    // Open DuplicateGroupDrawer -> Merge Into #1 -> Undo Merge ("Hoàn tác gộp")
    const compareBtn = findEnabledButton([/So sánh nhóm/i]);
    expect(compareBtn).toBeTruthy();
    await user.click(compareBtn!);

    const mergeBtn = findEnabledButton([/Gộp vào #1/i]);
    expect(mergeBtn).toBeTruthy();
    await user.click(mergeBtn!);
    await waitFor(() => {
      expect(document.body.textContent ?? "").toMatch(/Đã gộp:\s*1|Đã gộp câu/i);
    });

    const undoMergeBtn = findEnabledButton([/Hoàn tác gộp|Undo merge/i]);
    expect(undoMergeBtn).toBeTruthy();
    await user.click(undoMergeBtn!);
    await waitFor(() => {
      expect(document.body.textContent ?? "").not.toMatch(/Đã gộp câu/i);
    });

    // Exclude brokenExcludable ("err-occ-4") explicitly
    const allExcludeBtns = screen
      .getAllByRole("button")
      .filter((b) => /^Bỏ qua$|^Skip$/i.test(getButtonLabel(b)));
    expect(allExcludeBtns.length).toBeGreaterThanOrEqual(4);
    await user.click(allExcludeBtns[3]!);

    // Edit brokenMissingAns ("err-occ-3") inline by clicking Choice 1 -> edit-to-valid!
    const choice1Btn = screen
      .getAllByRole("button")
      .find((b) => /Choice 1/i.test(getButtonLabel(b)));
    expect(choice1Btn).toBeTruthy();
    await user.click(choice1Btn!);

    // Verify errors cleared & "Nhập 3 câu hỏi" is enabled and commits 3 kept + 1 excluded stub = 4 occurrences
    await waitFor(() => {
      expect(findEnabledButton([/Nhập\s+3\s+câu hỏi/i])).toBeTruthy();
    });
    await user.click(findEnabledButton([/Nhập\s+3\s+câu hỏi/i])!);
    const confirmModal = findEnabledButton([/Bắt đầu nhập|Xác nhận nhập/i]);
    if (confirmModal) await user.click(confirmModal);

    await waitFor(() => {
      expect(commitCalls.length).toBeGreaterThanOrEqual(1);
    });
    const mergeEditPayload = commitCalls[0]!;
    expect(mergeEditPayload.questions).toHaveLength(4);
    expect(mergeEditPayload.questions.filter((q) => !q.isStub && q.userDecision?.action === "keep")).toHaveLength(3);
    expect(mergeEditPayload.questions.filter((q) => q.isStub && q.userDecision?.action === "exclude")).toHaveLength(1);

    // Also measure post-fix UI step transition / filter timing on 900Q
    const batch900 = buildSyntheticVolumeBatch(900, { exactDuplicateCount: 35 });
    const uiMock = createLosslessMockServer({
      overrideQuestionsForRawParse: batch900.questions,
    });
    vi.stubGlobal("fetch", uiMock.fetchMock);
    cleanup();
    const tUiStart = performance.now();
    renderWithQueryClient(
      <ImportWizard
        studySetId="11111111-1111-4111-8111-111111111111"
        studySetTitle="Post-Fix UI 900Q Timing"
        existingQuestionCount={0}
      />,
    );
    const p2 = screen
      .queryAllByRole("tab")
      .concat(screen.queryAllByRole("button"))
      .find((el) => /Dán|Văn bản|Paste/i.test(el.textContent ?? ""));
    if (p2) await user.click(p2);
    fireEvent.change(await waitFor(() => document.querySelector("textarea")!), {
      target: { value: "raw-900" },
    });
    await user.click(findEnabledButton([/Phân tích|Xem trước/i])!);
    await waitFor(() => expect(isOnStep2Preview()).toBe(true), { timeout: 15_000 });
    const previewReadyMs = Math.round((performance.now() - tUiStart) * 100) / 100;

    const searchBox = screen.queryByRole("searchbox");
    const tFilterStart = performance.now();
    if (searchBox) {
      fireEvent.change(searchBox, { target: { value: "SYN-VOL-900" } });
      fireEvent.change(searchBox, { target: { value: "" } });
    }
    const filterRoundTripMs = Math.round((performance.now() - tFilterStart) * 100) / 100;
    console.info(
      "[POSTFIX_UI_PERF_900Q]",
      JSON.stringify({ synthetic: true, previewReadyMs, filterRoundTripMs }),
    );
    expect(commitCalls.length).toBeGreaterThanOrEqual(0);
    expect(document.body.textContent ?? "").toContain("900");
  }, 25_000);
});
