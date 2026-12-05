import type {
  BatchFileItem,
  ImportFormatGroup,
  ImportOptions,
  ImportPreviewResult,
  ImportPreviewSummary,
  ImportValidationIssue,
  ParsedQuestion,
  QuestionDuplicateMeta,
  QuestionSourceTracking,
  SmartReviewCounts,
} from "@/types/import";
import {
  computeClientSha256Hex,
  createBatchAnalysisRunner,
  type BatchAnalysisRunner,
} from "./batch-analysis-client";
import {
  getImportFormatGroup,
  isLegacyOfficeExtension,
} from "./detector";
import type {
  DuplicateGroup,
  ExistingQuestionSummary,
} from "./duplicate-detector";
import { countQuestionValidImages } from "./media-diagnostics";
import {
  buildDuplicateFlags,
  getOccurrenceId,
  getUserDecision,
  getValidationStatus,
} from "./occurrence-utils";
import {
  generateStableId,
  getFileExtension,
  mapWithConcurrency,
  sanitizeFileName,
} from "./text-utils";
import {
  computeImportSummary,
  computeSmartReviewCounts,
} from "./validator-client";
import {
  uploadFileToTempStorage,
  VERCEL_SAFE_DIRECT_PAYLOAD_BYTES,
} from "@/lib/media/direct-upload";

export const MAX_BATCH_IMPORT_FILE_BYTES = 15 * 1024 * 1024; // 15 MB
export const DEFAULT_BATCH_PARSE_CONCURRENCY = 2;

const MACRO_EXTENSIONS = new Set([".docm", ".xlsm", ".pptm"]);

export interface ExtendedBatchPreviewPayload extends ImportPreviewResult {
  detectedChapters?: string[];
  extractedMedia?: Array<{
    rId: string;
    fileName: string;
    mimeType: string;
    ext: string;
    byteLength: number;
    previewPath: string;
    dataUrl?: string;
    tempStoragePath?: string;
    previewUrl?: string;
    contentHash?: string;
    width?: number | null;
    height?: number | null;
  }>;
}

export interface ValidateQueuedFilesResult {
  accepted: BatchFileItem[];
  rejected: BatchFileItem[];
  activeGroup: ImportFormatGroup | null;
}

export interface BatchPipelineController {
  readonly batchId: string;
  isCancelled: () => boolean;
  registerController: (fileId: string, controller: AbortController) => void;
  unregisterController: (fileId: string) => void;
  registerStagedPaths: (paths: readonly string[]) => void;
  getStagedPaths: () => string[];
  cancelBatch: (fetchImpl?: typeof fetch) => Promise<{ cleanedCount: number }>;
}

export interface BatchParsePipelineInput {
  batchId?: string;
  importSessionId?: string;
  files: readonly BatchFileItem[];
  studySetId?: string;
  options?: ImportOptions;
  perFileOptions?: Record<string, Partial<ImportOptions>>;
  concurrency?: number;
  controller?: BatchPipelineController;
  analysisRunner?: BatchAnalysisRunner;
  fetchImpl?: typeof fetch;
  onFileUpdate?: (
    fileId: string,
    patch: Partial<BatchFileItem>,
    preview?: ExtendedBatchPreviewPayload,
  ) => void;
  onStageChange?: (
    stage: "parsing" | "checking_duplicates" | "analyzing" | "complete" | "cancelled",
  ) => void;
}

export interface BatchParsePipelineResult {
  batchId: string;
  importSessionId: string;
  cancelled: boolean;
  files: BatchFileItem[];
  previewsByFileId: Record<string, ExtendedBatchPreviewPayload>;
  questions: ParsedQuestion[];
  issues: ImportValidationIssue[];
  duplicateGroups: DuplicateGroup[];
  counts: SmartReviewCounts;
  summary: ImportPreviewSummary;
  detectedChapters: string[];
  existingBankCount: number;
  dupCheckFailed?: boolean;
  dupCheckError?: string;
  stagedTempMediaPaths: string[];
  durationMs: number;
}

export interface RetryBatchFileInput {
  batchId: string;
  fileItem: BatchFileItem;
  fileIndex: number;
  totalFilesInBatch: number;
  existingQuestions: readonly ParsedQuestion[];
  studySetId?: string;
  options?: ImportOptions;
  fileOptions?: Partial<ImportOptions>;
  controller?: BatchPipelineController;
  analysisRunner?: BatchAnalysisRunner;
  fetchImpl?: typeof fetch;
  onFileUpdate?: (
    fileId: string,
    patch: Partial<BatchFileItem>,
    preview?: ExtendedBatchPreviewPayload,
  ) => void;
}

export interface RetryBatchFileResult {
  fileItem: BatchFileItem;
  filePreview: ExtendedBatchPreviewPayload | null;
  questions: ParsedQuestion[];
  duplicateGroups: DuplicateGroup[];
  counts: SmartReviewCounts;
  summary: ImportPreviewSummary;
  detectedChapters: string[];
  existingBankCount: number;
  dupCheckFailed?: boolean;
  dupCheckError?: string;
  stagedTempMediaPaths: string[];
}

