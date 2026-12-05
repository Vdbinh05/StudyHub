import fs from "node:fs";
import path from "node:path";
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/lib/i18n";
import {
  clearPendingImportFile,
  consumePendingImportFiles,
} from "@/lib/import/pending-file-handoff";
import type {
  DuplicateGroup,
} from "@/lib/import/duplicate-detector";
import type {
  ImportPreviewResult,
  ParsedMediaAttachment,
  ParsedQuestion,
} from "@/types/import";

const mockRouterPush = vi.fn();
const mockToastError = vi.fn();
const mockToastSuccess = vi.fn();
const mockToastWarning = vi.fn();

vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 200,
    getVirtualItems: () =>
      Array.from({ length: Math.min(count, 20) }, (_, index) => ({
        index,
        key: index,
        start: index * 200,
        size: 200,
      })),
    measureElement: () => {},
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: mockRouterPush,
    replace: vi.fn(),
    refresh: vi.fn(),
  }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("sonner", () => ({
  toast: {
    error: (...args: unknown[]) => mockToastError(...args),
    success: (...args: unknown[]) => mockToastSuccess(...args),
    warning: (...args: unknown[]) => mockToastWarning(...args),
    info: vi.fn(),
  },
}));

vi.mock("next/dynamic", () => ({
  default: () => {
    const MockDynamic = () => null;
    return MockDynamic;
  },
}));

import { DuplicateGroupDrawer } from "@/components/import/DuplicateGroupDrawer";
import { ImportImageEditor } from "@/components/import/ImportImageEditor";
import { ImportWizard } from "@/components/import/ImportWizard";
import { VirtualizedPreviewList } from "@/components/import/VirtualizedPreviewList";
import { formatSourceMetadataBadge } from "@/components/import/import-copy";
import { QuestionEditorView } from "@/components/editor/question-editor-view";
import { ImportHubView } from "@/components/library/import-hub-view";

const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

const TINY_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

function makeTestFile(
  bytes: Uint8Array | string,
  name: string,
  type = "application/octet-stream",
): File {
  const arr =
    typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  const f = new File([arr as BlobPart], name, { type });
  Object.defineProperty(f, "arrayBuffer", {
    value: async () =>
      arr.buffer.slice(arr.byteOffset, arr.byteOffset + arr.byteLength),
  });
  return f;
}

const SET_ID = "22222222-2222-4222-8222-222222222222";

function renderWithProviders(ui: React.ReactElement, queryClient?: QueryClient) {
  const qc =
    queryClient ??
    new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
  return {
    queryClient: qc,
    ...render(
      <QueryClientProvider client={qc}>
        <I18nProvider defaultLocale="vi">{ui}</I18nProvider>
      </QueryClientProvider>,
    ),
  };
}

function makeMedia(id: string, fileName: string, overrides: Partial<ParsedMediaAttachment> = {}): ParsedMediaAttachment {
  return {
    id,
    rId: id,
    fileName,
    mimeType: "image/png",
    ext: "png",
    byteLength: 128,
    previewPath: `/docx-media/${fileName}`,
    dataUrl: TINY_PNG_DATA_URL,
    anchorType: "inline",
    status: "valid",
    contentHash: id.padEnd(64, "a").slice(0, 64),
    width: 100,
    height: 80,
    ...overrides,
  };
}

function makeQ(
  idx: number,
  fileName: string,
  overrides: Partial<ParsedQuestion> = {},
): ParsedQuestion {
  return {
    tempId: `q-${idx}`,
    index: idx - 1,
    questionType: "single_choice",
    prompt: `Câu hỏi kiểm thử số ${idx} (${fileName})`,
    options: [
      {
        id: `opt-${idx}-a`,
        label: "A",
        content: "Đáp án A",
        isCorrect: true,
        detectedBy: ["asterisk_prefix"],
      },
      {
        id: `opt-${idx}-b`,
        label: "B",
        content: "Đáp án B",
        isCorrect: false,
        detectedBy: [],
      },
    ],
    acceptedAnswers: [],
    tags: [],
    difficulty: "medium",
    detectedBy: ["asterisk_prefix"],
    issues: [],
    source: {
      fileName,
      questionIndexInFile: idx,
    },
    ...overrides,
  };
}

