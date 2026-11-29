import type {
  ParsedQuestion,
  SmartReviewCounts,
  SmartReviewFilterKey,
} from "@/types/import";
import {
  countQuestionValidImages,
  hasQuestionMediaIssues,
} from "./media-diagnostics";
import { normalizeForComparison } from "./text-utils";

export interface QuestionReviewClassification {
  hasImages: boolean;
  hasOptionImages: boolean;
  hasExplanationImages: boolean;
  hasMediaIssues: boolean;
  isDuplicate: boolean;
  isMissingAnswer: boolean;
  hasFormatError: boolean;
  isReady: boolean;
}

export interface ReviewFilterOptions {
  activeFilters?:
    | ReadonlySet<SmartReviewFilterKey>
    | readonly SmartReviewFilterKey[];
  sourceFile?: string | null;
  searchQuery?: string;
}

/**
 * Deterministic single-question classification for Smart Review filters and counters.
 */
export function classifyQuestionForReview(
  q: ParsedQuestion,
): QuestionReviewClassification {
  const imgCounts = countQuestionValidImages(q);
  const hasOptionImages = imgCounts.options > 0;
  const hasExplanationImages = imgCounts.explanation > 0;
  const hasImages =
    imgCounts.total > 0 || Boolean(q.backImageUrl?.trim());
  const hasMediaIssues = hasQuestionMediaIssues(q);

  const isDuplicate =
    Boolean(q.isDuplicate) ||
    (q.duplicateMeta !== undefined && q.duplicateMeta.kind !== "none") ||
    q.issues.some(
      (i) =>
        i.code === "DUPLICATE_QUESTION_IN_BATCH" ||
        i.code === "NEAR_DUPLICATE_QUESTION" ||
        i.code === "SAME_TEXT_DIFFERENT_IMAGE",
    );

  const isMissingAnswer = q.issues.some(
    (i) =>
      i.code === "NO_CORRECT_ANSWER" || i.code === "EMPTY_FLASHCARD_BACK",
  );

  const hasFormatError = q.issues.some(
    (i) =>
      (i.severity === "error" &&
        i.code !== "NO_CORRECT_ANSWER" &&
        i.code !== "EMPTY_FLASHCARD_BACK") ||
      i.code === "INVALID_FORMAT" ||
      i.code === "UNPARSED_BLOCK" ||
      i.code === "INVALID_CORRECT_ANSWER" ||
      i.code === "LEGACY_DOC_UNSUPPORTED",
  );

  const hasBlockingError = q.issues.some((i) => i.severity === "error");
  const isReady = !q.excluded && !hasBlockingError;

  return {
    hasImages,
    hasOptionImages,
    hasExplanationImages,
    hasMediaIssues,
    isDuplicate,
    isMissingAnswer,
    hasFormatError,
    isReady,
  };
}

/**
 * Compute Smart Review summary counters in a single O(N) pass.
 * `total` strictly equals `questions.length` with zero double-counting across categories.
 */
export function computeSmartReviewCounts(
  questions: readonly ParsedQuestion[],
): SmartReviewCounts {
  let selectedCount = 0;
  let hasImages = 0;
  let hasOptionImages = 0;
  let hasExplanationImages = 0;
  let mediaIssues = 0;
  let duplicates = 0;
  let missingAnswer = 0;
  let formatErrors = 0;
  let ready = 0;
  const bySourceFile: Record<string, number> = {};

  for (const q of questions) {
    if (!q.excluded) {
      selectedCount += 1;
    }

    const sourceFileName = q.source?.fileName?.trim();
    if (sourceFileName) {
      bySourceFile[sourceFileName] = (bySourceFile[sourceFileName] ?? 0) + 1;
    }

    const c = classifyQuestionForReview(q);
    if (c.hasImages) hasImages += 1;
    if (c.hasOptionImages) hasOptionImages += 1;
    if (c.hasExplanationImages) hasExplanationImages += 1;
    if (c.hasMediaIssues) mediaIssues += 1;
    if (c.isDuplicate) duplicates += 1;
    if (c.isMissingAnswer) missingAnswer += 1;
    if (c.hasFormatError) formatErrors += 1;
    if (c.isReady) ready += 1;
  }

  return {
    total: questions.length,
    selectedCount,
    hasImages,
    hasOptionImages,
    hasExplanationImages,
    mediaIssues,
    duplicates,
    missingAnswer,
    formatErrors,
    ready,
    bySourceFile,
  };
}