interface ParseEnvelope {
  data?: ExtendedBatchPreviewPayload;
  error?: {
    code?: string;
    message?: string;
  };
}

interface CheckDuplicatesEnvelope {
  data?: {
    existingMatchesByTempId?: Record<string, QuestionDuplicateMeta>;
    existingBankCount?: number;
    matchedExistingSummaries?: ExistingQuestionSummary[];
  };
  error?: {
    code?: string;
    message?: string;
  };
}

async function readFileAsBytes(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === "function") {
    const buf = await file.arrayBuffer();
    return new Uint8Array(buf);
  }
  const buf = await new Response(file).arrayBuffer();
  return new Uint8Array(buf);
}

function buildFileMetadataKey(name: string, size: number, lastModified: number): string {
  return `${name.trim().toLowerCase()}::${size}::${lastModified}`;
}

function makeRejectedQueueItem(
  file: File,
  safeName: string,
  formatGroup: ImportFormatGroup | null,
  status: "error" | "duplicate_file",
  errorCode: string,
  errorMessage: string,
  contentHash?: string,
): BatchFileItem {
  return {
    id: generateStableId(),
    file,
    name: safeName,
    sizeBytes: file.size,
    formatGroup,
    ...(contentHash ? { contentHash } : {}),
    status,
    progress: 0,
    errorCode,
    errorMessage,
    questionCount: 0,
    imageCount: 0,
    warningCount: 0,
    errorCount: status === "error" ? 1 : 0,
  };
}

/**
 * Deterministically validates incoming browser `File` objects for multi-file batch import:
 * - Rejects legacy binary `.doc` / `.xls` with `LEGACY_DOC_UNSUPPORTED` conversion guidance
 * - Rejects macro Office files (`.docm` / `.xlsm` / `.pptm`)
 * - Rejects unsupported extensions, empty files (0 B), and >15 MB payloads
 * - Enforces format-group compatibility within the active batch
 * - Deduplicates repeated file selections by metadata AND SHA-256 content hash
 */
export async function validateQueuedFiles(
  incoming: readonly File[],
  existingQueue: readonly BatchFileItem[] = [],
  activeGroup: ImportFormatGroup | null = null,
): Promise<ValidateQueuedFilesResult> {
  let resolvedGroup: ImportFormatGroup | null =
    activeGroup ??
    existingQueue.find(
      (item) =>
        item.status !== "error" &&
        item.status !== "cancelled" &&
        item.status !== "duplicate_file" &&
        item.formatGroup !== null,
    )?.formatGroup ??
    null;

  const seenMetaKeys = new Set<string>();
  const seenContentHashes = new Set<string>();

  for (const existing of existingQueue) {
    if (
      existing.status === "error" ||
      existing.status === "cancelled" ||
      existing.status === "duplicate_file"
    ) {
      continue;
    }
    seenMetaKeys.add(
      buildFileMetadataKey(
        existing.name,
        existing.sizeBytes,
        existing.file.lastModified,
      ),
    );
    if (existing.contentHash) {
      seenContentHashes.add(existing.contentHash);
    }
  }

  const accepted: BatchFileItem[] = [];
  const rejected: BatchFileItem[] = [];

  for (const file of incoming) {
    const safeName = sanitizeFileName(file.name);
    const ext = getFileExtension(safeName);
    const legacyExt = isLegacyOfficeExtension(safeName);
    const formatGroup = getImportFormatGroup(safeName);

    if (legacyExt) {
      const targetExt = legacyExt === ".doc" ? ".docx" : ".xlsx";
      rejected.push(
        makeRejectedQueueItem(
          file,
          safeName,
          null,
          "error",
          "LEGACY_DOC_UNSUPPORTED",
          `Legacy binary Office file (${legacyExt}) is not supported. Please save "${safeName}" as ${targetExt} and re-upload.`,
        ),
      );
      continue;
    }

    if (MACRO_EXTENSIONS.has(ext)) {
      rejected.push(
        makeRejectedQueueItem(
          file,
          safeName,
          null,
          "error",
          "MACRO_FILE_REJECTED",
          `Macro-enabled Office file (${ext}) is rejected for security. Save "${safeName}" without macros as .docx or .xlsx.`,
        ),
      );
      continue;
    }

    if (!formatGroup) {
      rejected.push(
        makeRejectedQueueItem(
          file,
          safeName,
          null,
          "error",
          "UNSUPPORTED_EXTENSION",
          `Unsupported file format "${ext || "(none)"}". Allowed: .docx, .xlsx, .pdf, .csv, .tsv, .txt, .md, .json.`,
        ),
      );
      continue;
    }

    if (file.size === 0) {
      rejected.push(
        makeRejectedQueueItem(
          file,
          safeName,
          formatGroup,
          "error",
          "EMPTY_FILE",
          `File "${safeName}" is empty (0 bytes).`,
        ),
      );
      continue;
    }

    if (file.size > MAX_BATCH_IMPORT_FILE_BYTES) {
      rejected.push(
        makeRejectedQueueItem(
          file,
          safeName,
          formatGroup,
          "error",
          "FILE_TOO_LARGE",
          `File "${safeName}" exceeds the 15 MB maximum file limit.`,
        ),
      );
      continue;
    }

    if (resolvedGroup !== null && formatGroup !== resolvedGroup) {
      rejected.push(
        makeRejectedQueueItem(
          file,
          safeName,
          formatGroup,
          "error",
          "INCOMPATIBLE_FORMAT_GROUP",
          `File "${safeName}" (${formatGroup}) cannot be mixed with the active "${resolvedGroup}" import batch.`,
        ),
      );
      continue;
    }

    const metaKey = buildFileMetadataKey(safeName, file.size, file.lastModified);
    if (seenMetaKeys.has(metaKey)) {
      rejected.push(
        makeRejectedQueueItem(
          file,
          safeName,
          formatGroup,
          "duplicate_file",
          "DUPLICATE_FILE",
          `File "${safeName}" is already queued in this batch.`,
        ),
      );
      continue;
    }

    const bytes = await readFileAsBytes(file);
    const contentHash = await computeClientSha256Hex(bytes);
    if (seenContentHashes.has(contentHash)) {
      rejected.push(
        makeRejectedQueueItem(
          file,
          safeName,
          formatGroup,
          "duplicate_file",
          "DUPLICATE_FILE",
          `File "${safeName}" has identical content to a file already in the queue.`,
          contentHash,
        ),
      );
      continue;
    }

    if (resolvedGroup === null) {
      resolvedGroup = formatGroup;
    }
    seenMetaKeys.add(metaKey);
    seenContentHashes.add(contentHash);

    accepted.push({
      id: generateStableId(),
      file,
      name: safeName,
      sizeBytes: file.size,
      formatGroup,
      contentHash,
      status: "queued",
      progress: 0,
      questionCount: 0,
      imageCount: 0,
      warningCount: 0,
      errorCount: 0,
    });
  }

  return {
    accepted,
    rejected,
    activeGroup: resolvedGroup,
  };
}

