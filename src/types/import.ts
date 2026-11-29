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

export type DuplicateScope = "same_file" | "cross_file" | "existing_bank";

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
  scope?: DuplicateScope;
  groupId?: string;
  similarity?: number;
  matchedTempId?: string;
  matchedExistingQuestionId?: string;
  matchedFileName?: string;
  matchedQuestionNumber?: number;
  reason?: string;
}

export type SmartReviewFilterKey =
  | "all"
  | "has_images"
  | "has_option_images"
  | "has_explanation_images"
  | "media_issues"
  | "duplicates"
  | "missing_answer"
  | "format_errors"
  | "ready";

export interface SmartReviewCounts {
  total: number;
  selectedCount: number;
  hasImages: number;
  hasOptionImages: number;
  hasExplanationImages: number;
  mediaIssues: number;
  duplicates: number;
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
  | "SUSPECTED_MISSING_IMAGE"
  | "NEAR_DUPLICATE_QUESTION"
  | "SAME_TEXT_DIFFERENT_IMAGE"
  | "LEGACY_DOC_UNSUPPORTED";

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
  isCorrect: boolean;
  imageUrl?: string | null;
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
  index: number;
  chapter?: string | null;
  chapterIndex?: number;
  localQuestionNumber?: number | null;
  questionType: QuestionType;
  prompt: string;
  promptImageUrl?: string | null;
  /** V3 extracted multimedia attachments (supports multiple images per question) */
  promptMedia?: ParsedMediaAttachment[];
  /** True when floating/uncertain media placement needs manual user confirmation */
  ambiguousMedia?: boolean;
  backText?: string | null;
  backImageUrl?: string | null;
  explanation?: string | null;
  /** V32-053 explanation multimedia attachments */
  explanationMedia?: ParsedMediaAttachment[];
  hint?: string | null;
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
  nearDuplicateCount?: number;
  sameTextDiffImageCount?: number;
  formatErrorCount?: number;
}

export interface ImportPreviewResult {
  format: ImportFormat;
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
