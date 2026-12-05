import type {
  AnswerMatchMode,
  DifficultyLevel,
  ImportJobStatus,
  QuestionType,
} from "./domain";

/**
 * Deterministic Multi-Format Import & Export types for StudyHub V1.0.
 * Strictly aligned with `docs/IMPORT_FORMATS.md` & `docs/DATABASE.md` (`import_jobs`).
 * Zero AI heuristics: every detected answer carries an explicit audit trail.
 */

export type ImportFormat =
  | "eduquiz_txt"
  | "word_answer_key"
  | "docx_ooxml"
  | "docx_multimedia"
  | "xlsx_wayground"
  | "xlsx_generic"
  | "quizlet_tsv"
  | "csv"
  | "json"
  | "txt_generic"
  | "pdf_text";

export type ImportFormatGroup =
  | "word"
  | "excel"
  | "pdf"
  | "csv"
  | "tsv"
  | "txt"
  | "json";

export type DuplicateMatchKind =
  | "none"
  | "exact_duplicate"
  | "same_text_different_image"
  | "near_duplicate";

export type NearDuplicateSubReason =
  | "reordered_options"
  | "different_correct_answer"
  | "similar_text";

export type DuplicateScope = "same_file" | "cross_file" | "existing_bank";

export type DuplicatePolicy = "keep_both" | "skip" | "replace";

export type ImportValidationStatus = "valid" | "warning" | "error";

export type QuestionUserDecisionAction = "keep" | "exclude" | "merge_into";

export type QuestionExclusionReason =
  | "manual"
  | "duplicate_skip"
  | "invalid_skip";

export type QuestionUserDecision =
  | { action: "keep" }
  | { action: "exclude"; reason?: QuestionExclusionReason }
  | {
      action: "merge_into";
      targetQuestionId?: string;
      targetOccurrenceId?: string;
    };

export type OccurrencePersistenceResult =
  | "persisted"
  | "excluded"
  | "consolidated"
  | "pending_correction"
  | "failed";

export interface QuestionSourceTracking {
  batchId?: string;
  fileId?: string;
  fileName: string;
  fileIndex?: number;
  sourceFormat?: ImportFormat;
  questionIndexInFile: number;
  rowNumber?: number | null;
  sheetName?: string | null;
  pageNumber?: number | null;
  importedAt?: string;
}

export interface QuestionDuplicateMeta {
  kind: DuplicateMatchKind;
  subReason?: NearDuplicateSubReason;
  scope?: DuplicateScope;
  groupId?: string;
  similarity?: number;
  matchedTempId?: string;
  matchedOccurrenceId?: string;
  matchedExistingQuestionId?: string;
  matchedFileName?: string;
  matchedQuestionNumber?: number;
  matchedPromptPreview?: string;
  reason?: string;
}

export interface QuestionDuplicateFlags {
  isExactDuplicateInBatch: boolean;
  isExactDuplicateInSet: boolean;
  isNearDuplicate: boolean;
  isSameTextDifferentImage: boolean;
  fingerprint?: string;
  matches: QuestionDuplicateMeta[];
}

export type SmartReviewFilterKey =
  | "all"
  | "has_images"
  | "has_option_images"
  | "has_explanation_images"
  | "media_issues"
  | "duplicates"
  | "exact_duplicates"
  | "missing_answer"
  | "format_errors"
  | "excluded"
  | "merged"
  | "ready";

export interface SmartReviewCounts {
  total: number;
  selectedCount: number;
  keptCount: number;
  excludedCount: number;
  mergedCount: number;
  pendingCorrectionCount: number;
  hasImages: number;
  hasOptionImages: number;
  hasExplanationImages: number;
  mediaIssues: number;
  duplicates: number;
  exactDuplicates: number;
  nearDuplicates: number;
  sameTextDifferentImage: number;
  existingBankDuplicates: number;
  missingAnswer: number;
  formatErrors: number;
  ready: number;
  bySourceFile: Record<string, number>;
}

export type BatchFileStatus =
  | "queued"
  | "validating"
  | "uploading"
  | "parsing"
  | "done"
  | "error"
  | "duplicate_file"
  | "cancelled";

