import ExcelJS from "exceljs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  computeQuestionDuplicateFingerprint,
  parseEduQuizText,
  parseImportInput,
  validateImportBatch,
} from "@/lib/import";
import { runBatchAnalysisDirect } from "@/lib/import/batch-analysis-client";
import {
  detectBatchDuplicates,
  type ExistingQuestionSummary,
} from "@/lib/import/duplicate-detector";
import { createObjectUrlPool } from "@/lib/import/object-url-pool";
import {
  classifyQuestionForReview,
  computeSmartReviewCounts,
  filterReviewQuestions,
} from "@/lib/import/review-classifier";
import type { ParsedMediaAttachment, ParsedQuestion } from "@/types/import";
import { buildDocxFixture, SAMPLE_PNG_BYTES } from "../../fixtures/fixture-builders";

const TOPICS = [
  "cấu trúc dữ liệu",
  "thuật toán đồ thị",
  "hệ điều hành",
  "mạng máy tính",
  "cơ sở dữ liệu quan hệ",
  "lập trình hướng đối tượng",
  "kiến trúc vi xử lý",
  "an toàn thông tin",
  "hệ phân tán",
  "phân tích thiết kế",
  "tối ưu hóa truy vấn",
  "quản lý bộ nhớ ảo",
] as const;

const VERBS = [
  "xác định độ phức tạp",
  "mô tả cơ chế hoạt động",
  "so sánh hiệu năng thực thi",
  "phân tích điều kiện biên",
  "lựa chọn cấu trúc phù hợp",
  "đánh giá tính toàn vẹn",
  "tính toán thông lượng tối đa",
  "kiểm tra trạng thái đồng bộ",
] as const;

const OBJECTS = [
  "cây tìm kiếm nhị phân cân bằng",
  "bảng băm xử lý đụng độ mở",
  "hàng đợi ưu tiên dùng heap",
  "giao thức bắt tay ba bước TCP",
  "chỉ mục B+ tree nhiều tầng",
  "cơ chế khóa hai pha nghiêm ngặt",
  "thuật toán tìm đường ngắn nhất",
  "bộ đệm trang theo chính sách LRU",
  "kiến trúc bộ nhớ phân cấp L1/L2",
  "chữ ký số sử dụng hàm băm SHA-256",
] as const;

function deterministicToken(seed: number): string {
  let x = (seed * 1664525 + 1013904223) >>> 0;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  return (x >>> 0).toString(36).padStart(6, "0");
}

function makeQuestionData(index: number) {
  const topic = TOPICS[index % TOPICS.length];
  const verb = VERBS[(index * 3 + 1) % VERBS.length];
  const obj = OBJECTS[(index * 7 + 2) % OBJECTS.length];
  const tag = deterministicToken(index + 1);
  const correctIdx = index % 4;
  const prompt = `Trong chuyên đề ${topic}, hãy ${verb} đối với ${obj} ở trường hợp thử nghiệm #${index + 1} (${tag})?`;
  const options = ["A", "B", "C", "D"].map((letter, optIdx) => ({
    letter,
    text: `Phương án ${letter} [${deterministicToken((index + 1) * 10 + optIdx)}]: Đặc trưng ${obj} mức ${(index % 7) + optIdx + 1}`,
    isCorrect: optIdx === correctIdx,
  }));
  const explanation = `Giải thích #${index + 1} (${tag}): Kết quả đúng dựa trên phân tích ${topic} và ${obj}.`;
  return { prompt, options, correctIdx, explanation };
}

function generateEduQuizTxt(count: number): string {
  const lines: string[] = [];
  for (let i = 0; i < count; i += 1) {
    if (i % 50 === 0) {
      lines.push(
        `Chương ${Math.floor(i / 50) + 1}: ${TOPICS[(i / 50) % TOPICS.length]}`,
      );
    }
    const q = makeQuestionData(i);
    lines.push(`Câu ${i + 1}: ${q.prompt}`);
    for (const opt of q.options) {
      lines.push(`${opt.isCorrect ? "*" : ""}${opt.letter}. ${opt.text}`);
    }
    if (i % 2 === 0) {
      lines.push(`Giải thích: ${q.explanation}`);
    }
  }
  return lines.join("\n");
}

