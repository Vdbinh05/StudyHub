/**
 * Browser-safe lightweight re-exports for Client Components (ImportWizard & Web Workers).
 * Intentionally excludes jszip, exceljs, fast-xml-parser, pdfjs-dist, and papaparse so the
 * client bundle stays lean.
 */
export { chunkArray } from "./text-utils";
export {
  computeImportSummary,
  computeQuestionDuplicateFingerprint,
  validateImportBatch,
  validateParsedQuestion,
  type ValidateBatchOptions,
  type ValidateBatchResult,
} from "./validator";
export {
  computeImageAwareFingerprint,
  computeTextOnlyFingerprint,
  computeTokenShingleSimilarity,
  detectBatchDuplicates,
  extractMediaHashSignature,
  normalizePromptForSimilarity,
  type DuplicateDetectionOptions,
  type DuplicateDetectionOutput,
  type DuplicateGroup,
  type DuplicateGroupItem,
  type ExistingQuestionSummary,
  type FingerprintMediaLike,
  type FingerprintOptionLike,
  type FingerprintQuestionLike,
} from "./duplicate-detector";
export {
  classifyQuestionForReview,
  computeSmartReviewCounts,
  filterReviewQuestions,
  type QuestionReviewClassification,
  type ReviewFilterOptions,
} from "./review-classifier";
export {
  countQuestionValidImages,
  detectSuspectedMissingImage,
  hasQuestionMediaIssues,
  type QuestionImageCounts,
  type SuspectedMissingImageResult,
} from "./media-diagnostics";
export {
  buildDuplicateFlags,
  createEmptySessionAccounting,
  createOccurrenceId,
  extractRetainedTempPaths,
  getOccurrenceId,
  getUserDecision,
  getValidationStatus,
  isAccountingBalanced,
  sanitizeDiagnosticErrorCode,
  summarizeOutcomesAccounting,
  toCommitQuestionPayload,
  truncatePromptSnippet,
  withUserDecision,
} from "./occurrence-utils";
export {
  buildLosslessCommitChunks,
  buildVercelSafeCommitChunks,
  estimateCommitPayloadBytes,
  estimateQuestionPayloadBytes,
  MAX_COMMIT_QUESTIONS_PER_CHUNK,
  VERCEL_SAFE_COMMIT_CHUNK_BYTES,
  type LosslessCommitChunk,
} from "./commit-chunker";
