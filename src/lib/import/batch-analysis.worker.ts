import type {
  ImportPreviewSummary,
  ParsedQuestion,
  SmartReviewCounts,
} from "@/types/import";
import {
  detectBatchDuplicates,
  type DuplicateGroup,
  type ExistingQuestionSummary,
} from "@/lib/import/duplicate-detector";
import { computeSmartReviewCounts } from "@/lib/import/review-classifier";
import {
  computeImportSummary,
  validateParsedQuestion,
} from "@/lib/import/validator-client";

export interface BatchAnalysisWorkerRequest {
  requestId: number;
  questions: ParsedQuestion[];
  existingBank?: ExistingQuestionSummary[];
}

export interface BatchAnalysisWorkerSuccess {
  requestId: number;
  questions: ParsedQuestion[];
  duplicateGroups: DuplicateGroup[];
  counts: SmartReviewCounts;
  summary: ImportPreviewSummary;
  detectedChapters: string[];
  durationMs: number;
}

export interface BatchAnalysisWorkerFailure {
  requestId: number;
  error: string;
}

export type BatchAnalysisWorkerResponse =
  | BatchAnalysisWorkerSuccess
  | BatchAnalysisWorkerFailure;

export type BatchAnalysisDirectResult = Omit<
  BatchAnalysisWorkerSuccess,
  "requestId"
>;

interface DedicatedWorkerScopeLike {
  postMessage: (message: BatchAnalysisWorkerResponse) => void;
  addEventListener: (
    type: "message",
    listener: (event: MessageEvent<BatchAnalysisWorkerRequest>) => void,
  ) => void;
}

function getDedicatedWorkerScope(): DedicatedWorkerScopeLike | null {
  // Next.js folds `typeof window` to a browser constant even in its worker
  // bundle. Inspect the actual global instead so the message listener survives
  // optimization, while imports of the pure analyzer on the main thread stay safe.
  if ("document" in globalThis) {
    return null;
  }
  const candidate = globalThis as unknown as {
    postMessage?: unknown;
    addEventListener?: unknown;
  };
  if (
    typeof candidate.postMessage === "function" &&
    typeof candidate.addEventListener === "function"
  ) {
    return candidate as unknown as DedicatedWorkerScopeLike;
  }
  return null;
}

/**
 * Pure deterministic batch analysis pipeline shared by the Web Worker and the
 * synchronous/in-thread fallback runner:
 * 1. Runs multi-pass duplicate & near-duplicate detection (`detectBatchDuplicates`)
 * 2. Re-validates items cleanly via `validateParsedQuestion` (preserving order & duplicateMeta)
 * 3. Computes Smart Review filter counts, ImportPreviewSummary, and detected chapters
 */
export function runBatchAnalysisDirect(request: {
  questions: readonly ParsedQuestion[];
  existingBank?: readonly ExistingQuestionSummary[];
}): BatchAnalysisDirectResult {
  const startedAt =
    typeof performance !== "undefined" ? performance.now() : Date.now();

  const dupResult = detectBatchDuplicates(
    request.questions,
    request.existingBank ?? [],
  );

  const chaptersSet = new Set<string>();
  const validatedQuestions: ParsedQuestion[] = new Array(
    dupResult.questions.length,
  );

  for (let i = 0; i < dupResult.questions.length; i += 1) {
    const question = dupResult.questions[i];
    const trimmedChapter = question.chapter?.trim();
    if (trimmedChapter) {
      chaptersSet.add(trimmedChapter);
    }

    validatedQuestions[i] = validateParsedQuestion(question, i, {
      isDuplicate: question.isDuplicate,
      duplicateReason: question.duplicateMeta?.reason,
    });
  }

  const counts = computeSmartReviewCounts(validatedQuestions);
  const summary = computeImportSummary(validatedQuestions);
  const endedAt =
    typeof performance !== "undefined" ? performance.now() : Date.now();
  const durationMs = Math.max(
    0,
    Math.round((endedAt - startedAt) * 100) / 100,
  );

  return {
    questions: validatedQuestions,
    duplicateGroups: dupResult.duplicateGroups,
    counts,
    summary,
    detectedChapters: Array.from(chaptersSet),
    durationMs,
  };
}

const workerScope = getDedicatedWorkerScope();

if (workerScope) {
  workerScope.addEventListener("message", (event) => {
    const payload = event.data;
    const requestId =
      payload && typeof payload.requestId === "number" ? payload.requestId : -1;

    try {
      const questions = Array.isArray(payload?.questions)
        ? payload.questions
        : [];
      const existingBank = Array.isArray(payload?.existingBank)
        ? payload.existingBank
        : undefined;

      const result = runBatchAnalysisDirect({ questions, existingBank });
      workerScope.postMessage({
        requestId,
        ...result,
      });
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : "Batch analysis worker failed unexpectedly.";
      workerScope.postMessage({
        requestId,
        error: message,
      });
    }
  });
}