async function generateDocxWithPngs(count: number): Promise<Uint8Array> {
  const body: Array<{
    type: "p";
    para: {
      runs: Array<{
        text: string;
        bold?: boolean;
        highlight?: string;
        imageRId?: string;
      }>;
    };
  }> = [];
  const media: Array<{ rId: string; fileName: string; bytes: Uint8Array }> = [];

  for (let i = 0; i < count; i += 1) {
    if (i % 50 === 0) {
      body.push({
        type: "p",
        para: {
          runs: [
            {
              text: `Chương ${Math.floor(i / 50) + 1}: ${TOPICS[(i / 50) % TOPICS.length]}`,
            },
          ],
        },
      });
    }
    const q = makeQuestionData(i);
    const rId = `rIdImg${i + 1}`;
    media.push({
      rId,
      fileName: `diagram_${i + 1}_${deterministicToken(i + 99)}.png`,
      bytes: SAMPLE_PNG_BYTES,
    });

    body.push({
      type: "p",
      para: {
        runs: [
          { text: `Câu ${i + 1}: ${q.prompt} ` },
          { text: "", imageRId: rId },
        ],
      },
    });
    for (const opt of q.options) {
      body.push({
        type: "p",
        para: {
          runs: [
            {
              text: `${opt.letter}. ${opt.text}`,
              bold: opt.isCorrect,
              highlight: opt.isCorrect ? "yellow" : undefined,
            },
          ],
        },
      });
    }
  }

  return buildDocxFixture({ body, media });
}

async function generateWaygroundXlsxWithImages(
  count: number,
): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Quiz");
  ws.addRow([
    "Question Text",
    "Question Type",
    "Option 1",
    "Option 2",
    "Option 3",
    "Option 4",
    "Correct Answer",
    "Time in seconds",
    "Image Link",
    "Answer Explanation",
  ]);

  // Pre-register 25 distinct valid PNGs (varying tEXt chunk bytes) and anchor one per row
  const imageIds: number[] = [];
  for (let k = 0; k < 25; k += 1) {
    const imgBuf = Buffer.from(SAMPLE_PNG_BYTES);
    const id = wb.addImage({
      buffer: imgBuf as unknown as ExcelJS.Buffer,
      extension: "png",
    });
    imageIds.push(id);
  }

  for (let i = 0; i < count; i += 1) {
    const q = makeQuestionData(i);
    ws.addRow([
      q.prompt,
      "Multiple Choice",
      q.options[0].text,
      q.options[1].text,
      q.options[2].text,
      q.options[3].text,
      q.correctIdx + 1,
      30,
      "",
      q.explanation,
    ]);
    // 0-based row: header is row 0, question i is row i + 1; col 8 is "Image Link"
    ws.addImage(imageIds[i % imageIds.length], {
      tl: { col: 8, row: i + 1 },
      ext: { width: 32, height: 32 },
    });
  }

  const arr = await wb.xlsx.writeBuffer();
  return new Uint8Array(arr as ArrayBuffer);
}

function makeMediaAttachment(
  id: string,
  contentHash: string,
  status: "valid" | "broken" = "valid",
): ParsedMediaAttachment {
  return {
    id,
    rId: id,
    fileName: `${id}.png`,
    mimeType: "image/png",
    ext: "png",
    byteLength: 120,
    previewPath: `/docx-media/${id}.png`,
    anchorType: "inline",
    contentHash,
    status,
  };
}

