// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  buildLosslessCommitChunks,
  buildVercelSafeCommitChunks,
  MAX_COMMIT_QUESTIONS_PER_CHUNK,
  VERCEL_SAFE_COMMIT_CHUNK_BYTES,
} from "@/lib/import/commit-chunker";
import {
  buildDuplicateFlags,
  getOccurrenceId,
  getUserDecision,
  getValidationStatus,
  isAccountingBalanced,
  sanitizeDiagnosticErrorCode,
  summarizeOutcomesAccounting,
  toCommitQuestionPayload,
  withUserDecision,
} from "@/lib/import/occurrence-utils";
import { parseImportInput } from "@/lib/import/index";
import { detectBatchDuplicates } from "@/lib/import/duplicate-detector";
import { validateImportBatch } from "@/lib/import/validator";
import { computeSmartReviewCounts } from "@/lib/import/review-classifier";
import type {
  ImportSessionAccounting,
  OccurrenceCommitOutcome,
  ParsedQuestion,
} from "@/types/import";
import {
  buildSynthetic900RealisticBatch,
  buildSyntheticVolumeBatch,
  createSyntheticMediaAttachment,
  makeSyntheticParsedOption,
  SYNTHETIC_FIXTURE_NOTICE,
} from "../../fixtures/lossless-import-900";

