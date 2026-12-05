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
import {
  buildDuplicateFlags,
  getOccurrenceId,
  getUserDecision,
  getValidationStatus,
} from "./occurrence-utils";
import { classifyQuestionForReview } from "./review-classifier";
import { generateStableId, normalizeForComparison } from "./text-utils";

const VALIDATOR_MANAGED_CODES = new Set<ImportValidationIssueCode>([
  "EMPTY_PROMPT",
  "PROMPT_TOO_LONG",
  "TOO_FEW_OPTIONS",
  "TOO_MANY_OPTIONS",
  "NO_CORRECT_ANSWER",
  "DUPLICATE_OPTIONS",
  "EMPTY_FLASHCARD_BACK",
  "DUPLICATE_QUESTION_IN_BATCH",
  "SUSPECTED_MISSING_IMAGE",
  "BROKEN_OPTION_IMAGE",
  "EMPTY_ACCEPTED_ANSWER",
  "EMPTY_TAG_SLUG",
  "TAG_TOO_LONG",
  "TOO_MANY_MEDIA",
]);

function slugifyTagCandidate(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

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
    Boolean(question.promptImageUrl?.trim()) ||
    Boolean(question.audioMediaId) ||
    Boolean(question.audioUrl?.trim()) ||
    Boolean(question.diagramId);

  if (!trimmedPrompt && !hasValidPromptImage) {
    newIssues.push({
      id: generateStableId(),
      code: "EMPTY_PROMPT",
      severity: "error",
      questionIndex: index,
      message: `Question #${index + 1} has an empty prompt.`,
    });
  } else if (question.prompt.length > 10_000) {
    newIssues.push({
      id: generateStableId(),
      code: "PROMPT_TOO_LONG",
      severity: "error",
      questionIndex: index,
      message: `Question #${index + 1} prompt exceeds 10,000 characters.`,
    });
  }

  const validPromptMediaCount = (question.promptMedia ?? []).filter(
    (m) => m.status !== "broken",
  ).length;
  const validExplMediaCount = (question.explanationMedia ?? []).filter(
    (m) => m.status !== "broken",
  ).length;
  if (validPromptMediaCount + validExplMediaCount > 20) {
    newIssues.push({
      id: generateStableId(),
      code: "TOO_MANY_MEDIA",
      severity: "error",
      questionIndex: index,
      message: `Question #${index + 1} exceeds 20 media attachments.`,
    });
  }

  const isChoice =
    question.questionType === "single_choice" ||
    question.questionType === "multiple_choice" ||
    question.questionType === "true_false" ||
    question.questionType === "image_choice";

  if (isChoice) {
    if (question.options.length > 10) {
      newIssues.push({
        id: generateStableId(),
        code: "TOO_MANY_OPTIONS",
        severity: "error",
        questionIndex: index,
        message: `Question #${index + 1} has more than 10 options (${question.options.length} found).`,
      });
    }

    question.options.forEach((opt, optIdx) => {
      const hasValidOptMedia =
        Boolean(opt.imageUrl?.trim()) ||
        Boolean(opt.mediaId) ||
        Boolean(opt.media?.some((m) => m.status !== "broken"));
      const hasOnlyBrokenMedia =
        !opt.content.trim() &&
        !opt.imageUrl?.trim() &&
        !opt.mediaId &&
        Boolean(opt.media?.some((m) => m.status === "broken"));
      if (hasOnlyBrokenMedia && !hasValidOptMedia) {
        newIssues.push({
          id: generateStableId(),
          code: "BROKEN_OPTION_IMAGE",
          severity: "error",
          questionIndex: index,
          optionIndex: optIdx,
          message: `Option ${opt.label} references only broken image media with no text.`,
        });
      }
    });

    const nonEmptyOptions = question.options.filter(
      (opt) =>
        opt.content.trim().length > 0 ||
        Boolean(opt.imageUrl?.trim()) ||
        Boolean(opt.mediaId) ||
        Boolean(opt.media?.some((m) => m.status !== "broken")),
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
    const hasBlankAccepted =
      question.acceptedAnswers?.some((a) => a.answerText.trim().length === 0) ??
      false;
    if (hasBlankAccepted) {
      newIssues.push({
        id: generateStableId(),
        code: "EMPTY_ACCEPTED_ANSWER",
        severity: "warning",
        questionIndex: index,
        message: `Question #${index + 1} contains blank accepted answer entries.`,
      });
    }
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

  for (const tag of question.tags ?? []) {
    const trimmedTag = tag.trim();
    if (!trimmedTag) continue;
    if (trimmedTag.length > 50) {
      newIssues.push({
        id: generateStableId(),
        code: "TAG_TOO_LONG",
        severity: "warning",
        questionIndex: index,
        message: `Tag exceeds 50 characters (${trimmedTag.length}) and will be truncated on commit.`,
      });
    } else if (!slugifyTagCandidate(trimmedTag)) {
      newIssues.push({
        id: generateStableId(),
        code: "EMPTY_TAG_SLUG",
        severity: "warning",
        questionIndex: index,
        message: `Tag "${trimmedTag}" has no alphanumeric slug characters; deterministic fallback slug will be used.`,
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

  const alignedPreserved = preservedIssues.map((issue) => ({
    ...issue,
    questionIndex: index,
  }));

  const finalIssues = [...alignedPreserved, ...newIssues];
  const occurrenceId = getOccurrenceId(question);
  const decision = getUserDecision(question);
  const validationStatus = getValidationStatus({ issues: finalIssues });
  const duplicateFlags = question.duplicateFlags ?? buildDuplicateFlags(question.duplicateMeta);

  return {
    ...question,
    tempId: question.tempId || occurrenceId,
    occurrenceId,
    occurrenceIndex: question.occurrenceIndex ?? index,
    index,
    isDuplicate,
    validationStatus,
    userDecision: decision,
    excluded: decision.action === "exclude",
    duplicateFlags,
    suspectedMissingImage,
    suspectedMissingImageReason,
    issues: finalIssues,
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
    const occurrenceId = getOccurrenceId(q);
    const fingerprint = computeQuestionDuplicateFingerprint({
      tempId: q.tempId,
      occurrenceId,
      questionType: q.questionType,
      prompt: q.prompt,
      promptImageUrl: q.promptImageUrl,
      promptMedia: q.promptMedia,
      backText: q.backText,
      backImageUrl: q.backImageUrl,
      explanation: q.explanation,
      explanationMedia: q.explanationMedia,
      hint: q.hint,
      audioUrl: q.audioUrl,
      audioMediaId: q.audioMediaId,
      passageId: q.passageId,
      diagramId: q.diagramId,
      typePayload: q.typePayload,
      options: q.options,
      acceptedAnswers: q.acceptedAnswers,
    });

    let isDuplicate = false;
    let duplicateReason: string | undefined;
    let nextDuplicateMeta = q.duplicateMeta;

    if (fingerprint) {
      if (
        existingFingerprintSet.has(fingerprint) ||
        (normPrompt && existingPromptSet.has(normPrompt))
      ) {
        isDuplicate = true;
        duplicateReason = `Question #${i + 1} already exists in this study set.`;
        if (!nextDuplicateMeta) {
          nextDuplicateMeta = {
            kind: "exact_duplicate",
            scope: "existing_bank",
            similarity: 1,
            reason: duplicateReason,
          };
        }
      } else if (seenInBatch.has(fingerprint)) {
        const anchorIdx = seenInBatch.get(fingerprint)!;
        const anchorOccurrenceId = getOccurrenceId(questions[anchorIdx]);
        isDuplicate = true;
        duplicateReason = `Question #${i + 1} duplicates question #${anchorIdx + 1} in this import batch.`;
        if (!nextDuplicateMeta) {
          nextDuplicateMeta = {
            kind: "exact_duplicate",
            scope: "same_file",
            similarity: 1,
            matchedTempId: anchorOccurrenceId,
            matchedOccurrenceId: anchorOccurrenceId,
            matchedQuestionNumber: anchorIdx + 1,
            reason: duplicateReason,
          };
        }
      } else {
        seenInBatch.set(fingerprint, i);
      }
    }

    const enrichedQuestion: ParsedQuestion = {
      ...q,
      tempId: q.tempId || occurrenceId,
      occurrenceId,
      occurrenceIndex: q.occurrenceIndex ?? i,
      duplicateMeta: nextDuplicateMeta,
      duplicateFlags:
        q.duplicateFlags ??
        buildDuplicateFlags(nextDuplicateMeta, [], fingerprint || undefined),
    };

    validatedQuestions.push(
      validateParsedQuestion(enrichedQuestion, i, { isDuplicate, duplicateReason }),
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
  let exactDuplicateCount = 0;
  let missingAnswerCount = 0;
  let conflictCount = 0;
  let hasImagesCount = 0;
  let optionImagesCount = 0;
  let explanationImagesCount = 0;
  let mediaIssueCount = 0;
  let nearDuplicateCount = 0;
  let sameTextDiffImageCount = 0;
  let formatErrorCount = 0;
  let keptCount = 0;
  let excludedCount = 0;
  let mergedCount = 0;
  let pendingCorrectionCount = 0;

  for (const q of questions) {
    const decision = getUserDecision(q);
    if (decision.action === "exclude") {
      excludedCount += 1;
      continue;
    }
    if (decision.action === "merge_into") {
      mergedCount += 1;
    } else {
      keptCount += 1;
    }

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
      if (decision.action !== "merge_into") {
        pendingCorrectionCount += 1;
      }
    } else {
      validCount += 1;
    }
    if (hasWarning) warningCount += 1;
    if (q.isDuplicate) duplicateCount += 1;
    if (reviewClass.isExactDuplicate) exactDuplicateCount += 1;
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
    exactDuplicateCount,
    missingAnswerCount,
    conflictCount,
    hasImagesCount,
    optionImagesCount,
    explanationImagesCount,
    mediaIssueCount,
    nearDuplicateCount,
    sameTextDiffImageCount,
    formatErrorCount,
    keptCount,
    excludedCount,
    mergedCount,
    pendingCorrectionCount,
  };
}