function collectStagedTempPathsFromPreview(
  preview: ExtendedBatchPreviewPayload,
): string[] {
  const paths = new Set<string>();
  for (const m of preview.extractedMedia ?? []) {
    if (m.tempStoragePath?.trim()) {
      paths.add(m.tempStoragePath.trim());
    }
  }
  for (const q of preview.questions) {
    for (const m of q.promptMedia ?? []) {
      if (m.tempStoragePath?.trim()) paths.add(m.tempStoragePath.trim());
    }
    for (const m of q.explanationMedia ?? []) {
      if (m.tempStoragePath?.trim()) paths.add(m.tempStoragePath.trim());
    }
    for (const o of q.options) {
      for (const m of o.media ?? []) {
        if (m.tempStoragePath?.trim()) paths.add(m.tempStoragePath.trim());
      }
    }
  }
  return Array.from(paths);
}

function countImagesAcrossQuestions(questions: readonly ParsedQuestion[]): number {
  let total = 0;
  for (const q of questions) {
    total += countQuestionValidImages(q).total;
  }
  return total;
}

function isAbortLikeError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === "AbortError") return true;
  if (err instanceof Error && err.name === "AbortError") return true;
  return false;
}

/**
 * Cleans up staged temporary media objects via `POST /api/import/cleanup-temp`.
 * Best-effort and never throws on network error so UI cancellation stays responsive.
 */
export async function cleanupStagedTempPaths(
  paths: readonly string[],
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ cleanedCount: number }> {
  const uniquePaths = Array.from(
    new Set(paths.map((p) => p.trim()).filter(Boolean)),
  );
  if (uniquePaths.length === 0) {
    return { cleanedCount: 0 };
  }

  let totalCleaned = 0;
  for (let i = 0; i < uniquePaths.length; i += 2000) {
    const chunk = uniquePaths.slice(i, i + 2000);
    try {
      const res = await fetchImpl("/api/import/cleanup-temp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paths: chunk }),
      });
      if (res.ok) {
        const json = (await res.json()) as { data?: { cleanedCount?: number } };
        totalCleaned += json.data?.cleanedCount ?? chunk.length;
      }
    } catch {
      // Best-effort temp cleanup
    }
  }

  return { cleanedCount: totalCleaned };
}

/**
 * Cancels active per-file parse requests via their `AbortController`s and removes
 * any staged `study-temp` preview media paths via `POST /api/import/cleanup-temp`.
 */
export async function cancelBatch(options: {
  controllers?: ReadonlyMap<string, AbortController> | readonly AbortController[];
  stagedPaths?: readonly string[];
  fetchImpl?: typeof fetch;
}): Promise<{ cleanedCount: number }> {
  if (options.controllers) {
    const list = Array.isArray(options.controllers)
      ? options.controllers
      : Array.from((options.controllers as ReadonlyMap<string, AbortController>).values());
    for (const ctrl of list) {
      if (!ctrl.signal.aborted) {
        ctrl.abort();
      }
    }
  }
  return cleanupStagedTempPaths(
    options.stagedPaths ?? [],
    options.fetchImpl ?? globalThis.fetch,
  );
}

