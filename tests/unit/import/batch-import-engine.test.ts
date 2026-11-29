// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import fontkit from "@pdf-lib/fontkit";
import ExcelJS from "exceljs";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import {
  ImportSecurityError,
  parseImportInput,
} from "@/lib/import/index";
import {
  cancelBatch,
  createBatchPipelineController,
  DEFAULT_BATCH_PARSE_CONCURRENCY,
  MAX_BATCH_IMPORT_FILE_BYTES,
  retryFile,
  runBatchParsePipeline,
  validateQueuedFiles,
} from "@/lib/import/batch-orchestrator";
import { createBatchAnalysisRunner } from "@/lib/import/batch-analysis-client";
import type { ExtendedBatchPreviewPayload } from "@/lib/import/batch-orchestrator";
import type { BatchFileItem, ParsedQuestion } from "@/types/import";
import {
  buildDocxFixture,
  buildWaygroundXlsxFixture,
} from "../../fixtures/fixture-builders";

const FONT_PATH = path.resolve(
  process.cwd(),
  "src/assets/fonts/NotoSans-Regular.ttf",
);
const NOTO_REGULAR_BYTES = fs.readFileSync(FONT_PATH);

function makeParsedQuestion(
  idx: number,
  fileName: string,
  overrides: Partial<ParsedQuestion> = {},
): ParsedQuestion {
  return {
    tempId: `${fileName}-q-${idx}`,
    index: idx - 1,
    questionType: "single_choice",
    prompt: `Câu ${idx} (${fileName}): Thủ đô của Việt Nam là gì?`,
    options: [
      {
        id: `${fileName}-q-${idx}-a`,
        label: "A",
        content: "Hà Nội",
        isCorrect: true,
        detectedBy: ["asterisk_prefix"],
      },
      {
        id: `${fileName}-q-${idx}-b`,
        label: "B",
        content: "Đà Nẵng",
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
  extra: Partial<ExtendedBatchPreviewPayload> = {},
): ExtendedBatchPreviewPayload {
  return {
    format: fileName.endsWith(".xlsx") ? "xlsx_wayground" : "docx_ooxml",
    fileName,
    fileSizeBytes: 512,
    questions,
    issues: [],
    summary: {
      totalDetected: questions.length,
      validCount: questions.length,
      warningCount: 0,
      errorCount: 0,
      duplicateCount: 0,
      missingAnswerCount: 0,
      conflictCount: 0,
    },
    ruleUsed: { mode: "auto" },
    ...extra,
  };
}

async function buildSimplePdfBytes(lines: string[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(NOTO_REGULAR_BYTES);
  const page = doc.addPage([595, 842]);
  let y = 780;
  for (const line of lines) {
    page.drawText(line, { x: 48, y, size: 11, font });
    y -= 22;
  }
  return doc.save();
}

describe("V3.3 Batch Import Engine & Single-File Backward Compatibility", () => {
  it("preserves 100% single-file backward compatibility across .docx, .xlsx, .txt, .csv, .json, and .pdf", async () => {
    // 1. DOCX
    const docxBytes = await buildDocxFixture({
      body: [
        { type: "p", para: { runs: [{ text: "Câu 1: 1 + 1 bằng mấy?" }] } },
        { type: "p", para: { runs: [{ text: "A. 1" }] } },
        { type: "p", para: { runs: [{ text: "*B. 2" }] } },
      ],
    });
    const docxOut = await parseImportInput({
      fileBytes: docxBytes,
      fileName: "single.docx",
    });
    expect(docxOut.format).toBe("docx_ooxml");
    expect(docxOut.questions).toHaveLength(1);
    expect(docxOut.questions[0].source?.fileName).toBe("single.docx");
    expect(docxOut.questions[0].options.find((o) => o.isCorrect)?.label).toBe("B");

    // 2. XLSX
    const xlsxBytes = await buildWaygroundXlsxFixture();
    const xlsxOut = await parseImportInput({
      fileBytes: xlsxBytes,
      fileName: "single.xlsx",
    });
    expect(xlsxOut.format).toBe("xlsx_wayground");
    expect(xlsxOut.questions).toHaveLength(3);
    expect(xlsxOut.questions[0].source?.sheetName).toBe("Quiz");
    expect(xlsxOut.questions[0].source?.rowNumber).toBe(2);

    // 3. TXT
    const txtBytes = Buffer.from(
      "Câu 1: Biển Đông có diện tích khoảng bao nhiêu?\n*A. 3,5 triệu km²\nB. 1 triệu km²",
      "utf8",
    );
    const txtOut = await parseImportInput({
      fileBytes: txtBytes,
      fileName: "single.txt",
    });
    expect(txtOut.format).toBe("eduquiz_txt");
    expect(txtOut.questions).toHaveLength(1);
    expect(txtOut.questions[0].source?.fileName).toBe("single.txt");

    // 4. CSV
    const csvBytes = Buffer.from(
      "Question,Option A,Option B,Correct Answer\nNước sôi ở bao nhiêu độ C?,90,100,B",
      "utf8",
    );
    const csvOut = await parseImportInput({
      fileBytes: csvBytes,
      fileName: "single.csv",
    });
    expect(csvOut.format).toBe("csv");
    expect(csvOut.questions).toHaveLength(1);
    expect(csvOut.questions[0].options.find((o) => o.isCorrect)?.label).toBe("B");

    // 5. JSON
    const jsonBytes = Buffer.from(
      JSON.stringify({
        schema_version: "1.0",
        questions: [
          {
            questionType: "single_choice",
            prompt: "Ký hiệu hóa học của Vàng?",
            options: [
              { label: "A", content: "Ag", isCorrect: false },
              { label: "B", content: "Au", isCorrect: true },
            ],
          },
        ],
      }),
      "utf8",
    );
    const jsonOut = await parseImportInput({
      fileBytes: jsonBytes,
      fileName: "single.json",
    });
    expect(jsonOut.format).toBe("json");
    expect(jsonOut.questions).toHaveLength(1);
    expect(jsonOut.questions[0].options.find((o) => o.isCorrect)?.label).toBe("B");

    // 6. PDF (with Vietnamese diacritics + pageNumber tracking)
    const pdfBytes = await buildSimplePdfBytes([
      "Câu 1: Mặt Trời mọc ở hướng nào?",
      "*A. Hướng Đông",
      "B. Hướng Tây",
      "C. Hướng Nam",
      "D. Hướng Bắc",
    ]);
    const pdfOut = await parseImportInput({
      fileBytes: pdfBytes,
      fileName: "single.pdf",
    });
    expect(pdfOut.format).toBe("pdf_text");
    expect(pdfOut.questions).toHaveLength(1);
    expect(pdfOut.questions[0].source?.pageNumber).toBe(1);
    expect(pdfOut.questions[0].options.find((o) => o.isCorrect)?.label).toBe("A");
  });

  it("validateQueuedFiles enforces legacy .doc/.xls rejection, macro/size/empty guards, format-group isolation, and duplicate content detection", async () => {
    const docxContentA = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);
    const docxContentB = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 5, 6, 7, 8]);

    const legacyDoc = new File([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0])], "old-exam.doc");
    const legacyXls = new File([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0])], "old-sheet.xls");
    const macroDocm = new File([docxContentA], "macro.docm");
    const macroXlsm = new File([docxContentA], "macro.xlsm");
    const emptyDocx = new File([], "empty.docx");
    const hugeDocx = new File(
      [new Uint8Array(MAX_BATCH_IMPORT_FILE_BYTES + 1)],
      "too-big.docx",
    );
    const valid1 = new File([docxContentA], "de-1.docx");
    const valid2 = new File([docxContentB], "de-2.docx");
    const sameBytesRenamed = new File([docxContentA], "de-1-copy.docx");
    const mixedXlsx = new File([docxContentB], "bank.xlsx");

    const res = await validateQueuedFiles([
      legacyDoc,
      legacyXls,
      macroDocm,
      macroXlsm,
      emptyDocx,
      hugeDocx,
      valid1,
      valid2,
      sameBytesRenamed,
      mixedXlsx,
    ]);

    expect(res.activeGroup).toBe("word");
    expect(res.accepted.map((f) => f.name)).toEqual(["de-1.docx", "de-2.docx"]);
    expect(res.accepted.every((f) => f.status === "queued" && Boolean(f.contentHash))).toBe(
      true,
    );

    const byName = new Map(res.rejected.map((r) => [r.name, r]));
    expect(byName.get("old-exam.doc")).toMatchObject({
      status: "error",
      errorCode: "LEGACY_DOC_UNSUPPORTED",
    });
    expect(byName.get("old-exam.doc")?.errorMessage).toContain(".docx");

    expect(byName.get("old-sheet.xls")).toMatchObject({
      status: "error",
      errorCode: "LEGACY_DOC_UNSUPPORTED",
    });
    expect(byName.get("old-sheet.xls")?.errorMessage).toContain(".xlsx");

    expect(byName.get("macro.docm")?.errorCode).toBe("MACRO_FILE_REJECTED");
    expect(byName.get("macro.xlsm")?.errorCode).toBe("MACRO_FILE_REJECTED");
    expect(byName.get("empty.docx")?.errorCode).toBe("EMPTY_FILE");
    expect(byName.get("too-big.docx")?.errorCode).toBe("FILE_TOO_LARGE");
    expect(byName.get("de-1-copy.docx")).toMatchObject({
      status: "duplicate_file",
      errorCode: "DUPLICATE_FILE",
    });
    expect(byName.get("bank.xlsx")?.errorCode).toBe("INCOMPATIBLE_FORMAT_GROUP");

    // Server-side guard parity: parseImportInput also throws LEGACY_DOC_UNSUPPORTED (415) for .doc/.xls
    await expect(
      parseImportInput({
        fileBytes: new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]),
        fileName: "legacy.doc",
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ImportSecurityError &&
        err.code === "LEGACY_DOC_UNSUPPORTED" &&
        err.statusCode === 415,
    );
  });

  it("runBatchParsePipeline parses multi-file DOCX & XLSX batches with bounded concurrency (<= 2), source stamping, and single batched check-duplicates", async () => {
    expect(DEFAULT_BATCH_PARSE_CONCURRENCY).toBe(2);

    const filesRaw = [
      new File([new Uint8Array([1])], "de-1.docx"),
      new File([new Uint8Array([2])], "de-2.docx"),
      new File([new Uint8Array([3])], "de-3.docx"),
      new File([new Uint8Array([4])], "de-4.docx"),
    ];
    const validated = await validateQueuedFiles(filesRaw);
    expect(validated.accepted).toHaveLength(4);

    let activeParseRequests = 0;
    let peakParseRequests = 0;
    let checkDuplicatesCalls = 0;

    const fetchMock: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/import/parse")) {
        activeParseRequests += 1;
        peakParseRequests = Math.max(peakParseRequests, activeParseRequests);
        await new Promise((r) => setTimeout(r, 15));
        activeParseRequests -= 1;

        const form = init?.body as FormData;
        const f = form.get("file") as File;
        const name = f?.name ?? "unknown.docx";
        return new Response(
          JSON.stringify({
            data: makePreviewPayload(name, [
              makeParsedQuestion(1, name, {
                tempId: `${name}-1`,
                prompt: `Câu hỏi duy nhất từ ${name}`,
              }),
            ]),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.includes("/api/import/check-duplicates")) {
        checkDuplicatesCalls += 1;
        return new Response(
          JSON.stringify({
            data: {
              existingMatchesByTempId: {},
              existingBankCount: 12,
              matchedExistingSummaries: [],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      return new Response(JSON.stringify({ data: {} }), { status: 200 });
    });

    const runner = createBatchAnalysisRunner();
    const res = await runBatchParsePipeline({
      files: validated.accepted,
      studySetId: "22222222-2222-4222-8222-222222222222",
      fetchImpl: fetchMock,
      analysisRunner: runner,
    });
    runner.dispose();

    expect(res.cancelled).toBe(false);
    expect(peakParseRequests).toBeLessThanOrEqual(2);
    expect(checkDuplicatesCalls).toBe(1);
    expect(res.existingBankCount).toBe(12);
    expect(res.files.every((f) => f.status === "done")).toBe(true);
    expect(res.questions).toHaveLength(4);
    expect(res.questions.map((q) => q.source?.fileName)).toEqual([
      "de-1.docx",
      "de-2.docx",
      "de-3.docx",
      "de-4.docx",
    ]);
    expect(res.questions.map((q) => q.source?.fileIndex)).toEqual([0, 1, 2, 3]);
    expect(res.counts.bySourceFile).toEqual({
      "de-1.docx": 1,
      "de-2.docx": 1,
      "de-3.docx": 1,
      "de-4.docx": 1,
    });
  });

  it("isolates per-file parse errors and 0-byte empty files without failing valid batch siblings, and supports retryFile recovery", async () => {
    const valid1 = new File([new Uint8Array([10])], "sheet-1.xlsx");
    const failing2 = new File([new Uint8Array([20])], "sheet-2-broken.xlsx");
    const empty3: BatchFileItem = {
      id: "empty-3",
      file: new File([], "empty.xlsx"),
      name: "empty.xlsx",
      sizeBytes: 0,
      formatGroup: "excel",
      status: "queued",
      progress: 0,
      questionCount: 0,
      imageCount: 0,
      warningCount: 0,
      errorCount: 0,
    };

    const validated = await validateQueuedFiles([valid1, failing2]);
    const queue = [...validated.accepted, empty3];

    let failBroken = true;
    const fetchMock: typeof fetch = vi.fn(async (_input, init) => {
      const form = init?.body as FormData;
      const file = form.get("file") as File;
      if (file.name === "sheet-2-broken.xlsx" && failBroken) {
        return new Response(
          JSON.stringify({
            error: { code: "CORRUPT_ARCHIVE", message: "Corrupt workbook" },
          }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }

      return new Response(
        JSON.stringify({
          data: makePreviewPayload(file.name, [
            makeParsedQuestion(1, file.name, {
              tempId: `${file.name}-q1`,
              prompt: `Câu hỏi từ ${file.name}`,
              source: {
                fileName: file.name,
                questionIndexInFile: 1,
                sheetName: "Sheet1",
                rowNumber: 2,
                sourceFormat: "xlsx_wayground",
              },
            }),
          ]),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const runner = createBatchAnalysisRunner();
    const initial = await runBatchParsePipeline({
      files: queue,
      fetchImpl: fetchMock,
      analysisRunner: runner,
    });

    expect(initial.files[0].status).toBe("done");
    expect(initial.files[1]).toMatchObject({
      status: "error",
      errorCode: "CORRUPT_ARCHIVE",
    });
    expect(initial.files[2]).toMatchObject({
      status: "error",
      errorCode: "EMPTY_FILE",
    });
    expect(initial.questions).toHaveLength(1);
    expect(initial.questions[0].source?.fileName).toBe("sheet-1.xlsx");

    // Retry failed file -> recovers & merges cleanly in fileIndex order
    failBroken = false;
    const retried = await retryFile({
      batchId: initial.batchId,
      fileItem: initial.files[1],
      fileIndex: 1,
      totalFilesInBatch: queue.length,
      existingQuestions: initial.questions,
      fetchImpl: fetchMock,
      analysisRunner: runner,
    });
    runner.dispose();

    expect(retried.fileItem.status).toBe("done");
    expect(retried.questions).toHaveLength(2);
    expect(retried.questions.map((q) => q.source?.fileName)).toEqual([
      "sheet-1.xlsx",
      "sheet-2-broken.xlsx",
    ]);
  });

  it("cancels active AbortSignals and calls POST /api/import/cleanup-temp for staged preview media", async () => {
    const fileA = new File([new Uint8Array([1, 2])], "slow-a.docx");
    const fileB = new File([new Uint8Array([3, 4])], "slow-b.docx");
    const validated = await validateQueuedFiles([fileA, fileB]);
    const controller = createBatchPipelineController("batch-cancel-1");

    controller.registerStagedPaths([
      "11111111-1111-4111-8111-111111111111/import-media/img-abc.png",
    ]);

    const observedSignals: AbortSignal[] = [];
    const cleanupBodies: Array<{ paths: string[] }> = [];

    const fetchMock: typeof fetch = vi.fn((input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/import/cleanup-temp")) {
        cleanupBodies.push(JSON.parse(String(init?.body)) as { paths: string[] });
        return Promise.resolve(
          new Response(JSON.stringify({ data: { cleanedCount: 1 } }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }

      if (init?.signal) {
        observedSignals.push(init.signal);
      }
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    });

    const runner = createBatchAnalysisRunner();
    const pipelinePromise = runBatchParsePipeline({
      files: validated.accepted,
      controller,
      fetchImpl: fetchMock,
      analysisRunner: runner,
    });

    // Wait briefly for in-flight parse fetches to start
    await new Promise((r) => setTimeout(r, 15));
    const cleanupRes = await controller.cancelBatch(fetchMock);
    const pipelineRes = await pipelinePromise;
    runner.dispose();

    expect(cleanupRes.cleanedCount).toBe(1);
    expect(observedSignals.length).toBeGreaterThanOrEqual(1);
    expect(observedSignals.every((sig) => sig.aborted)).toBe(true);
    expect(cleanupBodies).toEqual([
      {
        paths: ["11111111-1111-4111-8111-111111111111/import-media/img-abc.png"],
      },
    ]);
    expect(pipelineRes.cancelled).toBe(true);
    expect(pipelineRes.questions).toEqual([]);

    // Also test standalone cancelBatch helper directly
    const standaloneAbort = new AbortController();
    const standaloneCleanup = await cancelBatch({
      controllers: [standaloneAbort],
      stagedPaths: ["11111111-1111-4111-8111-111111111111/import-media/img-xyz.png"],
      fetchImpl: fetchMock,
    });
    expect(standaloneAbort.signal.aborted).toBe(true);
    expect(standaloneCleanup.cleanedCount).toBe(1);
  });

  it("extracts multi-row ExcelJS XLSX batch with distinct sheet/row metadata", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("DeTracNghiem");
    ws.addRow([
      "Question Text",
      "Question Type",
      "Option 1",
      "Option 2",
      "Correct Answer",
    ]);
    ws.addRow(["Câu hỏi Excel 1?", "Multiple Choice", "Sai", "Đúng", 2]);
    const buf = new Uint8Array(await wb.xlsx.writeBuffer());

    const out = await parseImportInput({
      fileBytes: buf,
      fileName: "batch-sheet.xlsx",
    });
    expect(out.questions).toHaveLength(1);
    expect(out.questions[0].source).toMatchObject({
      fileName: "batch-sheet.xlsx",
      sheetName: "DeTracNghiem",
      rowNumber: 2,
      questionIndexInFile: 1,
      sourceFormat: "xlsx_wayground",
    });
  });

  it("routes >3.5 MB batch files via signed study-temp upload + JSON parse without exceeding Vercel FormData cap", async () => {
    const bigBytes = new Uint8Array(3_600_000);
    bigBytes.set([0x50, 0x4b, 0x03, 0x04]);
    const bigFile = new File([bigBytes], "large-deck.docx", {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });

    const validated = await validateQueuedFiles([bigFile]);
    expect(validated.accepted).toHaveLength(1);

    const origFetch = globalThis.fetch;
    const seenUrls: string[] = [];
    let stagedParseBody: Record<string, unknown> | null = null;

    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      seenUrls.push(url);
      if (url.includes("/api/storage/upload-url")) {
        return new Response(
          JSON.stringify({
            data: {
              bucket: "study-temp",
              storagePath: "11111111-1111-4111-8111-111111111111/import/staged-big.docx",
              signedUrl: "https://storage.example/upload-big",
              token: "tok",
              expiresInSeconds: 300,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === "https://storage.example/upload-big") {
        return new Response(null, { status: 200 });
      }
      if (url.includes("/api/import/parse")) {
        stagedParseBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            data: makePreviewPayload("large-deck.docx", [
              makeParsedQuestion(1, "large-deck.docx"),
            ]),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ data: {} }), { status: 200 });
    });
    globalThis.fetch = mockFetch;

    try {
      const runner = createBatchAnalysisRunner();
      const res = await runBatchParsePipeline({
        files: validated.accepted,
        fetchImpl: mockFetch,
        analysisRunner: runner,
      });
      runner.dispose();

      expect(res.files[0].status).toBe("done");
      expect(seenUrls).toContain("/api/storage/upload-url");
      expect(seenUrls).toContain("https://storage.example/upload-big");
      expect(stagedParseBody).toMatchObject({
        storagePath: "11111111-1111-4111-8111-111111111111/import/staged-big.docx",
        fileName: "large-deck.docx",
      });
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
