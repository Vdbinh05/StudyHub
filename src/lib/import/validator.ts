import type {
  ImportPreviewSummary,
  ImportValidationIssue,
  ImportValidationIssueCode,
  ParsedQuestion,
} from "@/types/import";
import {
  computeImageAwareFingerprint,
  type FingerprintQuestionLike,
} from "./duplicate-detector";
import { detectSuspectedMissingImage } from "./media-diagnostics";
import { classifyQuestionForReview } from "./review-classifier";
import { generateStableId, normalizeForComparison } from "./text-utils";

const VALIDATOR_MANAGED_CODES = new Set<ImportValidationIssueCode>([
  "EMPTY_PROMPT",
  "TOO_FEW_OPTIONS",
  "NO_CORRECT_ANSWER",
  "DUPLICATE_OPTIONS",
  "EMPTY_FLASHCARD_BACK",
  "DUPLICATE_QUESTION_IN_BATCH",
  "SUSPECTED_MISSING_IMAGE",
]);

/**
 * Deterministically validate a single ParsedQuestion.
 * Idempotent: clears previously generated validator-managed issues and re-evaluates
 * while preserving parser-emitted diagnostic issues (e.g. ANSWER_SIGNAL_CONFLICT,
 * BROKEN_OR_MISSING_IMAGE, AMBIGUOUS_MEDIA_MAPPING, SAME_TEXT_DIFFERENT_IMAGE,
 * NEAR_DUPLICATE_QUESTION), and re-evaluates `detectSuspectedMissingImage`.
 */
export function validateParsedQuestion(
  question: ParsedQuestion,
  index: number,
  options?: { isDuplicate?: boolean; duplicateReason?: string },
): ParsedQuestion {
  const existingSuspectedIssue = question.issues.find(
    (issue) => issue.code === "SUSPECTED_MISSING_IMAGE",
  );
  const existingDuplicateIssue = question.issues.find(
    (issue) => issue.code === "DUPLICATE_QUESTION_IN_BATCH",
  );

  const preservedIssues = question.issues.filter(
    (issue) => !VALIDATOR_MANAGED_CODES.has(issue.code),
  );
  const newIssues: ImportValidationIssue[] = [];

  const trimmedPrompt = question.prompt.trim();
  const hasValidPromptImage =
    Boolean(question.promptMedia?.some((m) => m.status !== "broken")) ||
    Boolean(question.promptImageUrl?.trim());

  if (!trimmedPrompt && !hasValidPromptImage) {
    newIssues.push({
      id: generateStableId(),
      code: "EMPTY_PROMPT",
      severity: "error",
      questionIndex: index,
      message: `Question #${index + 1} has an empty prompt.`,
    });
  }

  const isChoice =
    question.questionType === "single_choice" ||
    question.questionType === "multiple_choice" ||
    question.questionType === "true_false" ||
    question.questionType === "image_choice";

  if (isChoice) {
    const nonEmptyOptions = question.options.filter(
      (opt) =>
        opt.content.trim().length > 0 ||
        Boolean(opt.imageUrl?.trim()) ||
        (opt.media !== undefined && opt.media.length > 0),
    );
    if (nonEmptyOptions.length < 2) {
      newIssues.push({
        id: generateStableId(),
        code: "TOO_FEW_OPTIONS",
        severity: "error",
        questionIndex: index,
        message: `Question #${index + 1} has fewer than 2 non-empty options (${nonEmptyOptions.length} found).`,
      });
    }

    // Detect duplicate options within the same question
    const seenOptionTexts = new Map<string, number>();
    question.options.forEach((opt, optIdx) => {
      const norm = normalizeForComparison(opt.content);
      if (!norm) return;
      if (seenOptionTexts.has(norm)) {
        newIssues.push({
          id: generateStableId(),
          code: "DUPLICATE_OPTIONS",
          severity: "warning",
          questionIndex: index,
          optionIndex: optIdx,
          message: `Option ${opt.label} duplicates option ${question.options[seenOptionTexts.get(norm)!]?.label ?? ""}.`,
        });
      } else {
        seenOptionTexts.set(norm, optIdx);
      }
    });

    const correctCount = question.options.filter((opt) => opt.isCorrect).length;
    if (correctCount === 0) {
      newIssues.push({
        id: generateStableId(),
        code: "NO_CORRECT_ANSWER",
        severity: "error",
        questionIndex: index,
        message: `Question #${index + 1} has no correct answer marked.`,
      });
    }
  } else if (question.questionType === "flashcard") {
    if (!question.backText || question.backText.trim().length === 0) {
      newIssues.push({
        id: generateStableId(),
        code: "EMPTY_FLASHCARD_BACK",
        severity: "error",
        questionIndex: index,
        message: `Flashcard #${index + 1} is missing back/definition text.`,
      });
    }
  } else if (question.questionType === "short_answer") {
    const hasAccepted =
      (question.acceptedAnswers?.some((a) => a.answerText.trim().length > 0) ??
        false) ||
      Boolean(question.backText && question.backText.trim().length > 0);
    if (!hasAccepted) {
      newIssues.push({
        id: generateStableId(),
        code: "NO_CORRECT_ANSWER",
        severity: "error",
        questionIndex: index,
        message: `Short-answer question #${index + 1} has no accepted answer.`,
      });
    }
  }

  const isDuplicate =
    options?.isDuplicate !== undefined
      ? Boolean(options.isDuplicate)
      : Boolean(question.isDuplicate);

  if (isDuplicate) {
    newIssues.push({
      id: existingDuplicateIssue?.id ?? generateStableId(),
      code: "DUPLICATE_QUESTION_IN_BATCH",
      severity: "warning",
      questionIndex: index,
      message:
        options?.duplicateReason ??
        question.duplicateMeta?.reason ??
        existingDuplicateIssue?.message ??
        `Question #${index + 1} duplicates an earlier question.`,
    });
  }

  // Re-evaluate suspected missing image so attaching an image or dismissing clears the warning
  const missingImgCheck = detectSuspectedMissingImage(question);
  const suspectedMissingImage = missingImgCheck.suspected;
  const suspectedMissingImageReason = missingImgCheck.suspected
    ? (missingImgCheck.reason ?? question.suspectedMissingImageReason)
    : undefined;

  if (missingImgCheck.suspected) {
    newIssues.push({
      id: existingSuspectedIssue?.id ?? generateStableId(),
      code: "SUSPECTED_MISSING_IMAGE",
      severity: "warning",
      questionIndex: index,
      message:
        existingSuspectedIssue?.message ??
        missingImgCheck.reason ??
        `Question #${index + 1} references visual content without an attached image.`,
    });
  }

  // Ensure questionIndex is aligned on all preserved issues
  const alignedPreserved = preservedIssues.map((issue) => ({
    ...issue,
    questionIndex: index,
  }));

  return {
    ...question,
    index,
    isDuplicate,
    suspectedMissingImage,
    suspectedMissingImageReason,
    issues: [...alignedPreserved, ...newIssues],
  };
}