export interface BatchFileItem {
  id: string;
  file: File;
  name: string;
  sizeBytes: number;
  formatGroup: ImportFormatGroup | null;
  contentHash?: string;
  status: BatchFileStatus;
  progress: number;
  stageLabel?: string;
  errorCode?: string;
  errorMessage?: string;
  questionCount: number;
  imageCount: number;
  warningCount: number;
  errorCount: number;
  sheetNames?: string[];
  selectedSheet?: string;
  detectedFormat?: ImportFormat;
}

export type AnswerDetectionSource =
  | "asterisk_prefix"
  | "inline_answer_key"
  | "end_answer_key"
  | "docx_bold"
  | "docx_highlight"
  | "docx_font_color"
  | "docx_underline"
  | "column_mapping"
  | "json_explicit"
  | "manual"
  | "none";

export type AnswerRuleMode =
  | "auto"
  | "asterisk_prefix"
  | "inline_answer_key"
  | "end_answer_key"
  | "docx_bold"
  | "docx_highlight"
  | "docx_font_color"
  | "docx_underline";

export interface AnswerRule {
  mode: AnswerRuleMode;
  enabledSignals?: Exclude<AnswerRuleMode, "auto">[];
  priorityOrder?: Exclude<AnswerRuleMode, "auto">[];
  targetFontColors?: string[];
  targetHighlightColors?: string[];
}

export type ImportIssueSeverity = "error" | "warning" | "info";

export type ImportValidationIssueCode =
  | "EMPTY_PROMPT"
  | "TOO_FEW_OPTIONS"
  | "NO_CORRECT_ANSWER"
  | "DUPLICATE_OPTIONS"
  | "ANSWER_SIGNAL_CONFLICT"
  | "AMBIGUOUS_ANSWER_KEY_MAPPING"
  | "AMBIGUOUS_MEDIA_MAPPING"
  | "SCANNED_PDF_DETECTED"
  | "MEDIA_PREVIEW_BUDGET_EXCEEDED"
  | "EMPTY_FLASHCARD_BACK"
  | "DUPLICATE_QUESTION_IN_BATCH"
  | "INVALID_CORRECT_ANSWER"
  | "EMBEDDED_IMAGE_SKIPPED"
  | "UNPARSED_BLOCK"
  | "INVALID_FORMAT"
  | "BROKEN_OR_MISSING_IMAGE"
  | "BROKEN_OPTION_IMAGE"
  | "SUSPECTED_MISSING_IMAGE"
  | "NEAR_DUPLICATE_QUESTION"
  | "SAME_TEXT_DIFFERENT_IMAGE"
  | "LEGACY_DOC_UNSUPPORTED"
  | "EMPTY_ACCEPTED_ANSWER"
  | "EMPTY_TAG_SLUG"
  | "TAG_TOO_LONG"
  | "PROMPT_TOO_LONG"
  | "TOO_MANY_OPTIONS"
  | "TOO_MANY_MEDIA";

export interface ParsedMediaAttachment {
  /** Deterministic temporary attachment ID for preview UI editing & reassignment */
  id: string;
  /** Source relationship / extraction key (e.g. DOCX rId or PDF object ID) */
  rId: string;
  fileName: string;
  mimeType: string;
  ext: string;
  byteLength: number;
  /** Logical temporary preview path (e.g. `/docx-media/diagram1.png`) */
  previewPath: string;
  /**
   * Transient safe raster `data:image/...;base64,...` URL for Step 4/5 preview & upload on commit.
   * NEVER persisted raw into `questions` or `question_options` DB columns!
   */
  dataUrl?: string;
  /**
   * Temporary private `study-temp/{userId}/import-media/{sha256}.{ext}` storage path used when
   * extracted DOCX media exceeds the Vercel Hobby inline preview budget (> 1.5 MB).
   */
  tempStoragePath?: string;
  /** Whether the image was strictly inline (`wp:inline`) or floating (`wp:anchor`) */
  anchorType: "inline" | "floating";
  /** True when layout placement is uncertain (e.g. floating anchor) and needs user review */
  ambiguous?: boolean;
  /** Optional accessibility alt text extracted from Word docPr / caption */
  alt?: string;
  contentHash?: string;
  previewUrl?: string;
  thumbUrl?: string;
  width?: number | null;
  height?: number | null;
  status?: "valid" | "broken";
  errorReason?: string;
  sourceAnchor?: {
    sheetName?: string;
    row?: number;
    col?: number;
    cellRef?: string;
    pageNumber?: number;
  };
}