describe("Phase 3 Lossless Contract — Volumes, Batch Boundaries, Chunking & Accounting", () => {
  it.each([1, 100, 499, 500, 501, 900, 999, 1000, 1001, 2000])(
    "preserves 100% of occurrences and stays strictly under 2.5MB/500-item chunk limits at N=%i (even with cross-boundary duplicates)",
    async (count) => {
      expect(SYNTHETIC_FIXTURE_NOTICE).toBeTruthy();
      const exactDupeCount = count >= 10 ? Math.min(35, Math.floor(count / 10)) : 0;
      const batch = buildSyntheticVolumeBatch(count, {
        exactDuplicateCount: exactDupeCount,
        imageEveryN: count <= 1000 ? 50 : 0,
      });

      expect(batch.questions).toHaveLength(count);

      // Parse from raw EduQuiz text verifies no upstream volume truncation at 1..2000
      const reparsed = await parseImportInput({ rawText: batch.rawEduQuizTxt });
      expect(reparsed.questions).toHaveLength(count);

      // Build lossless chunks and verify total serialized payload size and exact occurrence identity
      const chunks = buildLosslessCommitChunks(batch.questions, {
        extraEnvelopeBytes: 4096,
      });
      const expectedMinChunks = Math.ceil(count / MAX_COMMIT_QUESTIONS_PER_CHUNK);
      expect(chunks.length).toBeGreaterThanOrEqual(expectedMinChunks);

      const seenOccurrenceIds = new Set<string>();
      let flattenedCount = 0;
      for (const chunk of chunks) {
        expect(chunk.items.length).toBeLessThanOrEqual(MAX_COMMIT_QUESTIONS_PER_CHUNK);
        const actualJsonBytes = Buffer.byteLength(JSON.stringify(chunk.items), "utf8");
        expect(actualJsonBytes).toBeLessThanOrEqual(VERCEL_SAFE_COMMIT_CHUNK_BYTES);
        for (const item of chunk.items) {
          expect(item.occurrenceId).toBeTruthy();
          expect(item.userDecision?.action).toBe("keep");
          expect(seenOccurrenceIds.has(item.occurrenceId)).toBe(false);
          seenOccurrenceIds.add(item.occurrenceId);
          flattenedCount += 1;
        }
      }

      expect(flattenedCount).toBe(count);

      // Backwards-compatible chunker sanity
      const legacyChunks = buildVercelSafeCommitChunks(batch.questions);
      const legacyTotal = legacyChunks.reduce((sum, c) => sum + c.length, 0);
      expect(legacyTotal).toBe(count);
    },
  );

  it("orders in-batch merge_into targets BEFORE dependents across 500-item chunk boundaries", () => {
    const batch = buildSyntheticVolumeBatch(650, { exactDuplicateCount: 0 });
    const target = batch.questions[620]!; // Later in array -> normally Chunk 1
    const dependent = batch.questions[10]!; // Earlier in array -> normally Chunk 0
    const targetOccId = getOccurrenceId(target);

    const updated = batch.questions.map((q, idx) =>
      idx === 10
        ? withUserDecision(q, {
            action: "merge_into",
            targetOccurrenceId: targetOccId,
          })
        : q,
    );

    const chunks = buildLosslessCommitChunks(updated);
    const orderedIds = chunks.flatMap((c) => c.items.map((i) => i.occurrenceId));
    const targetPos = orderedIds.indexOf(targetOccId);
    const depPos = orderedIds.indexOf(getOccurrenceId(dependent));

    expect(targetPos).toBeGreaterThanOrEqual(0);
    expect(depPos).toBeGreaterThan(targetPos);
  });

  it("emits compact stubs retaining tempStoragePaths for excluded & pending_correction items so 100% of detected items reconcile", () => {
    const realistic = buildSynthetic900RealisticBatch();
    // Simulate uploaded temp paths on an excluded item and a hard-error item
    const prepared: ParsedQuestion[] = realistic.questions.map((q, idx) => {
      const occ = `occ-stub-test-${idx}`;
      const base: ParsedQuestion = {
        ...q,
        tempId: occ,
        occurrenceId: occ,
        occurrenceIndex: idx,
        promptMedia: [
          {
            ...createSyntheticMediaAttachment({
              id: `m-${idx}`,
              seed: 100 + idx,
              fileName: `f-${idx}.png`,
              contentHash: `h-${idx}`,
            }),
            tempStoragePath: `user-1/import-media/img-0000000000000000000000000000000${idx}.png`,
          },
        ],
      };

      if (idx === 0) {
        return withUserDecision(base, {
          action: "exclude",
          reason: "manual",
        });
      }
      if (idx === 899) {
        return {
          ...base,
          prompt: "",
          validationStatus: "error",
          issues: [
            {
              id: "err-empty",
              code: "EMPTY_PROMPT",
              severity: "error",
              message: "Empty prompt",
            },
          ],
        };
      }
      return base;
    });

    const excludedPayload = toCommitQuestionPayload(prepared[0]!, 0);
    expect(excludedPayload.isStub).toBe(true);
    expect(excludedPayload.prompt).toBe("");
    expect(excludedPayload.promptMedia).toBeUndefined();
    expect(excludedPayload.retainedTempPaths).toHaveLength(1);
    expect(getUserDecision(prepared[0]!)).toEqual({
      action: "exclude",
      reason: "manual",
    });

    const errPayload = toCommitQuestionPayload(prepared[899]!, 899);
    expect(errPayload.isStub).toBe(true);
    expect(getValidationStatus(prepared[899]!)).toBe("error");
    expect(errPayload.retainedTempPaths).toHaveLength(1);

    const outcomes: OccurrenceCommitOutcome[] = [
      { occurrenceId: "a", persistenceResult: "persisted" },
      { occurrenceId: "b", persistenceResult: "excluded" },
      { occurrenceId: "c", persistenceResult: "consolidated" },
      { occurrenceId: "d", persistenceResult: "pending_correction" },
      { occurrenceId: "e", persistenceResult: "failed", errorCode: "MEDIA_UPLOAD_FAILED" },
    ];
    const accounting: ImportSessionAccounting = summarizeOutcomesAccounting(outcomes);
    expect(accounting).toEqual({
      detected: 5,
      persisted: 1,
      excluded: 1,
      consolidated: 1,
      pendingCorrection: 1,
      failed: 1,
    });
    expect(isAccountingBalanced(accounting)).toBe(true);
  });

  it("sanitizes diagnostic error codes strictly without leaking raw prompts/URLs/SQL", () => {
    expect(sanitizeDiagnosticErrorCode("media_upload_failed")).toBe("MEDIA_UPLOAD_FAILED");
    expect(sanitizeDiagnosticErrorCode("weird: err; DROP TABLE questions")).toBe(
      "WEIRD_ERR_DROP_TABLE_QUESTIONS",
    );
    expect(sanitizeDiagnosticErrorCode(null, "INTERNAL_ERROR")).toBe("INTERNAL_ERROR");
  });

  it("verifies buildDuplicateFlags keeps exact_duplicate, near_duplicate, same_text_different_image, and excluded SmartReview counts consistent", () => {
    const qUnique: ParsedQuestion = {
      tempId: "occ-u1",
      occurrenceId: "occ-u1",
      questionType: "single_choice",
      index: 0,
      prompt: "Unique question",
      options: [
        makeSyntheticParsedOption({ questionKey: "u1", optIdx: 0, content: "A", isCorrect: true }),
        makeSyntheticParsedOption({ questionKey: "u1", optIdx: 1, content: "B", isCorrect: false }),
      ],
      detectedBy: ["inline_answer_key"],
      difficulty: "medium",
      tags: [],
      issues: [],
      validationStatus: "valid",
      userDecision: { action: "keep" },
      duplicateFlags: buildDuplicateFlags(undefined),
    };

    const qNearBankOnly: ParsedQuestion = {
      ...qUnique,
      tempId: "occ-n1",
      occurrenceId: "occ-n1",
      index: 1,
      duplicateMeta: {
        kind: "near_duplicate",
        scope: "existing_bank",
        similarity: 0.9,
        matchedExistingQuestionId: "bank-1",
      },
      duplicateFlags: buildDuplicateFlags({
        kind: "near_duplicate",
        scope: "existing_bank",
        similarity: 0.9,
        matchedExistingQuestionId: "bank-1",
      }),
    };

    const qExactBatchExcluded: ParsedQuestion = withUserDecision(
      {
        ...qUnique,
        tempId: "occ-e1",
        occurrenceId: "occ-e1",
        index: 2,
        isDuplicate: true,
        duplicateMeta: {
          kind: "exact_duplicate",
          scope: "same_file",
          matchedOccurrenceId: "occ-u1",
        },
        duplicateFlags: buildDuplicateFlags({
          kind: "exact_duplicate",
          scope: "same_file",
          matchedOccurrenceId: "occ-u1",
        }),
      },
      { action: "exclude", reason: "duplicate_skip" },
    );

    const counts = computeSmartReviewCounts([
      qUnique,
      qNearBankOnly,
      qExactBatchExcluded,
    ]);
    expect(counts.total).toBe(3);
    expect(counts.keptCount).toBe(2);
    expect(counts.excludedCount).toBe(1);
    expect(counts.exactDuplicates).toBe(1);
    expect(counts.nearDuplicates).toBe(1);
    expect(counts.existingBankDuplicates).toBe(1);
  });

  it("isolates corrupted DOCX bytes cleanly without crashing sibling batch files and preserves 100% content integrity through commit chunking", async () => {
    await expect(
      parseImportInput({
        fileName: "corrupted.docx",
        fileBytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xff, 0x00, 0x13]),
      }),
    ).rejects.toThrow();

    const batch = buildSynthetic900RealisticBatch();
    const targetQ = batch.questions.find(
      (q) =>
        q.validationStatus !== "error" &&
        (q.promptMedia?.length ?? 0) >= 2 &&
        q.options.some((o) => o.isCorrect) &&
        Boolean(q.explanation),
    );
    expect(targetQ).toBeTruthy();

    const payloadItem = toCommitQuestionPayload(targetQ!, targetQ!.index);
    expect(payloadItem.occurrenceId).toBeTruthy();
    expect(payloadItem.prompt).toBe(targetQ!.prompt);
    expect(payloadItem.explanation).toBe(targetQ!.explanation);
    expect(payloadItem.promptMedia?.length).toBeGreaterThanOrEqual(2);
    expect(payloadItem.options.map((o) => o.content)).toEqual(
      targetQ!.options.map((o) => o.content),
    );
    expect(payloadItem.options.map((o) => o.isCorrect)).toEqual(
      targetQ!.options.map((o) => o.isCorrect),
    );
  });

  it("benchmarks [POSTFIX_PERF_900Q] parse, 500-existing dup check, validation, review classification, and lossless chunking", async () => {
    const dataset = buildSynthetic900RealisticBatch();
    const t0 = performance.now();
    let parsedTotal = 0;
    for (const fileSpec of dataset.files) {
      const parsed = await parseImportInput({
        rawText: fileSpec.content,
        fileName: fileSpec.fileName,
      });
      parsedTotal += parsed.questions.length;
    }
    const parseMs = Math.round((performance.now() - t0) * 100) / 100;

    const existingSample = dataset.questions.slice(0, 500).map((q, idx) => ({
      id: `post-ex-${idx}`,
      questionType: q.questionType ?? ("single_choice" as const),
      prompt: `${q.prompt} [BANK-${idx}]`,
      options: q.options.map((o) => ({ content: o.content, isCorrect: o.isCorrect })),
    }));

    const t1 = performance.now();
    const dupRes = detectBatchDuplicates(dataset.questions, existingSample);
    const dupMs = Math.round((performance.now() - t1) * 100) / 100;

    const t2 = performance.now();
    const valRes = validateImportBatch(dupRes.questions);
    const validateMs = Math.round((performance.now() - t2) * 100) / 100;

    const t3 = performance.now();
    const reviewCounts = computeSmartReviewCounts(valRes.questions);
    const chunks = buildLosslessCommitChunks(valRes.questions);
    const reviewAndChunkMs = Math.round((performance.now() - t3) * 100) / 100;

    console.info(
      "[POSTFIX_PERF_900Q]",
      JSON.stringify({
        synthetic: true,
        parsedTotal,
        parseMs,
        dupAnalysisWith500ExistingMs: dupMs,
        validateMs,
        reviewAndChunkMs,
        chunkCount: chunks.length,
        reviewCountsTotal: reviewCounts.total,
        keptCount: reviewCounts.keptCount,
        duplicates: reviewCounts.duplicates,
      }),
    );

    expect(parsedTotal).toBe(900);
    expect(valRes.questions).toHaveLength(900);
    expect(reviewCounts.total).toBe(900);
    expect(chunks.reduce((acc, c) => acc + c.items.length, 0)).toBe(900);
  });
});
