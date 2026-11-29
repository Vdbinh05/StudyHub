import { describe, expect, it, vi } from "vitest";
import {
  computeImageAwareFingerprint,
  computeTextOnlyFingerprint,
  computeTokenShingleSimilarity,
  detectBatchDuplicates,
  extractMediaHashSignature,
  normalizePromptForSimilarity,
  type ExistingQuestionSummary,
} from "@/lib/import/duplicate-detector";
import {
  BatchAnalysisCancelledError,
  createBatchAnalysisRunner,
  runBatchAnalysisDirect,
} from "@/lib/import/batch-analysis-client";
import type { ParsedMediaAttachment, ParsedQuestion } from "@/types/import";

function makeMedia(
  hash: string,
  fileName = "diagram.png",
): ParsedMediaAttachment {
  return {
    id: `m-${hash.slice(0, 8)}`,
    rId: `r-${hash.slice(0, 8)}`,
    fileName,
    mimeType: "image/png",
    ext: "png",
    byteLength: 1024,
    previewPath: `/docx-media/${fileName}`,
    contentHash: hash,
    anchorType: "inline",
    status: "valid",
  };
}

function makeQ(
  tempId: string,
  fileName: string,
  questionIndexInFile: number,
  prompt: string,
  overrides: Partial<ParsedQuestion> = {},
): ParsedQuestion {
  return {
    tempId,
    index: questionIndexInFile - 1,
    questionType: "single_choice",
    prompt,
    options: [
      {
        id: `${tempId}-a`,
        label: "A",
        content: "Phương án A đúng",
        isCorrect: true,
        detectedBy: ["asterisk_prefix"],
      },
      {
        id: `${tempId}-b`,
        label: "B",
        content: "Phương án B sai",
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
      questionIndexInFile,
    },
    ...overrides,
  };
}

const HASH_ALPHA = "a".repeat(64);
const HASH_BETA = "b".repeat(64);

describe("V3.3 Cross-File, Image-Aware, Near-Duplicate & Existing-Bank Detection", () => {
  it("normalizes prompts, computes text-only and image-aware fingerprints (including image-only prompts), and measures token similarity", () => {
    expect(normalizePromptForSimilarity("Câu 12:   Thủ đô của Việt Nam là gì?")).toBe(
      "thủ đô của việt nam là gì",
    );
    expect(normalizePromptForSimilarity("Question 3 - What is 2+2?")).toBe(
      "what is 2+2",
    );

    const imgOnlyQ = makeQ("img-only", "de1.docx", 1, "", {
      promptMedia: [makeMedia(HASH_ALPHA)],
    });
    expect(computeTextOnlyFingerprint(imgOnlyQ)).toBe("");
    expect(computeImageAwareFingerprint(imgOnlyQ)).toContain(HASH_ALPHA);
    expect(extractMediaHashSignature(imgOnlyQ)).toBe(HASH_ALPHA);

    const simSame = computeTokenShingleSimilarity(
      "Câu 1: Nhiệt độ sôi của nước ở áp suất 1 atm là bao nhiêu?",
      "Câu 9: Nhiệt độ sôi của nước tinh khiết ở áp suất 1 atm là bao nhiêu?",
    );
    expect(simSame).toBeGreaterThanOrEqual(0.82);

    const simDiff = computeTokenShingleSimilarity(
      "Thủ đô của nước Pháp là thành phố nào?",
      "Công thức tính vận tốc rơi tự do là gì?",
    );
    expect(simDiff).toBeLessThan(0.4);
  });

  it("detects same-file, cross-file, existing-bank, near-duplicate, and same_text_different_image WITHOUT auto-merging or auto-deleting", () => {
    const existingBank: ExistingQuestionSummary[] = [
      {
        id: "existing-q-1",
        position: 4,
        fileName: "Ngân hàng gốc",
        prompt: "Nguyên tố hóa học nào có ký hiệu là Fe?",
        options: [
          { content: "Đồng", isCorrect: false },
          { content: "Sắt", isCorrect: true },
        ],
      },
    ];

    const batch: ParsedQuestion[] = [
      // 0: Anchor in De1.docx
      makeQ(
        "q-anchor-same",
        "De1.docx",
        1,
        "Thủ đô của nước Cộng hòa Xã hội Chủ nghĩa Việt Nam là gì?",
      ),
      // 1: Exact same-file duplicate in De1.docx
      makeQ(
        "q-dup-same",
        "De1.docx",
        2,
        "Thủ đô của nước Cộng hòa Xã hội Chủ nghĩa Việt Nam là gì?",
      ),
      // 2: Exact cross-file duplicate in De2.docx
      makeQ(
        "q-dup-cross",
        "De2.docx",
        1,
        "Thủ đô của nước Cộng hòa Xã hội Chủ nghĩa Việt Nam là gì?",
      ),
      // 3: Matches existing bank in De2.docx
      makeQ(
        "q-dup-existing",
        "De2.docx",
        2,
        "Nguyên tố hóa học nào có ký hiệu là Fe?",
        {
          options: [
            { id: "ex-a", label: "A", content: "Đồng", isCorrect: false, detectedBy: [] },
            { id: "ex-b", label: "B", content: "Sắt", isCorrect: true, detectedBy: ["asterisk_prefix"] },
          ],
        },
      ),
      // 4: Near-duplicate of #0 across De3.docx
      makeQ(
        "q-near-dup",
        "De3.docx",
        1,
        "Thủ đô hiện nay của nước Cộng hòa Xã hội Chủ nghĩa Việt Nam là gì?",
      ),
      // 5: Same text, image HASH_ALPHA in De1.docx
      makeQ("q-img-alpha", "De1.docx", 3, "Quan sát biểu đồ và xác định giá trị cực đại?", {
        promptMedia: [makeMedia(HASH_ALPHA, "chart-a.png")],
      }),
      // 6: Same text, DIFFERENT image HASH_BETA in De2.docx -> NEVER auto-merged or excluded!
      makeQ("q-img-beta", "De2.docx", 3, "Quan sát biểu đồ và xác định giá trị cực đại?", {
        promptMedia: [makeMedia(HASH_BETA, "chart-b.png")],
      }),
      // 7 & 8: Generic stem with completely distinct options -> MUST NOT falsely flag near_duplicate!
      makeQ("q-generic-1", "De1.docx", 4, "Chọn phát biểu đúng trong các phát biểu sau:", {
        options: [
          { id: "g1-a", label: "A", content: "Quá trình đẳng nhiệt tuân theo định luật Boyle-Mariotte", isCorrect: true, detectedBy: ["asterisk_prefix"] },
          { id: "g1-b", label: "B", content: "Nhiệt độ tuyệt đối luôn âm", isCorrect: false, detectedBy: [] },
        ],
      }),
      makeQ("q-generic-2", "De2.docx", 4, "Chọn phát biểu đúng trong các phát biểu sau đây:", {
        options: [
          { id: "g2-a", label: "A", content: "Chu kỳ bán rã phụ thuộc bản chất hạt nhân phóng xạ", isCorrect: true, detectedBy: ["asterisk_prefix"] },
          { id: "g2-b", label: "B", content: "Tia alpha mang điện tích âm", isCorrect: false, detectedBy: [] },
        ],
      }),
    ];

    const out = detectBatchDuplicates(batch, existingBank);

    // Order & non-deletion / non-auto-exclusion invariant
    expect(out.questions).toHaveLength(batch.length);
    expect(out.questions.map((q) => q.tempId)).toEqual(batch.map((q) => q.tempId));
    expect(out.questions.every((q) => !q.excluded)).toBe(true);

    // Source tracking strictly preserved on every item
    expect(out.questions[2].source).toEqual({ fileName: "De2.docx", questionIndexInFile: 1 });
    expect(out.questions[6].source).toEqual({ fileName: "De2.docx", questionIndexInFile: 3 });

    // Same-file & cross-file exact duplicates
    expect(out.questions[1].duplicateMeta).toMatchObject({
      kind: "exact_duplicate",
      scope: "same_file",
      matchedTempId: "q-anchor-same",
    });
    expect(out.questions[2].duplicateMeta).toMatchObject({
      kind: "exact_duplicate",
      scope: "cross_file",
      matchedTempId: "q-anchor-same",
      matchedFileName: "De1.docx",
    });

    // Existing-bank match
    expect(out.questions[3].duplicateMeta).toMatchObject({
      kind: "exact_duplicate",
      scope: "existing_bank",
      matchedExistingQuestionId: "existing-q-1",
    });

    // Near-duplicate across files
    expect(out.questions[4].duplicateMeta?.kind).toBe("near_duplicate");
    expect(out.questions[4].duplicateMeta?.scope).toBe("cross_file");
    expect(out.questions[4].duplicateMeta?.similarity).toBeGreaterThanOrEqual(0.82);
    expect(
      out.questions[4].issues.some((i) => i.code === "NEAR_DUPLICATE_QUESTION"),
    ).toBe(true);

    // same_text_different_image: flagged info, similarity 1, NOT auto-excluded, NOT isDuplicate=true
    expect(out.questions[6].duplicateMeta).toMatchObject({
      kind: "same_text_different_image",
      scope: "cross_file",
      similarity: 1,
      matchedTempId: "q-img-alpha",
    });
    expect(out.questions[6].isDuplicate).toBe(false);
    expect(out.questions[6].excluded).not.toBe(true);
    expect(
      out.questions[6].issues.find((i) => i.code === "SAME_TEXT_DIFFERENT_IMAGE")
        ?.severity,
    ).toBe("info");

    // Generic stems with distinct options remain clean
    expect(out.questions[8].duplicateMeta).toBeUndefined();

    // Duplicate groups populated deterministically
    expect(out.duplicateGroups.length).toBeGreaterThanOrEqual(4);
    expect(out.exactCount).toBe(3);
    expect(out.sameTextDifferentImageCount).toBe(1);
    expect(out.nearDuplicateCount).toBe(1);
  });

  it("batch-analysis-client handles direct fallback, superseding race protection, Worker failure fallback, and cancel/dispose", async () => {
    const q1 = makeQ("w-1", "De1.docx", 1, "Câu hỏi Web Worker 1?");
    const q2 = makeQ("w-2", "De2.docx", 1, "Câu hỏi Web Worker 1?");

    const direct = runBatchAnalysisDirect({ questions: [q1, q2] });
    expect(direct.counts.total).toBe(2);
    expect(direct.counts.duplicates).toBe(1);
    expect(direct.summary.duplicateCount).toBe(1);

    // Superseding race protection when Worker is absent (jsdom fallback)
    const runner = createBatchAnalysisRunner();
    const p1 = runner.run({ questions: [q1] });
    const p2 = runner.run({ questions: [q1, q2] });

    await expect(p1).rejects.toBeInstanceOf(BatchAnalysisCancelledError);
    const r2 = await p2;
    expect(r2.questions).toHaveLength(2);
    expect(r2.counts.duplicates).toBe(1);

    // Cancel pending call
    const p3 = runner.run({ questions: [q1] });
    runner.cancel();
    await expect(p3).rejects.toBeInstanceOf(BatchAnalysisCancelledError);

    runner.dispose();
    await expect(runner.run({ questions: [q1] })).rejects.toBeInstanceOf(
      BatchAnalysisCancelledError,
    );

    // Worker onerror fallback recovers cleanly
    const origWorker = globalThis.Worker;
    class FailingWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: ((e: ErrorEvent) => void) | null = null;
      onmessageerror: ((e: MessageEvent) => void) | null = null;
      postMessage() {
        setTimeout(() => {
          this.onerror?.(new Event("error") as ErrorEvent);
        }, 0);
      }
      terminate() {}
    }
    vi.stubGlobal("Worker", FailingWorker);
    try {
      const fallbackRunner = createBatchAnalysisRunner();
      const recovered = await fallbackRunner.run({ questions: [q1, q2] });
      expect(recovered.counts.total).toBe(2);
      expect(recovered.counts.duplicates).toBe(1);
      fallbackRunner.dispose();
    } finally {
      vi.stubGlobal("Worker", origWorker);
    }
  });
});