export interface ImportValidationIssue {
  id: string;
  code: ImportValidationIssueCode;
  severity: ImportIssueSeverity;
  questionIndex?: number;
  optionIndex?: number;
  message: string;
  details?: string;
}

export interface OptionFormattingMeta {
  bold?: boolean;
  underline?: boolean;
  highlight?: string | null;
  shading?: string | null;
  fontColor?: string | null;
}

export interface ParsedOption {
  /** Temporary stable UUID generated during parse for UI editing & preview */
  id: string;
  label: string;
  content: string;
  contentRich?: Record<string, unknown> | null;
  isCorrect: boolean;
  imageUrl?: string | null;
  mediaId?: string | null;
  imageAlt?: string | null;
  /** V3 extracted multimedia attachments belonging to this option */
  media?: ParsedMediaAttachment[];
  detectedBy: AnswerDetectionSource[];
  formatting?: OptionFormattingMeta;
}

export interface ParsedAcceptedAnswer {
  answerText: string;
  matchMode: AnswerMatchMode;
}

export interface ParsedQuestion {
  tempId: string;
  /**
   * Immutable per-occurrence UUID assigned once at parse time, strictly independent
   * of prompt text, options, or media hashes. Equal to `tempId`.
   */
  occurrenceId?: string;
  /** 0-based order of the detected occurrence within the import session */
  occurrenceIndex?: number;
  index: number;
  chapter?: string | null;
  chapterIndex?: number;
  localQuestionNumber?: number | null;
  questionType: QuestionType;
  prompt: string;
  promptRich?: Record<string, unknown> | null;
  promptImageUrl?: string | null;
  /** V3 extracted multimedia attachments (supports multiple images per question) */
  promptMedia?: ParsedMediaAttachment[];
  /** True when floating/uncertain media placement needs manual user confirmation */
  ambiguousMedia?: boolean;
  backText?: string | null;
  backRich?: Record<string, unknown> | null;
  backImageUrl?: string | null;
  explanation?: string | null;
  explanationRich?: Record<string, unknown> | null;
  /** V32-053 explanation multimedia attachments */
  explanationMedia?: ParsedMediaAttachment[];
  hint?: string | null;
  hintRich?: Record<string, unknown> | null;
  audioMediaId?: string | null;
  audioUrl?: string | null;
  audioTranscript?: string | null;
  passageId?: string | null;
  diagramId?: string | null;
  typePayload?: Record<string, unknown> | null;
  sourceMetadata?: Record<string, unknown>;
  difficulty: DifficultyLevel;
  tags: string[];
  options: ParsedOption[];
  acceptedAnswers?: ParsedAcceptedAnswer[];
  detectedBy: AnswerDetectionSource[];
  rawSource?: string;
  isDuplicate?: boolean;
  excluded?: boolean;
  issues: ImportValidationIssue[];
  source?: QuestionSourceTracking;
  duplicateMeta?: QuestionDuplicateMeta;
  /** Advisory duplicate classification; never silently excludes or merges occurrences */
  duplicateFlags?: QuestionDuplicateFlags;
  /** Derived validation tier from blocking/warning issues */
  validationStatus?: ImportValidationStatus;
  /** Authoritative user decision for commit; defaults to `{ action: "keep" }` */
  userDecision?: QuestionUserDecision;
  /** Authoritative commit outcome returned by server ledger */
  persistenceResult?: OccurrencePersistenceResult;
  committedQuestionId?: string | null;
  mergedIntoQuestionId?: string | null;
  commitErrorCode?: string | null;
  brokenMedia?: ParsedMediaAttachment[];
  suspectedMissingImage?: boolean;
  suspectedMissingImageReason?: string;
  mediaReviewDismissed?: boolean;
}