function buildCrossFileDuplicateBatch(count: number): {
  questions: ParsedQuestion[];
  existingSummaries: ExistingQuestionSummary[];
  existingFingerprints: string[];
} {
  // 80% unique, 10% exact cross-file/in-batch dups, 5% same_text_different_image, 5% near_dup
  const uniqueCount = Math.floor(count * 0.8);
  const exactDupCount = Math.floor(count * 0.1);
  const sameTextDiffImgCount = Math.floor(count * 0.05);
  const nearDupCount = count - uniqueCount - exactDupCount - sameTextDiffImgCount;

  const baseParsed = parseEduQuizText(generateEduQuizTxt(uniqueCount)).questions;
  const questions: ParsedQuestion[] = [];

  for (let i = 0; i < uniqueCount; i += 1) {
    const q = baseParsed[i];
    const fileIdx = i < Math.floor(uniqueCount / 2) ? 0 : 1;
    const hash = deterministicToken(i + 5000).repeat(10).slice(0, 64);
    questions.push({
      ...q,
      index: i,
      promptMedia:
        i % 4 === 0 ? [makeMediaAttachment(`pm-${i}`, hash)] : undefined,
      source: {
        fileName: fileIdx === 0 ? "de-thi-1.docx" : "de-thi-2.docx",
        fileIndex: fileIdx,
        questionIndexInFile: i + 1,
        sourceFormat: "docx_multimedia",
      },
    });
  }

  for (let d = 0; d < exactDupCount; d += 1) {
    const src = questions[d % uniqueCount];
    const idx = questions.length;
    questions.push({
      ...src,
      tempId: `exact-dup-${d}`,
      index: idx,
      options: src.options.map((o) => ({ ...o })),
      issues: [],
      source: {
        fileName: "de-thi-2.docx",
        fileIndex: 1,
        questionIndexInFile: d + 1,
        sourceFormat: "docx_multimedia",
      },
    });
  }

  for (let s = 0; s < sameTextDiffImgCount; s += 1) {
    // Pick an item with an image (i % 4 === 0)
    const srcIdx = (s * 4) % uniqueCount;
    const src = questions[srcIdx];
    const idx = questions.length;
    const diffHash = deterministicToken(90000 + s).repeat(10).slice(0, 64);
    questions.push({
      ...src,
      tempId: `same-text-diff-img-${s}`,
      index: idx,
      options: src.options.map((o) => ({ ...o })),
      promptMedia: [makeMediaAttachment(`pm-diff-${s}`, diffHash)],
      issues: [],
      source: {
        fileName: "de-thi-2.docx",
        fileIndex: 1,
        questionIndexInFile: exactDupCount + s + 1,
        sourceFormat: "docx_multimedia",
      },
    });
  }

  for (let n = 0; n < nearDupCount; n += 1) {
    const src = questions[(n * 3 + 1) % uniqueCount];
    const idx = questions.length;
    questions.push({
      ...src,
      tempId: `near-dup-${n}`,
      index: idx,
      prompt: `${src.prompt.replace(/\?$/, "")} phiên bản mở rộng?`,
      options: src.options.map((o) => ({ ...o })),
      issues: [],
      source: {
        fileName: "de-thi-2.docx",
        fileIndex: 1,
        questionIndexInFile: exactDupCount + sameTextDiffImgCount + n + 1,
        sourceFormat: "docx_multimedia",
      },
    });
  }

  const existingParsed = parseEduQuizText(generateEduQuizTxt(200)).questions;
  const existingSummaries: ExistingQuestionSummary[] = existingParsed.map(
    (q, idx) => ({
      id: `existing-${idx}`,
      position: idx,
      questionNumber: idx + 1,
      fileName: "Existing Study Set",
      prompt: `Ngân hàng cũ: ${q.prompt}`,
      options: q.options.map((o) => ({
        content: o.content,
        isCorrect: o.isCorrect,
      })),
    }),
  );
  const existingFingerprints = existingSummaries.map((ex) =>
    computeQuestionDuplicateFingerprint(ex),
  );

  return { questions, existingSummaries, existingFingerprints };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

function maybeGc(): void {
  const gcFn = (globalThis as { gc?: () => void }).gc;
  if (typeof gcFn === "function") {
    gcFn();
    gcFn();
  }
}

interface BenchmarkMetrics {
  medianMs: number;
  minMs: number;
  maxMs: number;
  medianHeapDeltaMb: number;
}

async function measureMedian<T>(
  iterations: number,
  fn: () => Promise<T> | T,
  assertResult: (res: T) => void,
): Promise<BenchmarkMetrics> {
  const times: number[] = [];
  const heapDeltas: number[] = [];

  for (let i = 0; i < iterations; i += 1) {
    maybeGc();
    const heapBefore = process.memoryUsage().heapUsed;
    const t0 = performance.now();
    const res = await fn();
    const elapsed = performance.now() - t0;
    const heapAfter = process.memoryUsage().heapUsed;
    assertResult(res);
    times.push(elapsed);
    heapDeltas.push((heapAfter - heapBefore) / (1024 * 1024));
  }

  return {
    medianMs: median(times),
    minMs: Math.min(...times),
    maxMs: Math.max(...times),
    medianHeapDeltaMb: median(heapDeltas),
  };
}

describe("V3.3 Batch Import & Smart Review AFTER Performance Benchmarks", () => {
  beforeAll(async () => {
    // Warm up JIT across parsers & analyzers before timed measurements
    await parseImportInput({
      rawText: generateEduQuizTxt(5),
      fileName: "warmup.txt",
    });
    await parseImportInput({
      fileBytes: await generateDocxWithPngs(5),
      fileName: "warmup.docx",
      options: { preserveMediaPreviews: true },
    });
    await parseImportInput({
      fileBytes: await generateWaygroundXlsxWithImages(5),
      fileName: "warmup.xlsx",
      options: { preserveMediaPreviews: true },
    });
    const warmupParsed = parseEduQuizText(generateEduQuizTxt(5)).questions;
    validateImportBatch(warmupParsed);
    detectBatchDuplicates(warmupParsed);
  }, 30_000);

  it("benchmarks TXT (EduQuiz) parseImportInput at 100, 500, and 1,000 questions", async () => {
    for (const count of [100, 500, 1000]) {
      const txt = generateEduQuizTxt(count);
      const m = await measureMedian(
        5,
        () => parseImportInput({ rawText: txt, fileName: `after-${count}.txt` }),
        (res) => {
          expect(res.questions).toHaveLength(count);
          expect(res.summary.errorCount).toBe(0);
          expect(res.questions[0].source?.fileName).toBe(`after-${count}.txt`);
        },
      );
      console.info(
        `[BENCH:TXT N=${count}] median=${m.medianMs.toFixed(2)}ms (min=${m.minMs.toFixed(2)}, max=${m.maxMs.toFixed(2)}) heapDelta=${m.medianHeapDeltaMb.toFixed(2)}MB`,
      );
      expect(m.medianMs).toBeLessThan(3_000);
    }
  }, 15_000);

  it("benchmarks DOCX (+ embedded PNGs) parseImportInput at 100 and 500 questions", async () => {
    for (const count of [100, 500]) {
      const docxBytes = await generateDocxWithPngs(count);
      const m = await measureMedian(
        3,
        () =>
          parseImportInput({
            fileBytes: docxBytes,
            fileName: `after-${count}.docx`,
            options: { preserveMediaPreviews: true },
          }),
        (res) => {
          expect(res.questions).toHaveLength(count);
          expect(res.extractedMedia).toHaveLength(count);
          expect(res.summary.errorCount).toBe(0);
          expect(res.questions[0].promptMedia?.[0]?.contentHash).toMatch(
            /^[0-9a-f]{64}$/,
          );
        },
      );
      console.info(
        `[BENCH:DOCX+PNG N=${count}] median=${m.medianMs.toFixed(2)}ms (min=${m.minMs.toFixed(2)}, max=${m.maxMs.toFixed(2)}) heapDelta=${m.medianHeapDeltaMb.toFixed(2)}MB`,
      );
      expect(m.medianMs).toBeLessThan(10_000);
    }
  }, 30_000);

  it("benchmarks XLSX (ExcelJS Wayground + embedded PNGs) parseImportInput at 100 and 500 questions", async () => {
    for (const count of [100, 500]) {
      const xlsxBytes = await generateWaygroundXlsxWithImages(count);
      const m = await measureMedian(
        3,
        () =>
          parseImportInput({
            fileBytes: xlsxBytes,
            fileName: `after-${count}.xlsx`,
            options: { preserveMediaPreviews: true },
          }),
        (res) => {
          expect(res.questions).toHaveLength(count);
          expect(res.summary.errorCount).toBe(0);
          expect(res.questions[0].promptMedia?.length).toBeGreaterThanOrEqual(1);
          expect(res.questions[0].source?.rowNumber).toBe(2);
        },
      );
      console.info(
        `[BENCH:XLSX+PNG N=${count}] median=${m.medianMs.toFixed(2)}ms (min=${m.minMs.toFixed(2)}, max=${m.maxMs.toFixed(2)}) heapDelta=${m.medianHeapDeltaMb.toFixed(2)}MB`,
      );
      expect(m.medianMs).toBeLessThan(10_000);
    }
  }, 30_000);

  it("benchmarks validateImportBatch + cross-file image-aware duplicate detection at 100, 500, and 1,000 questions", async () => {
    for (const count of [100, 500, 1000]) {
      const { questions, existingSummaries, existingFingerprints } =
        buildCrossFileDuplicateBatch(count);

      const valMetrics = await measureMedian(
        5,
        () => validateImportBatch(questions, { existingFingerprints }),
        (res) => {
          expect(res.questions).toHaveLength(count);
          expect(res.summary.duplicateCount).toBe(Math.floor(count * 0.1));
        },
      );

      const dupMetrics = await measureMedian(
        5,
        () => detectBatchDuplicates(questions, existingSummaries),
        (res) => {
          expect(res.questions).toHaveLength(count);
          expect(res.exactCount).toBe(Math.floor(count * 0.1));
          expect(res.sameTextDifferentImageCount).toBe(
            Math.floor(count * 0.05),
          );
          // same_text_different_image must NEVER be auto-excluded
          const diffImgItems = res.questions.filter(
            (q) => q.duplicateMeta?.kind === "same_text_different_image",
          );
          expect(diffImgItems.every((q) => !q.excluded)).toBe(true);
        },
      );

      const workerPipelineMetrics = await measureMedian(
        3,
        () =>
          runBatchAnalysisDirect({
            questions,
            existingBank: existingSummaries,
          }),
        (res) => {
          expect(res.questions).toHaveLength(count);
          expect(res.counts.total).toBe(count);
        },
      );

      console.info(
        `[BENCH:VALIDATE N=${count}] median=${valMetrics.medianMs.toFixed(2)}ms heapDelta=${valMetrics.medianHeapDeltaMb.toFixed(2)}MB`,
      );
      console.info(
        `[BENCH:DETECT_DUP N=${count}] median=${dupMetrics.medianMs.toFixed(2)}ms heapDelta=${dupMetrics.medianHeapDeltaMb.toFixed(2)}MB`,
      );
      console.info(
        `[BENCH:BATCH_ANALYSIS N=${count}] median=${workerPipelineMetrics.medianMs.toFixed(2)}ms heapDelta=${workerPipelineMetrics.medianHeapDeltaMb.toFixed(2)}MB`,
      );

      expect(valMetrics.medianMs).toBeLessThan(3_000);
      expect(dupMetrics.medianMs).toBeLessThan(5_000);
      expect(workerPipelineMetrics.medianMs).toBeLessThan(5_000);
    }
  }, 30_000);

  it("benchmarks Smart Review classification, count aggregation, and multi-filter search on 1,000 questions", async () => {
    const { questions, existingSummaries } = buildCrossFileDuplicateBatch(1000);
    const analyzed = runBatchAnalysisDirect({
      questions,
      existingBank: existingSummaries,
    }).questions;

    // Enrich realistic Smart Review categories across 1,000 items
    const enriched: ParsedQuestion[] = analyzed.map((q, idx) => {
      if (idx % 10 === 1) {
        return {
          ...q,
          options: q.options.map((o, oi) =>
            oi === 0
              ? {
                  ...o,
                  media: [
                    makeMediaAttachment(
                      `opt-${idx}`,
                      deterministicToken(idx + 777).repeat(10).slice(0, 64),
                    ),
                  ],
                }
              : o,
          ),
        };
      }
      if (idx % 10 === 2) {
        return {
          ...q,
          explanationMedia: [
            makeMediaAttachment(
              `exp-${idx}`,
              deterministicToken(idx + 888).repeat(10).slice(0, 64),
            ),
          ],
        };
      }
      if (idx % 20 === 3) {
        return {
          ...q,
          brokenMedia: [
            makeMediaAttachment(`brk-${idx}`, "broken", "broken"),
          ],
        };
      }
      return q;
    });

    const m = await measureMedian(
      5,
      () => {
        const perItem = enriched.map((q) => classifyQuestionForReview(q));
        const counts = computeSmartReviewCounts(enriched);
        const filtered = filterReviewQuestions(enriched, {
          activeFilters: ["has_images"],
          sourceFile: "de-thi-1.docx",
          searchQuery: "giao thức",
        });
        return { perItem, counts, filtered };
      },
      ({ perItem, counts, filtered }) => {
        expect(perItem).toHaveLength(1000);
        expect(counts.total).toBe(1000);
        expect(counts.hasImages).toBeGreaterThan(0);
        expect(counts.hasOptionImages).toBe(100);
        expect(counts.hasExplanationImages).toBe(100);
        expect(counts.mediaIssues).toBeGreaterThanOrEqual(50);
        expect(counts.bySourceFile["de-thi-1.docx"]).toBeGreaterThan(0);
        expect(Array.isArray(filtered)).toBe(true);
      },
    );

    console.info(
      `[BENCH:SMART_REVIEW N=1000] median=${m.medianMs.toFixed(2)}ms (min=${m.minMs.toFixed(2)}, max=${m.maxMs.toFixed(2)}) heapDelta=${m.medianHeapDeltaMb.toFixed(2)}MB`,
    );
    expect(m.medianMs).toBeLessThan(2_000);
  }, 15_000);

  it("verifies ObjectUrlPool create/revoke lifecycle leaks zero blob URLs across 500 entries", async () => {
    let createdCount = 0;
    let revokedCount = 0;
    const activeBlobSet = new Set<string>();

    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;

    URL.createObjectURL = vi.fn(() => {
      createdCount += 1;
      const u = `blob:http://localhost/test-${createdCount}`;
      activeBlobSet.add(u);
      return u;
    });
    URL.revokeObjectURL = vi.fn((u: string) => {
      revokedCount += 1;
      activeBlobSet.delete(u);
    });

    try {
      const pool = createObjectUrlPool();
      const urls: string[] = [];
      const t0 = performance.now();

      for (let i = 0; i < 500; i += 1) {
        urls.push(pool.create(new Blob([SAMPLE_PNG_BYTES], { type: "image/png" })));
      }
      expect(pool.size()).toBe(500);
      expect(activeBlobSet.size).toBe(500);

      for (let i = 0; i < 250; i += 1) {
        pool.revoke(urls[i]);
      }
      expect(pool.size()).toBe(250);
      expect(activeBlobSet.size).toBe(250);

      pool.revokeAll();
      const elapsedMs = performance.now() - t0;

      expect(pool.size()).toBe(0);
      expect(activeBlobSet.size).toBe(0);
      expect(createdCount).toBe(500);
      expect(revokedCount).toBe(500);

      console.info(
        `[BENCH:OBJECT_URL_POOL N=500] duration=${elapsedMs.toFixed(2)}ms created=${createdCount} revoked=${revokedCount} leaked=${activeBlobSet.size}`,
      );
      expect(elapsedMs).toBeLessThan(1_000);
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });
});