/**
 * Creates a mutable controller that tracks per-file `AbortController`s and staged
 * `tempStoragePath`s across a batch import session for safe cancellation.
 */
export function createBatchPipelineController(
  batchId = generateStableId(),
): BatchPipelineController {
  const controllers = new Map<string, AbortController>();
  const stagedPaths = new Set<string>();
  let cancelled = false;

  return {
    batchId,
    isCancelled: () => cancelled,
    registerController: (fileId, ctrl) => {
      if (cancelled) {
        ctrl.abort();
        return;
      }
      controllers.set(fileId, ctrl);
    },
    unregisterController: (fileId) => {
      controllers.delete(fileId);
    },
    registerStagedPaths: (paths) => {
      for (const p of paths) {
        const trimmed = p.trim();
        if (trimmed) stagedPaths.add(trimmed);
      }
    },
    getStagedPaths: () => Array.from(stagedPaths),
    cancelBatch: async (fetchImpl) => {
      cancelled = true;
      return cancelBatch({
        controllers,
        stagedPaths: Array.from(stagedPaths),
        fetchImpl,
      });
    },
  };
}

interface SingleFileParseResult {
  fileItem: BatchFileItem;
  preview: ExtendedBatchPreviewPayload | null;
  stagedPaths: string[];
}

async function parseSingleBatchFile(params: {
  fileItem: BatchFileItem;
  fileIndex: number;
  batchId: string;
  totalFilesInBatch: number;
  studySetId?: string;
  options?: ImportOptions;
  fileOptions?: Partial<ImportOptions>;
  controller?: BatchPipelineController;
  fetchImpl: typeof fetch;
  onFileUpdate?: BatchParsePipelineInput["onFileUpdate"];
}): Promise<SingleFileParseResult> {
  const {
    fileItem,
    fileIndex,
    batchId,
    totalFilesInBatch,
    studySetId,
    options,
    fileOptions,
    controller,
    fetchImpl,
    onFileUpdate,
  } = params;

  const emitPatch = (
    patch: Partial<BatchFileItem>,
    preview?: ExtendedBatchPreviewPayload,
  ): BatchFileItem => {
    const next: BatchFileItem = { ...fileItem, ...patch };
    onFileUpdate?.(fileItem.id, patch, preview);
    return next;
  };

  if (controller?.isCancelled()) {
    const next = emitPatch({
      status: "cancelled",
      progress: 0,
      stageLabel: "cancelled",
      errorCode: "BATCH_CANCELLED",
    });
    return { fileItem: next, preview: null, stagedPaths: [] };
  }

  if (fileItem.file.size === 0) {
    const next = emitPatch({
      status: "error",
      progress: 0,
      errorCode: "EMPTY_FILE",
      errorMessage: `File "${fileItem.name}" is empty (0 bytes).`,
      errorCount: 1,
    });
    return { fileItem: next, preview: null, stagedPaths: [] };
  }

  const abortCtrl = new AbortController();
  controller?.registerController(fileItem.id, abortCtrl);

  const skipExistingDuplicateCheck = totalFilesInBatch > 1;
  const mergedOptions: ImportOptions = {
    ...options,
    ...fileOptions,
    ...(fileItem.selectedSheet ? { sheetName: fileItem.selectedSheet } : {}),
    preserveMediaPreviews: true,
    skipExistingDuplicateCheck,
    batchId,
  };

  try {
    let response: Response;

    if (fileItem.file.size <= VERCEL_SAFE_DIRECT_PAYLOAD_BYTES) {
      emitPatch({
        status: "parsing",
        progress: 25,
        stageLabel: "parsing",
        errorCode: undefined,
        errorMessage: undefined,
      });

      const formData = new FormData();
      formData.append("file", fileItem.file, fileItem.name);
      if (studySetId) {
        formData.append("studySetId", studySetId);
      }
      formData.append("batchId", batchId);
      formData.append(
        "skipExistingDuplicateCheck",
        String(skipExistingDuplicateCheck),
      );
      formData.append("options", JSON.stringify(mergedOptions));

      response = await fetchImpl("/api/import/parse", {
        method: "POST",
        body: formData,
        signal: abortCtrl.signal,
      });
    } else {
      emitPatch({
        status: "uploading",
        progress: 15,
        stageLabel: "uploading",
        errorCode: undefined,
        errorMessage: undefined,
      });

      const staged = await uploadFileToTempStorage({
        file: fileItem.file,
        fileName: fileItem.name,
        purpose: "import",
        contentType: fileItem.file.type || undefined,
        studySetId,
      });

      if (abortCtrl.signal.aborted || controller?.isCancelled()) {
        const cancelledItem = emitPatch({
          status: "cancelled",
          progress: 0,
          stageLabel: "cancelled",
          errorCode: "BATCH_CANCELLED",
        });
        return { fileItem: cancelledItem, preview: null, stagedPaths: [] };
      }

      emitPatch({
        status: "parsing",
        progress: 55,
        stageLabel: "parsing",
      });

      response = await fetchImpl("/api/import/parse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storagePath: staged.storagePath,
          fileName: fileItem.name,
          fileSizeBytes: fileItem.sizeBytes,
          studySetId,
          batchId,
          skipExistingDuplicateCheck,
          options: mergedOptions,
        }),
        signal: abortCtrl.signal,
      });
    }

    let payload: ParseEnvelope | null = null;
    try {
      payload = (await response.json()) as ParseEnvelope;
    } catch {
      payload = null;
    }

    if (!response.ok || !payload?.data) {
      const next = emitPatch({
        status: "error",
        progress: 0,
        stageLabel: "error",
        errorCode: payload?.error?.code ?? `HTTP_${response.status}`,
        errorMessage:
          payload?.error?.message ??
          `Failed to parse "${fileItem.name}" (${response.status}).`,
        errorCount: 1,
      });
      return { fileItem: next, preview: null, stagedPaths: [] };
    }

    const rawPreview = payload.data;
    const stampedQuestions: ParsedQuestion[] = rawPreview.questions.map(
      (q, qIdx) => {
        const source: QuestionSourceTracking = {
          ...(q.source ?? {}),
          batchId,
          fileId: fileItem.id,
          fileIndex,
          fileName: q.source?.fileName || rawPreview.fileName || fileItem.name,
          sourceFormat: q.source?.sourceFormat ?? rawPreview.format,
          questionIndexInFile: q.source?.questionIndexInFile ?? qIdx + 1,
        };
        return {
          ...q,
          source,
        };
      },
    );

    const stampedPreview: ExtendedBatchPreviewPayload = {
      ...rawPreview,
      questions: stampedQuestions,
    };

    const stagedPaths = collectStagedTempPathsFromPreview(stampedPreview);
    controller?.registerStagedPaths(stagedPaths);

    const doneItem = emitPatch(
      {
        status: "done",
        progress: 100,
        stageLabel: "done",
        errorCode: undefined,
        errorMessage: undefined,
        questionCount: stampedQuestions.length,
        imageCount: countImagesAcrossQuestions(stampedQuestions),
        warningCount: stampedPreview.summary.warningCount,
        errorCount: stampedPreview.summary.errorCount,
        sheetNames: stampedPreview.sheetNames,
        selectedSheet: stampedPreview.selectedSheet ?? fileItem.selectedSheet,
        detectedFormat: stampedPreview.format,
      },
      stampedPreview,
    );

    return {
      fileItem: doneItem,
      preview: stampedPreview,
      stagedPaths,
    };
  } catch (err) {
    if (abortCtrl.signal.aborted || controller?.isCancelled() || isAbortLikeError(err)) {
      const cancelledItem = emitPatch({
        status: "cancelled",
        progress: 0,
        stageLabel: "cancelled",
        errorCode: "BATCH_CANCELLED",
      });
      return { fileItem: cancelledItem, preview: null, stagedPaths: [] };
    }

    const message =
      err instanceof Error && err.message
        ? err.message
        : `Failed to parse "${fileItem.name}".`;
    const errItem = emitPatch({
      status: "error",
      progress: 0,
      stageLabel: "error",
      errorCode: "PARSE_FAILED",
      errorMessage: message,
      errorCount: 1,
    });
    return { fileItem: errItem, preview: null, stagedPaths: [] };
  } finally {
    controller?.unregisterController(fileItem.id);
  }
}