export interface ColumnMapping {
  prompt: string | null;
  questionType?: string | null;
  chapter?: string | null;
  optionA?: string | null;
  optionB?: string | null;
  optionC?: string | null;
  optionD?: string | null;
  optionE?: string | null;
  optionF?: string | null;
  optionG?: string | null;
  optionH?: string | null;
  optionI?: string | null;
  optionJ?: string | null;
  optionsColumn?: string | null;
  correctAnswer: string | null;
  backText?: string | null;
  explanation?: string | null;
  hint?: string | null;
  tags?: string | null;
  difficulty?: string | null;
}

export interface ImportPreviewSummary {
  totalDetected: number;
  validCount: number;
  warningCount: number;
  errorCount: number;
  duplicateCount: number;
  missingAnswerCount: number;
  conflictCount: number;
  hasImagesCount?: number;
  optionImagesCount?: number;
  explanationImagesCount?: number;
  mediaIssueCount?: number;
  exactDuplicateCount?: number;
  nearDuplicateCount?: number;
  sameTextDiffImageCount?: number;
  formatErrorCount?: number;
  keptCount?: number;
  excludedCount?: number;
  mergedCount?: number;
  pendingCorrectionCount?: number;
}

export interface ImportPreviewResult {
  format: ImportFormat;
  importSessionId?: string;
  fileName?: string;
  fileSizeBytes?: number;
  sheetNames?: string[];
  selectedSheet?: string;
  headerRowCount?: 1 | 2;
  detectedColumns?: string[];
  sampleRows?: string[][];
  suggestedMapping?: ColumnMapping;
  /** True when a PDF has no selectable text layer (scanned/image-only PDF) */
  isScannedPdf?: boolean;
  pdfPageCount?: number;
  pdfExtractedPages?: number;
  questions: ParsedQuestion[];
  issues: ImportValidationIssue[];
  summary: ImportPreviewSummary;
  ruleUsed: AnswerRule;
}

export interface ImportOptions {
  formatOverride?: ImportFormat;
  sheetName?: string;
  hasHeaderRow?: boolean;
  headerRowCount?: 1 | 2;
  answerRule?: AnswerRule;
  columnMapping?: ColumnMapping;
  csvDelimiter?: string;
  termDelimiter?: string;
  cardDelimiter?: string;
  /** Optional PDF page range selector, e.g. "1-5, 8" */
  pdfPageRange?: string;
  /** Optional deterministic two-column PDF reading order toggle */
  pdfTwoColumn?: boolean;
  /** Preserve safe raster preview data URLs for V3 multimedia import review */
  preserveMediaPreviews?: boolean;
  defaultQuestionType?: QuestionType;
  defaultChapter?: string;
  defaultTags?: string[];
  mode?: "append" | "replace";
  skipInvalidRows?: boolean;
  skipExistingDuplicateCheck?: boolean;
  batchId?: string;
  importSessionId?: string;
}

export interface ImportJob {
  id: string;
  user_id: string;
  study_set_id: string | null;
  source_format: ImportFormat;
  file_name: string;
  file_size_bytes: number;
  status: ImportJobStatus;
  total_detected: number;
  valid_count: number;
  warning_count: number;
  error_count: number;
  imported_count: number;
  answer_rule: AnswerRule | Record<string, unknown>;
  diagnostics: ImportValidationIssue[];
  created_at: string;
  completed_at: string | null;
}

export interface ExportOptions {
  format: "json" | "csv" | "xlsx";
  includeExplanations?: boolean;
  includeTags?: boolean;
  includeDifficulty?: boolean;
  includeChapters?: boolean;
}

export type UnimportedReasonKind =
  | "manual_excluded"
  | "duplicate_policy_skip"
  | "missing_correct_answer"
  | "validation_error"
  | "media_upload_failed"
  | "merge_target_unavailable"
  | "db_write_error";

export type SessionAccountingScope = "session" | "chunk_fallback";