export interface ValidateBatchOptions {
  /** Legacy plain prompts already existing in the target Study Set */
  existingPrompts?: readonly string[];
  /** Full duplicate fingerprints (`computeQuestionDuplicateFingerprint`) already in target Study Set */
  existingFingerprints?: readonly string[];
  globalIssues?: readonly ImportValidationIssue[];
}

export interface ValidateBatchResult {
  questions: ParsedQuestion[];
  issues: ImportValidationIssue[];
  summary: ImportPreviewSummary;
  detectedChapters: string[];
}

/**
 * Compute a deterministic image-aware duplicate fingerprint for a question using:
 *   normalizedPrompt + mediaHashes + normalizedSortedOptions + normalizedSortedCorrectAnswers
 * (or normalizedPrompt + mediaHashes + normalizedAcceptedAnswers/backText for flashcards & short answer).
 *
 * Prefers `contentHash` (`m.contentHash ?? ... -> m.fileName ?? m.rId`) and returns
 * a valid image-based fingerprint even when `normPrompt === ""` and media exists.
 */
export function computeQuestionDuplicateFingerprint(
  input: FingerprintQuestionLike,
): string {
  return computeImageAwareFingerprint(input);
}

/**
 * Validate an entire parsed question batch deterministically:
 * - Preserves original question order
 * - Detects genuine duplicates (prompt + options + correct answer + media) within batch
 *   AND against existing study set fingerprints/prompts
 * - Computes accurate summary counters
 */