function hashDupAttachmentDataUrl(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + ((i + 1) & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return (
    "data:" +
    (h1 >>> 0).toString(16).padStart(8, "0") +
    (h2 >>> 0).toString(16).padStart(8, "0")
  );
}

function extractAttachmentKeysForDupCheck(
  attachments: readonly {
    contentHash?: string;
    tempStoragePath?: string;
    previewUrl?: string;
    dataUrl?: string;
    status?: "valid" | "broken";
  }[] | undefined,
): string[] {
  const out: string[] = [];
  for (const m of attachments ?? []) {
    if (m.status === "broken") continue;
    const token =
      m.contentHash?.trim() ||
      m.tempStoragePath?.trim() ||
      m.previewUrl?.trim() ||
      (m.dataUrl?.trim() ? hashDupAttachmentDataUrl(m.dataUrl.trim()) : "");
    if (token) out.push(token);
  }
  return out;
}

const MAX_DUP_CHECK_CHUNK_CANDIDATES = 500;
const MAX_DUP_CHECK_CHUNK_BYTES = 1_800_000;

async function checkBatchExistingBankDuplicates(
  studySetId: string,
  questions: readonly ParsedQuestion[],
  fetchImpl: typeof fetch,
): Promise<{
  existingBankCount: number;
  matchedExistingSummaries: ExistingQuestionSummary[];
  existingMatchesByTempId: Record<string, QuestionDuplicateMeta>;
  dupCheckFailed: boolean;
  dupCheckError?: string;
}> {
  const candidates = questions.map((q) => ({
    tempId: getOccurrenceId(q),
    occurrenceId: getOccurrenceId(q),
    index: q.index,
    questionType: q.questionType,
    prompt: q.prompt,
    promptImageUrl: q.promptImageUrl ?? null,
    promptMediaHashes: extractAttachmentKeysForDupCheck(q.promptMedia),
    backText: q.backText ?? null,
    backImageUrl: q.backImageUrl ?? null,
    explanationMediaHashes: extractAttachmentKeysForDupCheck(q.explanationMedia),
    audioMediaId: q.audioMediaId ?? null,
    audioUrl: q.audioUrl ?? null,
    passageId: q.passageId ?? null,
    diagramId: q.diagramId ?? null,
    typePayload: q.typePayload ?? null,
    options: q.options.map((opt) => ({
      id: opt.id,
      label: opt.label,
      content: opt.content,
      isCorrect: opt.isCorrect,
      imageUrl: opt.imageUrl ?? null,
      mediaHashes: extractAttachmentKeysForDupCheck(opt.media),
    })),
    acceptedAnswers: q.acceptedAnswers?.map((a) => ({
      answerText: a.answerText,
    })),
    source: q.source
      ? {
          fileName: q.source.fileName,
          questionIndexInFile: q.source.questionIndexInFile,
          sheetName: q.source.sheetName ?? null,
          rowNumber: q.source.rowNumber ?? null,
          pageNumber: q.source.pageNumber ?? null,
        }
      : undefined,
  }));

  // Pack candidates into strict <= 1.8 MB / <= 500-item slices (Vercel-safe)
  const candidateChunks: (typeof candidates)[] = [];
  let curChunk: typeof candidates = [];
  let curBytes = 256;
  for (const cand of candidates) {
    const itemBytes = Math.max(256, JSON.stringify(cand).length + 4);
    if (
      curChunk.length > 0 &&
      (curChunk.length >= MAX_DUP_CHECK_CHUNK_CANDIDATES ||
        curBytes + itemBytes > MAX_DUP_CHECK_CHUNK_BYTES)
    ) {
      candidateChunks.push(curChunk);
      curChunk = [];
      curBytes = 256;
    }
    curChunk.push(cand);
    curBytes += itemBytes;
  }
  if (curChunk.length > 0) {
    candidateChunks.push(curChunk);
  }

  let existingBankCount = 0;
  const matchedById = new Map<string, ExistingQuestionSummary>();
  const existingMatchesByTempId: Record<string, QuestionDuplicateMeta> = {};
  let dupCheckFailed = false;
  let dupCheckError: string | undefined;

  for (const chunk of candidateChunks) {
    try {
      const res = await fetchImpl("/api/import/check-duplicates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ studySetId, candidates: chunk }),
      });
      if (!res.ok) {
        dupCheckFailed = true;
        dupCheckError = `DUP_CHECK_HTTP_${res.status}`;
        continue;
      }
      const json = (await res.json()) as CheckDuplicatesEnvelope;
      existingBankCount = Math.max(
        existingBankCount,
        json.data?.existingBankCount ?? 0,
      );
      for (const summary of json.data?.matchedExistingSummaries ?? []) {
        if (!matchedById.has(summary.id)) {
          matchedById.set(summary.id, summary);
        }
      }
      if (json.data?.existingMatchesByTempId) {
        for (const [key, meta] of Object.entries(
          json.data.existingMatchesByTempId,
        )) {
          existingMatchesByTempId[key] = {
            ...meta,
            matchedOccurrenceId:
              meta.matchedOccurrenceId ?? meta.matchedTempId,
          };
        }
      }
    } catch {
      dupCheckFailed = true;
      dupCheckError = dupCheckError ?? "DUP_CHECK_NETWORK_ERROR";
    }
  }

  return {
    existingBankCount,
    matchedExistingSummaries: Array.from(matchedById.values()),
    existingMatchesByTempId,
    dupCheckFailed,
    dupCheckError,
  };
}