export interface OccurrenceCommitOutcome {
  occurrenceId: string;
  occurrenceIndex?: number;
  /** 1-based source index in the imported file / batch */
  sourceIndex?: number;
  sourceFileName?: string;
  promptSnippet?: string;
  persistenceResult: OccurrencePersistenceResult;
  committedQuestionId?: string | null;
  mergedIntoQuestionId?: string | null;
  errorCode?: string | null;
  reasonKind?: UnimportedReasonKind;
  reasonDetail?: string;
  duplicateOfSourceIndex?: number;
  duplicateOfQuestionId?: string;
  duplicateOfPromptSnippet?: string;
  replayed?: boolean;
}

/**
 * Lossless accounting summary invariant:
 * `detected === persisted + excluded + consolidated + pendingCorrection + failed`
 */
export interface ImportSessionAccounting {
  detected: number;
  persisted: number;
  excluded: number;
  consolidated: number;
  pendingCorrection: number;
  failed: number;
}

export interface ImportDbReconciliation {
  importSessionId: string;
  initialStudySetCount: number;
  deletedExistingRecords: number;
  expectedNewRecords: number;
  actualCommittedNewRecords: number;
  updatedExistingRecords: number;
  finalVisibleStudySetCount: number;
  dbQuestionCount: number;
  countTriggerSynced: boolean;
  isReconciled: boolean;
  isBalanced?: boolean;
}

export type ImportDiagnosticStage =
  | "parse"
  | "dup_check"
  | "validate"
  | "chunk"
  | "media_upload"
  | "commit_rpc"
  | "reconcile"
  | "cleanup";

export interface ImportDiagnosticEntry {
  stage: ImportDiagnosticStage;
  chunkIndex?: number;
  occurrenceId?: string;
  occurrenceIndex?: number;
  outcome:
    | OccurrencePersistenceResult
    | "chunk_ok"
    | "chunk_error"
    | "replayed"
    | "warning";
  errorCode: string;
}

export interface DuplicateCheckCandidateItem {
  tempId: string;
  occurrenceId?: string;
  questionType?: QuestionType;
  prompt: string;
  backText?: string | null;
  explanation?: string | null;
  hint?: string | null;
  chapter?: string | null;
  audioUrl?: string | null;
  passageId?: string | null;
  diagramId?: string | null;
  typePayload?: Record<string, unknown> | null;
  options: Array<{
    content: string;
    isCorrect: boolean;
    media?: Array<{
      contentHash?: string | null;
      tempStoragePath?: string | null;
      previewUrl?: string | null;
      url?: string | null;
      dataUrl?: string | null;
      fileName?: string | null;
    }>;
  }>;
  acceptedAnswers?: Array<{ answerText: string }>;
  promptMedia?: Array<{
    contentHash?: string | null;
    tempStoragePath?: string | null;
    previewUrl?: string | null;
    url?: string | null;
    dataUrl?: string | null;
    fileName?: string | null;
  }>;
  explanationMedia?: Array<{
    contentHash?: string | null;
    tempStoragePath?: string | null;
    previewUrl?: string | null;
    url?: string | null;
    dataUrl?: string | null;
    fileName?: string | null;
  }>;
}

export interface DuplicateCheckRequestBody {
  studySetId: string;
  importSessionId?: string;
  chunkIndex?: number;
  totalChunks?: number;
  questions: DuplicateCheckCandidateItem[];
}

export interface DuplicateCheckMatchResult {
  tempId: string;
  occurrenceId?: string;
  existingQuestionId: string;
  existingPromptPreview: string;
  matchKind: "exact_duplicate" | "same_text_different_image" | "near_duplicate";
  similarity: number;
  matchedOccurrenceKey?: string;
  reason?: string;
}

export interface DuplicateCheckResponse {
  studySetId: string;
  existingCount: number;
  scannedCount?: number;
  truncated?: boolean;
  exactMatches: DuplicateCheckMatchResult[];
  nearMatches: DuplicateCheckMatchResult[];
  matches?: DuplicateCheckMatchResult[];
}

export interface ImportCommitBatchFileMeta {
  fileName: string;
  sourceFormat: ImportFormat;
  fileSizeBytes: number;
  questionCount: number;
  warningCount: number;
  errorCount: number;
}