function makePreviewPayload(
  fileName: string,
  questions: ParsedQuestion[],
  overrides: Partial<ImportPreviewResult> = {},
): { data: ImportPreviewResult } {
  const errCount = questions.filter((q) =>
    q.issues.some((i) => i.severity === "error"),
  ).length;
  return {
    data: {
      format: fileName.endsWith(".xlsx") ? "xlsx_wayground" : "docx_ooxml",
      fileName,
      fileSizeBytes: 1024,
      questions,
      issues: questions.flatMap((q) => q.issues),
      summary: {
        totalDetected: questions.length,
        validCount: questions.length - errCount,
        warningCount: 0,
        errorCount: errCount,
        duplicateCount: 0,
        missingAnswerCount: 0,
        conflictCount: 0,
      },
      ruleUsed: { mode: "auto" },
      ...overrides,
    },
  };
}

describe("V3.3 Smart Review UI, Duplicate Drawer, Image Editor & Batch Wizard", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    clearPendingImportFile();
    vi.stubGlobal(
      "ResizeObserver",
      class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    clearPendingImportFile();
    vi.unstubAllEnvs();
  });

  it("renders all 9 Smart Review stat/filter cards without double-counting, combines AND filters, supports bulk delete & 1-click dismissal, and flushes inline edits across filter switches", async () => {
    const initialQuestions: ParsedQuestion[] = [
      // Q1: ready + prompt image + option image
      makeQ(1, "De1.docx", {
        promptMedia: [makeMedia("m-p1", "prompt-1.png")],
        options: [
          {
            id: "o1-a",
            label: "A",
            content: "Ảnh A",
            isCorrect: true,
            media: [makeMedia("m-o1", "opt-a.png")],
            detectedBy: ["asterisk_prefix"],
          },
          {
            id: "o1-b",
            label: "B",
            content: "Đáp án B",
            isCorrect: false,
            detectedBy: [],
          },
        ],
      }),
      // Q2: explanation image + duplicate + prompt image
      makeQ(2, "De2.xlsx", {
        promptMedia: [makeMedia("m-p2", "prompt-2.png")],
        explanation: "Giải thích có hình",
        explanationMedia: [makeMedia("m-e2", "exp-2.png")],
        isDuplicate: true,
        duplicateMeta: {
          kind: "exact_duplicate",
          scope: "cross_file",
          groupId: "dup-g-1",
          matchedTempId: "q-1",
          matchedFileName: "De1.docx",
          matchedQuestionNumber: 1,
          reason: "Trùng với De1.docx #1",
        },
        issues: [
          {
            id: "iss-dup",
            code: "DUPLICATE_QUESTION_IN_BATCH",
            severity: "warning",
            message: "Trùng với De1.docx #1",
          },
        ],
        source: {
          fileName: "De2.xlsx",
          questionIndexInFile: 1,
          sheetName: "Sheet1",
          rowNumber: 2,
        },
      }),
      // Q3: suspected missing image + missing answer error
      makeQ(3, "De1.docx", {
        suspectedMissingImage: true,
        suspectedMissingImageReason: "Nhắc hình bên dưới",
        detectedBy: ["none"],
        options: [
          { id: "o3-a", label: "A", content: "10", isCorrect: false, detectedBy: [] },
          { id: "o3-b", label: "B", content: "20", isCorrect: false, detectedBy: [] },
        ],
        issues: [
          {
            id: "iss-sus",
            code: "SUSPECTED_MISSING_IMAGE",
            severity: "warning",
            message: "Nhắc hình bên dưới nhưng chưa có ảnh",
          },
          {
            id: "iss-no-ans",
            code: "NO_CORRECT_ANSWER",
            severity: "error",
            message: "Thiếu đáp án đúng",
          },
        ],
      }),
      // Q4: format error (TOO_FEW_OPTIONS)
      makeQ(4, "De2.xlsx", {
        options: [{ id: "o4-a", label: "A", content: "Chỉ 1", isCorrect: true, detectedBy: ["manual"] }],
        issues: [
          {
            id: "iss-fmt",
            code: "TOO_FEW_OPTIONS",
            severity: "error",
            message: "Ít hơn 2 phương án",
          },
        ],
      }),
    ];

    function Harness() {
      const [qs, setQs] = React.useState(initialQuestions);
      return (
        <VirtualizedPreviewList
          locale="vi"
          questions={qs}
          summary={{
            totalDetected: qs.length,
            validCount: 2,
            warningCount: 2,
            errorCount: 2,
            duplicateCount: 1,
            missingAnswerCount: 1,
            conflictCount: 0,
          }}
          detectedChapters={[]}
          allowInlineEdit
          onUpdateQuestion={(tempId, updater) =>
            setQs((prev) => prev.map((q) => (q.tempId === tempId ? updater(q) : q)))
          }
          onDeleteQuestions={(ids) =>
            setQs((prev) => prev.filter((q) => !ids.includes(q.tempId)))
          }
          onDeleteQuestion={(id) =>
            setQs((prev) => prev.filter((q) => q.tempId !== id))
          }
        />
      );
    }

    renderWithProviders(<Harness />);

    const group = screen.getByRole("group", {
      name: /Bảng phân loại và lọc thông minh/i,
    });
    const filterButtons = within(group).getAllByRole("button");
    // Exactly 9 clickable stat/filter cards
    expect(filterButtons).toHaveLength(9);

    // Total equals 4 (no double-counting!)
    expect(within(filterButtons[0]).getByText("4")).toBeInTheDocument();
    // Ready = 2 (Q1, Q2)
    expect(within(filterButtons[1]).getByText("2")).toBeInTheDocument();
    // Has Images = 2 (Q1, Q2)
    expect(within(filterButtons[2]).getByText("2")).toBeInTheDocument();
    // Has Option Images = 1 (Q1)
    expect(within(filterButtons[3]).getByText("1")).toBeInTheDocument();
    // Has Explanation Images = 1 (Q2)
    expect(within(filterButtons[4]).getByText("1")).toBeInTheDocument();
    // Media issues = 1 (Q3)
    expect(within(filterButtons[5]).getByText("1")).toBeInTheDocument();
    // Duplicates = 1 (Q2)
    expect(within(filterButtons[6]).getByText("1")).toBeInTheDocument();
    // Missing answer = 1 (Q3)
    expect(within(filterButtons[7]).getByText("1")).toBeInTheDocument();
    // Format errors = 1 (Q4)
    expect(within(filterButtons[8]).getByText("1")).toBeInTheDocument();

    // Combinable AND filters: "Có hình ảnh" + "Trùng lặp" -> only Q2!
    fireEvent.click(filterButtons[2]);
    fireEvent.click(filterButtons[6]);
    expect(filterButtons[2]).toHaveAttribute("aria-pressed", "true");
    expect(filterButtons[6]).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/Câu hỏi kiểm thử số 2/i)).toBeInTheDocument();
    expect(screen.queryByText(/Câu hỏi kiểm thử số 1/i)).not.toBeInTheDocument();

    // Inline edit Q2, switch filter while debounced, verify edit is flushed & preserved!
    fireEvent.click(screen.getByRole("button", { name: /^Sửa$/i }));
    const promptTextarea = screen.getByLabelText(/Nội dung câu hỏi \/ Mặt trước/i);
    fireEvent.change(promptTextarea, {
      target: { value: "Câu hỏi số 2 đã chỉnh sửa vĩnh viễn" },
    });
    // Switch filter immediately -> unmounts InlineQuestionEditor -> flushes draft!
    fireEvent.click(screen.getByRole("button", { name: /Xóa bộ lọc/i }));
    await waitFor(() => {
      expect(
        screen.getByText("Câu hỏi số 2 đã chỉnh sửa vĩnh viễn"),
      ).toBeInTheDocument();
    });

    // 1-click dismissal on Q3 SUSPECTED_MISSING_IMAGE
    const dismissBtn = screen.getByRole("button", {
      name: /Đã kiểm tra — Không cần ảnh/i,
    });
    fireEvent.click(dismissBtn);
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: /Đã kiểm tra — Không cần ảnh/i }),
      ).not.toBeInTheDocument();
    });
    expect(within(filterButtons[5]).getByText("0")).toBeInTheDocument();

    // Bulk select valid only -> selects Q1 & Q2 -> Delete selected -> confirm AlertDialog
    fireEvent.click(screen.getByRole("button", { name: /Chỉ chọn câu hợp lệ/i }));
    const deleteSelectedBtn = screen.getByRole("button", {
      name: /Xóa đã chọn \(2\)/i,
    });
    fireEvent.click(deleteSelectedBtn);
    const confirmDelete = await screen.findByRole("button", { name: /Xác nhận xóa/i });
    fireEvent.click(confirmDelete);

    await waitFor(() => {
      expect(within(filterButtons[0]).getByText("2")).toBeInTheDocument();
    });
  }, 20_000);

  it("DuplicateGroupDrawer expands group comparison, applies 'Giữ bản này, bỏ bản khác', and 'Giữ tất cả'", () => {
    const group: DuplicateGroup = {
      groupId: "dup-g-1",
      kind: "same_text_different_image",
      scope: "cross_file",
      similarity: 1,
      reason: "Giống văn bản nhưng khác hình ảnh giữa De1.docx và De2.xlsx",
      items: [
        {
          kind: "batch",
          tempId: "q-1",
          questionNumber: 1,
          fileName: "De1.docx",
          promptPreview: "Câu hỏi giống nhau",
          matchKind: "none",
          similarity: 1,
          isExcluded: false,
          mediaSignature: "hash-a",
        },
        {
          kind: "batch",
          tempId: "q-2",
          questionNumber: 3,
          fileName: "De2.xlsx",
          sheetName: "Sheet1",
          rowNumber: 5,
          promptPreview: "Câu hỏi giống nhau",
          matchKind: "same_text_different_image",
          similarity: 1,
          isExcluded: false,
          mediaSignature: "hash-b",
        },
      ],
    };

    const onKeepOnlyThis = vi.fn();
    const onKeepAll = vi.fn();

    function DrawerHarness() {
      const [excludedIds, setExcludedIds] = React.useState<Set<string>>(new Set());
      const map = new Map<string, ParsedQuestion>([
        ["q-1", makeQ(1, "De1.docx", { excluded: excludedIds.has("q-1") })],
        ["q-2", makeQ(2, "De2.xlsx", { excluded: excludedIds.has("q-2") })],
      ]);
      return (
        <DuplicateGroupDrawer
          locale="vi"
          currentTempId="q-1"
          duplicateMeta={{
            kind: "same_text_different_image",
            scope: "cross_file",
            groupId: "dup-g-1",
            similarity: 1,
          }}
          group={group}
          questionsByTempId={map}
          allowEdit
          onKeepOnlyThis={(g, keepId) => {
            onKeepOnlyThis(g, keepId);
            setExcludedIds(new Set(g.items.filter((i) => i.tempId && i.tempId !== keepId).map((i) => i.tempId!)));
          }}
          onKeepAll={(g) => {
            onKeepAll(g);
            setExcludedIds(new Set());
          }}
        />
      );
    }

    renderWithProviders(<DrawerHarness />);
    fireEvent.click(screen.getByRole("button", { name: /So sánh nhóm \(2\)/i }));

    expect(screen.getByText(/De2\.xlsx · Câu #3 · Sheet1 · Dòng 5/i)).toBeInTheDocument();
    expect(screen.getAllByText(/Có ảnh \(khác nhau\)/i).length).toBe(2);

    const keepOnlyButtons = screen.getAllByRole("button", {
      name: /Giữ bản này, bỏ bản khác/i,
    });
    fireEvent.click(keepOnlyButtons[0]);
    expect(onKeepOnlyThis).toHaveBeenCalledWith(group, "q-1");

    const keepAllBtn = screen.getByRole("button", { name: /Giữ tất cả/i });
    fireEvent.click(keepAllBtn);
    expect(onKeepAll).toHaveBeenCalledWith(group);
  });

  it("ImportImageEditor supports upload, Ctrl+V paste, reorder, replace (clearing broken/floating), delete, lightbox zoom, and slot isolation", async () => {
    const brokenItem = makeMedia("m-broken", "broken.png", {
      status: "broken",
      dataUrl: undefined,
      errorReason: "Corrupt image",
      ambiguous: true,
      anchorType: "floating",
    });
    const validItem = makeMedia("m-valid", "valid.png");
    const onPromptChange = vi.fn();
    const onOptionChange = vi.fn();

    function EditorHarness() {
      const [promptMedia, setPromptMedia] = React.useState<ParsedMediaAttachment[]>([
        brokenItem,
        validItem,
      ]);
      const [optMedia, setOptMedia] = React.useState<ParsedMediaAttachment[]>([]);

      return (
        <div>
          <div data-testid="prompt-slot">
            <ImportImageEditor
              locale="vi"
              items={promptMedia}
              maxItems={5}
              addLabel="Thêm ảnh câu hỏi"
              onChange={(next) => {
                setPromptMedia(next);
                onPromptChange(next);
              }}
            />
          </div>
          <div data-testid="option-slot">
            <ImportImageEditor
              locale="vi"
              items={optMedia}
              maxItems={5}
              addLabel="Thêm ảnh A"
              onChange={(next) => {
                setOptMedia(next);
                onOptionChange(next);
              }}
            />
          </div>
        </div>
      );
    }

    const { container } = renderWithProviders(<EditorHarness />);

    // Open Lightbox zoom on validItem
    fireEvent.click(screen.getByRole("button", { name: /Phóng to ảnh valid\.png/i }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });

    // Reorder: move valid.png left (index 1 -> 0)
    const promptScope = within(screen.getByTestId("prompt-slot"));
    const moveLeftButtons = promptScope.getAllByRole("button", {
      name: /Di chuyển sang trái/i,
    });
    fireEvent.click(moveLeftButtons[1]);
    await waitFor(() => {
      const lastCall = onPromptChange.mock.calls.at(-1)?.[0] as ParsedMediaAttachment[];
      expect(lastCall.map((m) => m.id)).toEqual(["m-valid", "m-broken"]);
    });

    // Replace broken image in-place with a valid PNG -> clears broken/ambiguous
    const replaceInput = promptScope.getByLabelText(/Chọn ảnh thay thế/i) as HTMLInputElement;
    fireEvent.click(promptScope.getByRole("button", { name: /Thay thế ảnh broken\.png/i }));
    const replacementPng = new File([PNG_BYTES], "fixed.png", { type: "image/png" });
    fireEvent.change(replaceInput, { target: { files: [replacementPng] } });

    await waitFor(() => {
      const lastCall = onPromptChange.mock.calls.at(-1)?.[0] as ParsedMediaAttachment[];
      expect(lastCall).toHaveLength(2);
      expect(lastCall[1].fileName).toBe("fixed.png");
      expect(lastCall[1].status).toBe("valid");
      expect(lastCall[1].ambiguous).toBe(false);
    });

    // Ctrl+V paste into prompt slot -> slot isolated (option slot remains empty!)
    const dropzone = container.querySelector('[data-testid="prompt-slot"] > div')!;
    const pastedPng = new File([PNG_BYTES], "pasted.png", { type: "image/png" });
    fireEvent.paste(dropzone, {
      clipboardData: {
        items: [
          {
            kind: "file",
            type: "image/png",
            getAsFile: () => pastedPng,
          },
        ],
        files: [pastedPng],
      },
    });

    await waitFor(() => {
      const lastCall = onPromptChange.mock.calls.at(-1)?.[0] as ParsedMediaAttachment[];
      expect(lastCall).toHaveLength(3);
      expect(lastCall[2].fileName).toBe("pasted.png");
    });
    expect(onOptionChange).not.toHaveBeenCalled();

    // Delete pasted image
    fireEvent.click(promptScope.getByRole("button", { name: /Xóa ảnh pasted\.png/i }));
    await waitFor(() => {
      const lastCall = onPromptChange.mock.calls.at(-1)?.[0] as ParsedMediaAttachment[];
      expect(lastCall).toHaveLength(2);
    });
  });

  it("ImportWizard handles legacy .doc error guidance, Step 2 '+ Thêm tệp', inline edit preservation, partial valid import, double-click guard, network retry, and 100/500/1000 smoke + source metadata commit", async () => {
    const q1 = makeQ(1, "de-1.docx", { prompt: "Câu 1 hợp lệ từ file 1" });
    const q2Invalid = makeQ(2, "de-1.docx", {
      prompt: "Câu 2 thiếu đáp án",
      detectedBy: ["none"],
      options: [
        { id: "q2-a", label: "A", content: "1", isCorrect: false, detectedBy: [] },
        { id: "q2-b", label: "B", content: "2", isCorrect: false, detectedBy: [] },
      ],
      issues: [
        {
          id: "err-q2",
          code: "NO_CORRECT_ANSWER",
          severity: "error",
          message: "Thiếu đáp án đúng",
        },
      ],
    });
    const q3Added = makeQ(1, "de-2.docx", {
      tempId: "q-added-3",
      prompt: "Câu 3 từ file thêm ở Step 2",
    });

    let commitCalls = 0;
    let failFirstCommit = true;
    const committedPayloads: Array<Record<string, unknown>> = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/import/parse")) {
        const form = init?.body as FormData;
        const file = form.get("file") as File;
        if (file.name === "de-2.docx") {
          return new Response(
            JSON.stringify(makePreviewPayload("de-2.docx", [q3Added])),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify(makePreviewPayload("de-1.docx", [q1, q2Invalid])),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/import/check-duplicates")) {
        return new Response(
          JSON.stringify({
            data: {
              existingMatchesByTempId: {},
              existingBankCount: 0,
              matchedExistingSummaries: [],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/import/commit")) {
        commitCalls += 1;
        if (failFirstCommit) {
          failFirstCommit = false;
          return new Response(
            JSON.stringify({ error: { code: "NETWORK_ERR", message: "Temporary DB timeout" } }),
            { status: 500, headers: { "Content-Type": "application/json" } },
          );
        }
        committedPayloads.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(
          JSON.stringify({
            data: {
              importJobId: "33333333-3333-4333-8333-333333333333",
              importedCount: 2,
              skippedCount: 0,
              replacedCount: 0,
              totalSetQuestions: 2,
              idempotentReplay: false,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ data: {} }), { status: 200 });
    }) as typeof fetch;

    renderWithProviders(
      <ImportWizard
        studySetId={SET_ID}
        studySetTitle="Học phần Batch"
        existingQuestionCount={0}
      />,
    );

    const fileInput = document.querySelector("#import-file-input") as HTMLInputElement;
    const legacyDoc = makeTestFile("old", "cu.doc");
    const validDocx = makeTestFile(
      new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1]),
      "de-1.docx",
    );

    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [legacyDoc, validDocx] } });
    });

    // Legacy .doc guidance displayed inline in BatchFileQueue
    expect(await screen.findByText(/Không hỗ trợ tệp Word cũ \(\.doc\)/i)).toBeInTheDocument();

    // Click Analyze 1 file
    const analyzeBtn = await screen.findByRole("button", { name: /Phân tích 1 tệp/i });
    fireEvent.click(analyzeBtn);

    // Step 2 shows partial valid CTA ("Chỉ nhập 1 câu hợp lệ") & Q1
    expect(await screen.findByText("Câu 1 hợp lệ từ file 1")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Chỉ nhập 1 câu hợp lệ/i }).length).toBeGreaterThan(0);

    // Inline edit Q1 prompt
    const editButtons = screen.getAllByRole("button", { name: /^Sửa$/i });
    fireEvent.click(editButtons[0]);
    const promptTextarea = screen.getByLabelText(/Nội dung câu hỏi \/ Mặt trước/i);
    fireEvent.change(promptTextarea, { target: { value: "Câu 1 đã chỉnh trước khi thêm tệp" } });
    fireEvent.blur(promptTextarea);

    // Add de-2.docx in Step 2 -> preserves Q1 edit!
    const step2AddInput = screen.getByLabelText(/Thêm tệp vào đợt nhập hiện tại/i) as HTMLInputElement;
    const validDocx2 = makeTestFile(
      new Uint8Array([0x50, 0x4b, 0x03, 0x04, 2]),
      "de-2.docx",
    );
    await act(async () => {
      fireEvent.change(step2AddInput, { target: { files: [validDocx2] } });
    });

    await waitFor(() => {
      expect(screen.getByText("Câu 3 từ file thêm ở Step 2")).toBeInTheDocument();
    });
    expect(screen.getByText("Câu 1 đã chỉnh trước khi thêm tệp")).toBeInTheDocument();

    // Partial valid CTA now says 2 valid questions -> double-click guard sends ONLY 1 request!
    const partialBtns = screen.getAllByRole("button", {
      name: /Chỉ nhập 2 câu hợp lệ/i,
    });
    fireEvent.click(partialBtns[0]);
    fireEvent.click(partialBtns[0]);

    await waitFor(() => {
      expect(commitCalls).toBe(1);
    });

    // First commit failed with 500 -> Step 3 shows Retry button -> retry succeeds with edited Q1 + Q3 & source metadata!
    const retryCommitBtn = await screen.findByRole("button", { name: /Thử nhập lại/i });
    fireEvent.click(retryCommitBtn);

    await waitFor(() => {
      expect(committedPayloads).toHaveLength(1);
    });

    const payloadQs = committedPayloads[0].questions as ParsedQuestion[];
    expect(payloadQs).toHaveLength(2);
    expect(payloadQs[0].prompt).toBe("Câu 1 đã chỉnh trước khi thêm tệp");
    expect(payloadQs[0].source?.fileName).toBe("de-1.docx");
    expect(payloadQs[1].source?.fileName).toBe("de-2.docx");
    expect(committedPayloads[0].batchFilesMeta).toHaveLength(2);
    expect(committedPayloads[0].skipInvalidRows).toBe(true);
  });

  it("renders VirtualizedPreviewList smoothly for 100, 500, and 1,000 questions", () => {
    for (const n of [100, 500, 1000]) {
      const qs = Array.from({ length: n }, (_, i) =>
        makeQ(i + 1, i % 2 === 0 ? "PartA.docx" : "PartB.docx"),
      );
      const { unmount } = renderWithProviders(
        <VirtualizedPreviewList
          locale="vi"
          questions={qs}
          summary={{
            totalDetected: n,
            validCount: n,
            warningCount: 0,
            errorCount: 0,
            duplicateCount: 0,
            missingAnswerCount: 0,
            conflictCount: 0,
          }}
          detectedChapters={[]}
          allowInlineEdit
          onUpdateQuestion={vi.fn()}
        />,
      );
      expect(screen.getByText(new RegExp(`Hiển thị ${n.toLocaleString()}`, "i"))).toBeInTheDocument();
      unmount();
    }
  });

  it("terminates pending analysis when ImportWizard unmounts", async () => {
    const posted = vi.fn();
    const terminate = vi.fn();
    class PendingWorker {
      onmessage = null;
      onerror = null;
      onmessageerror = null;
      postMessage = posted;
      terminate = terminate;
    }
    vi.stubGlobal("Worker", PendingWorker);
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const payload = String(input).includes("/api/import/parse")
        ? makePreviewPayload("lifecycle.docx", [makeQ(1, "lifecycle.docx")])
        : { data: { existingMatchesByTempId: {}, existingBankCount: 0, matchedExistingSummaries: [] } };
      return new Response(JSON.stringify(payload), { headers: { "Content-Type": "application/json" } });
    });
    try {
      const view = renderWithProviders(<ImportWizard studySetId={SET_ID} studySetTitle="Lifecycle" existingQuestionCount={0} />);
      const input = document.querySelector("#import-file-input") as HTMLInputElement;
      fireEvent.change(input, { target: { files: [makeTestFile(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1]), "lifecycle.docx")] } });
      fireEvent.click(await screen.findByRole("button", { name: /Phân tích 1 tệp/i }));
      await waitFor(() => expect(posted).toHaveBeenCalledTimes(1));
      view.unmount();
      expect(terminate).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("ImportHubView supports multi-file handoff via setPendingImportFiles and QuestionEditorView displays source badge on imported questions", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://demo.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_demo");

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/sets" && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            data: {
              id: SET_ID,
              owner_id: "u1",
              folder_id: null,
              title: "Bộ đề Batch",
              description: null,
              subject: null,
              set_type: "multiple_choice",
              visibility: "private",
              default_exam_duration_minutes: 45,
              default_pass_threshold: 70,
              question_count: 0,
              content_version: 1,
              last_studied_at: null,
              created_at: "2026-11-28T00:00:00Z",
              updated_at: "2026-11-28T00:00:00Z",
            },
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.startsWith(`/api/sets/${SET_ID}/questions`)) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "q-db-1",
                study_set_id: SET_ID,
                question_type: "single_choice",
                position: 0,
                chapter: "Chương 1",
                prompt: "Câu hỏi đã lưu với nguồn",
                prompt_image_url: null,
                back_text: null,
                back_image_url: null,
                explanation: null,
                hint: null,
                difficulty: "medium",
                source_metadata: {
                  source_file_name: "De1.xlsx",
                  source_sheet_name: "Quiz",
                  source_row_number: 12,
                  source_question_index: 1,
                },
                created_at: "2026-11-28T00:00:00Z",
                updated_at: "2026-11-28T00:00:00Z",
                options: [
                  {
                    id: "opt-db-a",
                    question_id: "q-db-1",
                    study_set_id: SET_ID,
                    position: 0,
                    label: "A",
                    content: "A",
                    image_url: null,
                    is_correct: true,
                    created_at: "2026-11-28T00:00:00Z",
                  },
                ],
              },
            ],
            meta: { total: 1 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === `/api/sets/${SET_ID}`) {
        return new Response(
          JSON.stringify({
            data: {
              id: SET_ID,
              owner_id: "u1",
              folder_id: null,
              title: "Bộ đề Batch",
              description: null,
              subject: null,
              set_type: "multiple_choice",
              visibility: "private",
              default_exam_duration_minutes: 45,
              default_pass_threshold: 70,
              question_count: 1,
              content_version: 1,
              can_edit: true,
              is_owner: true,
              chapters: ["Chương 1"],
              tags: [],
              last_studied_at: null,
              created_at: "2026-11-28T00:00:00Z",
              updated_at: "2026-11-28T00:00:00Z",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    // 1. ImportHubView multi-file handoff
    const { unmount } = renderWithProviders(<ImportHubView />);
    const hubInput = document.querySelector("#import-quick-file") as HTMLInputElement;
    expect(hubInput).toHaveAttribute("multiple");
    const f1 = new File([new Uint8Array([1])], "De1.docx");
    const f2 = new File([new Uint8Array([2])], "De2.docx");
    fireEvent.change(hubInput, { target: { files: [f1, f2] } });

    expect(await screen.findByText("De1.docx")).toBeInTheDocument();
    expect(screen.getByText("De2.docx")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Tạo & Mở trình nhập/i }));

    await waitFor(() => {
      expect(mockRouterPush).toHaveBeenCalledWith(`/sets/${SET_ID}/import`);
    });
    expect(consumePendingImportFiles(SET_ID).map((f) => f.name)).toEqual([
      "De1.docx",
      "De2.docx",
    ]);
    unmount();

    // 2. QuestionEditorView source badge + formatSourceMetadataBadge
    expect(
      formatSourceMetadataBadge(
        {
          source_file_name: "De1.xlsx",
          source_sheet_name: "Quiz",
          source_row_number: 12,
          source_question_index: 1,
        },
        "vi",
      ),
    ).toEqual({
      shortLabel: "De1.xlsx · Quiz · D12",
      fullTitle: "De1.xlsx · Quiz · D12 · Câu #1",
    });

    renderWithProviders(<QuestionEditorView setId={SET_ID} />);
    expect(await screen.findByText("De1.xlsx · Quiz · D12")).toBeInTheDocument();
  });

  it("enforces Academic Calm Light/Dark semantic tokens (no <Sparkles /> or raw hex abuse) across all import UI files", () => {
    const importDir = path.resolve(process.cwd(), "src/components/import");
    const files = fs.readdirSync(importDir).filter((f) => /\.(tsx?|css)$/.test(f));
    for (const file of files) {
      const content = fs.readFileSync(path.join(importDir, file), "utf8");
      expect(content, `${file} contains Sparkles`).not.toContain("Sparkles");
      expect(content, `${file} contains raw hex color`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }
  });
});