function mergeFallbackExistingMatches(
  questions: readonly ParsedQuestion[],
  existingMatchesByTempId: Record<string, QuestionDuplicateMeta>,
): ParsedQuestion[] {
  return questions.map((q, idx) => {
    const occId = getOccurrenceId(q);
    const decision = getUserDecision(q);
    const baseNormalized: ParsedQuestion = {
      ...q,
      tempId: q.tempId || occId,
      occurrenceId: occId,
      occurrenceIndex: idx,
      userDecision: decision,
      excluded: decision.action === "exclude",
      validationStatus: q.validationStatus ?? getValidationStatus(q),
    };

    if (
      Object.keys(existingMatchesByTempId).length === 0 ||
      (baseNormalized.duplicateMeta &&
        baseNormalized.duplicateMeta.kind !== "none")
    ) {
      return {
        ...baseNormalized,
        duplicateFlags:
          baseNormalized.duplicateFlags ??
          buildDuplicateFlags(baseNormalized.duplicateMeta),
      };
    }

    const match =
      existingMatchesByTempId[occId] ?? existingMatchesByTempId[q.tempId];
    if (!match || match.kind === "none") {
      return {
        ...baseNormalized,
        duplicateFlags:
          baseNormalized.duplicateFlags ?? buildDuplicateFlags(undefined),
      };
    }

    return {
      ...baseNormalized,
      isDuplicate:
        match.kind === "exact_duplicate" ? true : baseNormalized.isDuplicate,
      duplicateMeta: match,
      duplicateFlags: buildDuplicateFlags(match),
    };
  });
}