export function validateImportBatch(
  questions: readonly ParsedQuestion[],
  options: ValidateBatchOptions = {},
): ValidateBatchResult {
  const existingPromptSet = new Set<string>();
  if (options.existingPrompts) {
    for (const p of options.existingPrompts) {
      const norm = normalizeForComparison(p);
      if (norm) existingPromptSet.add(norm);
    }
  }

  const existingFingerprintSet = new Set<string>();
  if (options.existingFingerprints) {
    for (const fp of options.existingFingerprints) {
      if (fp) existingFingerprintSet.add(fp);
    }
  }

  const seenInBatch = new Map<string, number>();
  const validatedQuestions: ParsedQuestion[] = [];
  const chaptersSet = new Set<string>();

  for (let i = 0; i < questions.length; i += 1) {
    const q = questions[i];
    if (q.chapter && q.chapter.trim()) {
      chaptersSet.add(q.chapter.trim());
    }

    const normPrompt = normalizeForComparison(q.prompt);
    const fingerprint = computeQuestionDuplicateFingerprint({
      prompt: q.prompt,
      promptImageUrl: q.promptImageUrl,
      promptMedia: q.promptMedia,
      backText: q.backText,
      backImageUrl: q.backImageUrl,
      explanationMedia: q.explanationMedia,
      options: q.options,
      acceptedAnswers: q.acceptedAnswers,
    });

    let isDuplicate = false;
    let duplicateReason: string | undefined;

    if (fingerprint) {
      if (
        existingFingerprintSet.has(fingerprint) ||
        (normPrompt && existingPromptSet.has(normPrompt))
      ) {
        isDuplicate = true;
        duplicateReason = `Question #${i + 1} already exists in this study set.`;
      } else if (seenInBatch.has(fingerprint)) {
        isDuplicate = true;
        duplicateReason = `Question #${i + 1} duplicates question #${seenInBatch.get(fingerprint)! + 1} in this import batch.`;
      } else {
        seenInBatch.set(fingerprint, i);
      }
    }

    validatedQuestions.push(
      validateParsedQuestion(q, i, { isDuplicate, duplicateReason }),
    );
  }

  const summary = computeImportSummary(validatedQuestions);
  const allIssues: ImportValidationIssue[] = [
    ...(options.globalIssues ?? []),
    ...validatedQuestions.flatMap((q) => q.issues),
  ];

  return {
    questions: validatedQuestions,
    issues: allIssues,
    summary,
    detectedChapters: Array.from(chaptersSet),
  };
}

/**
 * Compute deterministic summary metrics for Step 4 Preview & ImportJob diagnostics.
 */
export function computeImportSummary(
  questions: readonly ParsedQuestion[],
): ImportPreviewSummary {
  let validCount = 0;
  let warningCount = 0;
  let errorCount = 0;
  let duplicateCount = 0;
  let missingAnswerCount = 0;
  let conflictCount = 0;
  let hasImagesCount = 0;
  let optionImagesCount = 0;
  let explanationImagesCount = 0;
  let mediaIssueCount = 0;
  let nearDuplicateCount = 0;
  let sameTextDiffImageCount = 0;
  let formatErrorCount = 0;

  for (const q of questions) {
    if (q.excluded) continue;

    const hasError = q.issues.some((i) => i.severity === "error");
    const hasWarning = q.issues.some((i) => i.severity === "warning");
    const hasConflict = q.issues.some(
      (i) =>
        i.code === "ANSWER_SIGNAL_CONFLICT" ||
        i.code === "AMBIGUOUS_ANSWER_KEY_MAPPING",
    );

    const reviewClass = classifyQuestionForReview(q);

    if (hasError) {
      errorCount += 1;
    } else {
      validCount += 1;
    }
    if (hasWarning) warningCount += 1;
    if (q.isDuplicate) duplicateCount += 1;
    if (reviewClass.isMissingAnswer) missingAnswerCount += 1;
    if (hasConflict) conflictCount += 1;

    if (reviewClass.hasImages) hasImagesCount += 1;
    if (reviewClass.hasOptionImages) optionImagesCount += 1;
    if (reviewClass.hasExplanationImages) explanationImagesCount += 1;
    if (reviewClass.hasMediaIssues) mediaIssueCount += 1;
    if (reviewClass.hasFormatError) formatErrorCount += 1;

    if (
      q.duplicateMeta?.kind === "near_duplicate" ||
      q.issues.some((i) => i.code === "NEAR_DUPLICATE_QUESTION")
    ) {
      nearDuplicateCount += 1;
    }
    if (
      q.duplicateMeta?.kind === "same_text_different_image" ||
      q.issues.some((i) => i.code === "SAME_TEXT_DIFFERENT_IMAGE")
    ) {
      sameTextDiffImageCount += 1;
    }
  }

  return {
    totalDetected: questions.length,
    validCount,
    warningCount,
    errorCount,
    duplicateCount,
    missingAnswerCount,
    conflictCount,
    hasImagesCount,
    optionImagesCount,
    explanationImagesCount,
    mediaIssueCount,
    nearDuplicateCount,
    sameTextDiffImageCount,
    formatErrorCount,
  };
}