function matchesFilterKey(
  c: QuestionReviewClassification,
  key: SmartReviewFilterKey,
): boolean {
  switch (key) {
    case "all":
      return true;
    case "has_images":
      return c.hasImages;
    case "has_option_images":
      return c.hasOptionImages;
    case "has_explanation_images":
      return c.hasExplanationImages;
    case "media_issues":
      return c.hasMediaIssues;
    case "duplicates":
      return c.isDuplicate;
    case "missing_answer":
      return c.isMissingAnswer;
    case "format_errors":
      return c.hasFormatError;
    case "ready":
      return c.isReady;
  }
}

const QUESTION_NUMBER_QUERY_RE = /^#\s*(\d+)$/;

function matchesSearchQuery(
  q: ParsedQuestion,
  rawQuery: string,
  normQuery: string,
  parsedNumber: number | null,
): boolean {
  if (parsedNumber !== null) {
    if (
      q.index + 1 === parsedNumber ||
      q.localQuestionNumber === parsedNumber ||
      q.source?.questionIndexInFile === parsedNumber ||
      q.source?.rowNumber === parsedNumber
    ) {
      return true;
    }
  }

  if (!normQuery) return true;

  const fields = [
    q.prompt,
    q.chapter,
    q.explanation,
    q.backText,
    q.hint,
    q.source?.fileName,
    q.source?.sheetName,
    q.duplicateMeta?.matchedFileName,
  ];

  for (const field of fields) {
    if (field && normalizeForComparison(field).includes(normQuery)) {
      return true;
    }
  }

  for (const opt of q.options) {
    if (opt.content && normalizeForComparison(opt.content).includes(normQuery)) {
      return true;
    }
  }

  for (const ans of q.acceptedAnswers ?? []) {
    if (
      ans.answerText &&
      normalizeForComparison(ans.answerText).includes(normQuery)
    ) {
      return true;
    }
  }

  for (const tag of q.tags) {
    if (tag && normalizeForComparison(tag).includes(normQuery)) {
      return true;
    }
  }

  // Fallback literal match (e.g., `#5` inside prompt text)
  const trimmedLower = rawQuery.trim().toLowerCase();
  if (trimmedLower && q.prompt.toLowerCase().includes(trimmedLower)) {
    return true;
  }

  return false;
}

/**
 * Filter parsed questions for Smart Review using AND-combined filter keys,
 * optional source file filter, and text/`#N` search query while preserving order.
 */
export function filterReviewQuestions(
  questions: readonly ParsedQuestion[],
  options: ReviewFilterOptions = {},
): ParsedQuestion[] {
  const effectiveFilters: SmartReviewFilterKey[] = [];
  if (options.activeFilters) {
    for (const key of options.activeFilters) {
      if (key !== "all" && !effectiveFilters.includes(key)) {
        effectiveFilters.push(key);
      }
    }
  }

  const targetSourceFile =
    options.sourceFile &&
    options.sourceFile.trim() &&
    options.sourceFile !== "all"
      ? options.sourceFile.trim()
      : null;

  const rawQuery = options.searchQuery ?? "";
  const trimmedQuery = rawQuery.trim();
  const numMatch = QUESTION_NUMBER_QUERY_RE.exec(trimmedQuery);
  const parsedNumber = numMatch ? Number.parseInt(numMatch[1], 10) : null;
  const normQuery = normalizeForComparison(trimmedQuery);
  const hasSearch = trimmedQuery.length > 0;

  if (effectiveFilters.length === 0 && !targetSourceFile && !hasSearch) {
    return questions.slice();
  }

  return questions.filter((q) => {
    if (targetSourceFile && q.source?.fileName !== targetSourceFile) {
      return false;
    }

    if (effectiveFilters.length > 0) {
      const classification = classifyQuestionForReview(q);
      for (const filterKey of effectiveFilters) {
        if (!matchesFilterKey(classification, filterKey)) {
          return false;
        }
      }
    }

    if (hasSearch) {
      if (!matchesSearchQuery(q, rawQuery, normQuery, parsedNumber)) {
        return false;
      }
    }

    return true;
  });
}