async function analyzeMergedBatchQuestions(params: {
  questions: readonly ParsedQuestion[];
  studySetId?: string;
  analysisRunner?: BatchAnalysisRunner;
  fetchImpl: typeof fetch;
}): Promise<{
  questions: ParsedQuestion[];
  duplicateGroups: DuplicateGroup[];
  counts: SmartReviewCounts;
  summary: ImportPreviewSummary;
  detectedChapters: string[];
  existingBankCount: number;
  dupCheckFailed: boolean;
  dupCheckError?: string;
}> {
  const { questions, studySetId, analysisRunner, fetchImpl } = params;
  if (questions.length === 0) {
    return {
      questions: [],
      duplicateGroups: [],
      counts: computeSmartReviewCounts([]),
      summary: computeImportSummary([]),
      detectedChapters: [],
      existingBankCount: 0,
      dupCheckFailed: false,
    };
  }

  let existingBankCount = 0;
  let matchedExistingSummaries: ExistingQuestionSummary[] = [];
  let existingMatchesByTempId: Record<string, QuestionDuplicateMeta> = {};
  let dupCheckFailed = false;
  let dupCheckError: string | undefined;

  if (studySetId) {
    const dupCheck = await checkBatchExistingBankDuplicates(
      studySetId,
      questions,
      fetchImpl,
    );
    existingBankCount = dupCheck.existingBankCount;
    matchedExistingSummaries = dupCheck.matchedExistingSummaries;
    existingMatchesByTempId = dupCheck.existingMatchesByTempId;
    dupCheckFailed = dupCheck.dupCheckFailed;
    dupCheckError = dupCheck.dupCheckError;
  }

  const reindexed: ParsedQuestion[] = questions.map((q, idx) => {
    const occId = getOccurrenceId(q);
    return {
      ...q,
      tempId: q.tempId || occId,
      occurrenceId: occId,
      occurrenceIndex: idx,
      index: idx,
      userDecision: getUserDecision(q),
    };
  });

  const ownsRunner = !analysisRunner;
  const runner = analysisRunner ?? createBatchAnalysisRunner();
  try {
    const analysis = await runner.run({
      questions: reindexed,
      existingBank: matchedExistingSummaries,
    });
    const finalQuestions = mergeFallbackExistingMatches(
      analysis.questions,
      existingMatchesByTempId,
    );
    return {
      questions: finalQuestions,
      duplicateGroups: analysis.duplicateGroups,
      counts: computeSmartReviewCounts(finalQuestions),
      summary: computeImportSummary(finalQuestions),
      detectedChapters: analysis.detectedChapters,
      existingBankCount,
      dupCheckFailed,
      dupCheckError,
    };
  } finally {
    if (ownsRunner) {
      runner.dispose();
    }
  }
}

/**
 * Orchestrates multi-file batch parsing in the browser with bounded concurrency (`2`),
 * Vercel Hobby smart transport (`<= 3.5 MB` FormData vs `> 3.5 MB` signed `study-temp`),
 * per-file failure isolation, one batched `POST /api/import/check-duplicates` call,
 * and non-blocking Web Worker Smart Review + Duplicate analysis.
 */