export interface ImportCommitQuestionItem {
  tempId?: string;
  occurrenceId: string;
  occurrenceIndex?: number;
  isStub?: boolean;
  promptSnippet?: string;
  stubIssueCodes?: ImportValidationIssueCode[];
  stubReasonDetail?: string;
  retainedTempPaths?: string[];
  questionType?: QuestionType;
  prompt: string;
  promptRich?: Record<string, unknown> | null;
  promptImageUrl?: string | null;
  promptMedia?: ParsedMediaAttachment[];
  backText?: string | null;
  backRich?: Record<string, unknown> | null;
  backImageUrl?: string | null;
  explanation?: string | null;
  explanationRich?: Record<string, unknown> | null;
  explanationMedia?: ParsedMediaAttachment[];
  hint?: string | null;
  hintRich?: Record<string, unknown> | null;
  chapter?: string | null;
  difficulty?: DifficultyLevel;
  tags?: string[];
  options: Array<{
    id?: string;
    label?: string;
    content: string;
    contentRich?: Record<string, unknown> | null;
    isCorrect: boolean;
    imageUrl?: string | null;
    mediaId?: string | null;
    imageAlt?: string | null;
    media?: ParsedMediaAttachment[];
  }>;
  acceptedAnswers?: ParsedAcceptedAnswer[];
  audioMediaId?: string | null;
  audioUrl?: string | null;
  audioTranscript?: string | null;
  passageId?: string | null;
  diagramId?: string | null;
  typePayload?: Record<string, unknown> | null;
  detectedBy?: AnswerDetectionSource[];
  sourceFormat?: ImportFormat;
  sourceFileName?: string;
  source?: QuestionSourceTracking;
  validationStatus?: ImportValidationStatus;
  userDecision?: QuestionUserDecision;
  excluded?: boolean;
  duplicateFlags?: QuestionDuplicateFlags;
  sourceMetadata?: Record<string, unknown>;
}

export interface ImportCommitRequestBody {
  studySetId: string;
  importSessionId?: string;
  batchId?: string;
  mode?: "append" | "replace";
  duplicatePolicy?: DuplicatePolicy;
  skipInvalidRows?: boolean;
  defaultChapter?: string;
  defaultTags?: string[];
  sourceFormat?: ImportFormat;
  fileName?: string;
  fileSizeBytes?: number;
  answerRule?: AnswerRule | Record<string, unknown>;
  idempotencyKey?: string;
  importJobId?: string;
  isFirstChunk?: boolean;
  isFinalChunk?: boolean;
  chunkIndex?: number;
  totalChunks?: number;
  totalDetectedOverall?: number;
  batchFilesMeta?: ImportCommitBatchFileMeta[];
  tempMediaPathsToCleanup?: string[];
  questions: ImportCommitQuestionItem[];
}

export interface ImportCommitResponse {
  importSessionId: string;
  importJobId: string | null;
  studySetId: string;
  chunkIndex: number;
  totalChunks: number;
  importedCount: number;
  skippedCount: number;
  replacedCount: number;
  failedCount: number;
  replayedCount: number;
  totalSetQuestions: number;
  idempotentReplay: boolean;
  outcomes: OccurrenceCommitOutcome[];
  chunkAccounting: ImportSessionAccounting & { submitted: number };
  sessionAccounting: ImportSessionAccounting;
  sessionAccountingScope?: SessionAccountingScope;
  reconciliation: ImportDbReconciliation;
  diagnostics: ImportDiagnosticEntry[];
  retainedTempPaths: string[];
  errors: Array<{
    index: number;
    occurrenceId?: string;
    code: string;
    message: string;
  }>;
}

export interface ImportSessionStatusResponse {
  importSessionId: string;
  studySetId: string;
  mode: "append" | "replace";
  status: "active" | "completed" | "partial_failure";
  sessionAccounting: ImportSessionAccounting;
  reconciliation: ImportDbReconciliation;
  outcomes: OccurrenceCommitOutcome[];
  retainedTempPaths: string[];
  diagnostics: ImportDiagnosticEntry[];
}