export async function runBatchParsePipeline(
  input: BatchParsePipelineInput,
): Promise<BatchParsePipelineResult> {
  const startedAt =
    typeof performance !== "undefined" ? performance.now() : Date.now();
  const batchId = input.batchId ?? input.controller?.batchId ?? generateStableId();
  const importSessionId =
    input.importSessionId ?? input.options?.importSessionId ?? generateStableId();
  const concurrency = Math.max(
    1,
    input.concurrency ?? DEFAULT_BATCH_PARSE_CONCURRENCY,
  );
  const fetchImpl = input.fetchImpl ?? globalThis.fetch;

  input.onStageChange?.("parsing");

  const results = await mapWithConcurrency(
    input.files,
    concurrency,
    async (fileItem, fileIndex) =>
      parseSingleBatchFile({
        fileItem,
        fileIndex,
        batchId,
        totalFilesInBatch: input.files.length,
        studySetId: input.studySetId,
        options: input.options,
        fileOptions: input.perFileOptions?.[fileItem.id],
        controller: input.controller,
        fetchImpl,
        onFileUpdate: input.onFileUpdate,
      }),
  );

  const updatedFiles = results.map((r) => r.fileItem);
  const previewsByFileId: Record<string, ExtendedBatchPreviewPayload> = {};
  const mergedQuestions: ParsedQuestion[] = [];
  const mergedGlobalIssues: ImportValidationIssue[] = [];
  const stagedTempSet = new Set<string>();

  for (const r of results) {
    for (const p of r.stagedPaths) {
      stagedTempSet.add(p);
    }
    if (r.preview) {
      previewsByFileId[r.fileItem.id] = r.preview;
      for (const q of r.preview.questions) {
        mergedQuestions.push(q);
      }
      for (const issue of r.preview.issues) {
        if (issue.questionIndex === undefined) {
          mergedGlobalIssues.push(issue);
        }
      }
    }
  }

  if (input.controller?.isCancelled()) {
    input.onStageChange?.("cancelled");
    const elapsed =
      (typeof performance !== "undefined" ? performance.now() : Date.now()) -
      startedAt;
    return {
      batchId,
      importSessionId,
      cancelled: true,
      files: updatedFiles,
      previewsByFileId,
      questions: [],
      issues: mergedGlobalIssues,
      duplicateGroups: [],
      counts: computeSmartReviewCounts([]),
      summary: computeImportSummary([]),
      detectedChapters: [],
      existingBankCount: 0,
      dupCheckFailed: false,
      stagedTempMediaPaths: Array.from(stagedTempSet),
      durationMs: Math.max(0, Math.round(elapsed)),
    };
  }

  if (input.studySetId && mergedQuestions.length > 0) {
    input.onStageChange?.("checking_duplicates");
  }
  input.onStageChange?.("analyzing");

  const analyzed = await analyzeMergedBatchQuestions({
    questions: mergedQuestions,
    studySetId: input.studySetId,
    analysisRunner: input.analysisRunner,
    fetchImpl,
  });

  const combinedIssues: ImportValidationIssue[] = [
    ...mergedGlobalIssues,
    ...analyzed.questions.flatMap((q) => q.issues),
  ];

  input.onStageChange?.("complete");
  const elapsed =
    (typeof performance !== "undefined" ? performance.now() : Date.now()) -
    startedAt;

  return {
    batchId,
    importSessionId,
    cancelled: false,
    files: updatedFiles,
    previewsByFileId,
    questions: analyzed.questions,
    issues: combinedIssues,
    duplicateGroups: analyzed.duplicateGroups,
    counts: analyzed.counts,
    summary: analyzed.summary,
    detectedChapters: analyzed.detectedChapters,
    existingBankCount: analyzed.existingBankCount,
    dupCheckFailed: analyzed.dupCheckFailed,
    dupCheckError: analyzed.dupCheckError,
    stagedTempMediaPaths: Array.from(stagedTempSet),
    durationMs: Math.max(0, Math.round(elapsed)),
  };
}

/**
 * Re-parses a single failed (or sheet-changed) `BatchFileItem`, merges its updated
 * questions deterministically into `existingQuestions`, and refreshes duplicate &
 * Smart Review analysis across the full batch.
 */
export async function retryFile(
  input: RetryBatchFileInput,
): Promise<RetryBatchFileResult> {
  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  const parsed = await parseSingleBatchFile({
    fileItem: input.fileItem,
    fileIndex: input.fileIndex,
    batchId: input.batchId,
    totalFilesInBatch: input.totalFilesInBatch,
    studySetId: input.studySetId,
    options: input.options,
    fileOptions: input.fileOptions,
    controller: input.controller,
    fetchImpl,
    onFileUpdate: input.onFileUpdate,
  });

  const retained = input.existingQuestions.filter(
    (q) => q.source?.fileId !== input.fileItem.id,
  );
  const nextMerged = parsed.preview
    ? [...retained, ...parsed.preview.questions].sort((a, b) => {
        const fileDiff =
          (a.source?.fileIndex ?? Number.MAX_SAFE_INTEGER) -
          (b.source?.fileIndex ?? Number.MAX_SAFE_INTEGER);
        if (fileDiff !== 0) return fileDiff;
        return (
          (a.source?.questionIndexInFile ?? a.index) -
          (b.source?.questionIndexInFile ?? b.index)
        );
      })
    : retained;

  const analyzed = await analyzeMergedBatchQuestions({
    questions: nextMerged,
    studySetId: input.studySetId,
    analysisRunner: input.analysisRunner,
    fetchImpl,
  });

  return {
    fileItem: parsed.fileItem,
    filePreview: parsed.preview,
    questions: analyzed.questions,
    duplicateGroups: analyzed.duplicateGroups,
    counts: analyzed.counts,
    summary: analyzed.summary,
    detectedChapters: analyzed.detectedChapters,
    existingBankCount: analyzed.existingBankCount,
    dupCheckFailed: analyzed.dupCheckFailed,
    dupCheckError: analyzed.dupCheckError,
    stagedTempMediaPaths: parsed.stagedPaths,
  };
}
