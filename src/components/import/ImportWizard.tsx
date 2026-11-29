"use client";

import * as React from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  FileCheck2,
  FolderPlus,
  Loader2,
  RotateCcw,
  SlidersHorizontal,
  UploadCloud,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Card, CardContent } from "@/components/ui/card";
import { useI18n } from "@/lib/i18n";
import {
  BatchAnalysisCancelledError,
  createBatchAnalysisRunner,
  runBatchAnalysisDirect,
  type BatchAnalysisRunner,
} from "@/lib/import/batch-analysis-client";
import {
  cleanupStagedTempPaths,
  createBatchPipelineController,
  retryFile,
  runBatchParsePipeline,
  validateQueuedFiles,
  type BatchPipelineController,
  type ExtendedBatchPreviewPayload,
} from "@/lib/import/batch-orchestrator";
import { buildVercelSafeCommitChunks } from "@/lib/import/commit-chunker";
import type { DuplicateGroup } from "@/lib/import/duplicate-detector";
import {
  createObjectUrlPool,
  type ObjectUrlPool,
} from "@/lib/import/object-url-pool";
import {
  consumePendingImportFile,
  consumePendingImportFiles,
} from "@/lib/import/pending-file-handoff";
import {
  computeImportSummary,
  computeSmartReviewCounts,
  validateParsedQuestion,
} from "@/lib/import/validator-client";
import {
  uploadFileToTempStorage,
  VERCEL_SAFE_DIRECT_PAYLOAD_BYTES,
} from "@/lib/media/direct-upload";
import { invalidateStudySetCaches } from "@/lib/query-keys";
import { useUnsavedNavigation } from "@/lib/ui/use-unsaved-navigation";
import { cn } from "@/lib/utils";
import type {
  AnswerRule,
  BatchFileItem,
  ColumnMapping,
  ImportFormat,
  ImportFormatGroup,
  ImportOptions,
  ImportPreviewSummary,
  ParsedQuestion,
  QuestionDuplicateMeta,
  SmartReviewCounts,
} from "@/types/import";
import type { BatchParseStage } from "./BatchFileQueue";
import {
  getFormatLabel,
  getImportStepLabels,
  localizeBatchFileError,
} from "./import-copy";
import { AnswerRuleSection, FormatConfigSection } from "./StepFormatAndRules";
import {
  ImportOptionsPanel,
  ReplaceConfirmDialog,
  StepCommit,
  type CommitProgressState,
  type DuplicatePolicy,
} from "./StepImportOptionsAndCommit";
import { StepSourceInput } from "./StepSourceInput";
import { VirtualizedPreviewList } from "./VirtualizedPreviewList";

interface ParseApiResponse {
  data?: ExtendedBatchPreviewPayload;
  error?: { code: string; message: string };
}

interface CommitApiResponse {
  data?: {
    importJobId: string | null;
    importedCount: number;
    skippedCount: number;
    replacedCount: number;
    totalSetQuestions: number;
    idempotentReplay: boolean;
  };
  error?: { code: string; message: string };
}

interface ExistingBankMatchSnapshot {
  meta: QuestionDuplicateMeta;
  promptSnapshot: string;
  optionsSnapshot: string;
  group?: DuplicateGroup;
}

export interface ImportWizardProps {
  studySetId: string;
  studySetTitle: string;
  existingQuestionCount?: number;
}

const EMPTY_MAPPING: ColumnMapping = {
  prompt: null,
  correctAnswer: null,
};

const EMPTY_SUMMARY: ImportPreviewSummary = {
  totalDetected: 0,
  validCount: 0,
  warningCount: 0,
  errorCount: 0,
  duplicateCount: 0,
  missingAnswerCount: 0,
  conflictCount: 0,
};

const EMPTY_COUNTS: SmartReviewCounts = computeSmartReviewCounts([]);

const IDLE_COMMIT_PROGRESS: CommitProgressState = {
  status: "idle",
  completedChunks: 0,
  totalChunks: 0,
  importedCount: 0,
  skippedCount: 0,
  replacedCount: 0,
  totalSetQuestions: 0,
  errorMessage: null,
};

const PERMANENT_VALIDATION_ERROR_CODES = new Set([
  "LEGACY_DOC_UNSUPPORTED",
  "MACRO_FILE_REJECTED",
  "UNSUPPORTED_EXTENSION",
  "EMPTY_FILE",
  "FILE_TOO_LARGE",
  "INCOMPATIBLE_FORMAT_GROUP",
]);

function hasAnyMapping(mapping: ColumnMapping | undefined): boolean {
  if (!mapping) return false;
  return Boolean(
    mapping.prompt ||
      mapping.correctAnswer ||
      mapping.optionA ||
      mapping.optionB ||
      mapping.backText,
  );
}

function resolveActiveGroupFromQueue(
  queue: readonly BatchFileItem[],
): ImportFormatGroup | null {
  for (const item of queue) {
    if (
      item.status !== "error" &&
      item.status !== "cancelled" &&
      item.status !== "duplicate_file" &&
      item.formatGroup !== null
    ) {
      return item.formatGroup;
    }
  }
  return null;
}

function snapshotExistingBankMatches(
  questions: readonly ParsedQuestion[],
  groups: readonly DuplicateGroup[],
): Map<string, ExistingBankMatchSnapshot> {
  const groupMap = new Map<string, DuplicateGroup>();
  for (const g of groups) {
    if (g.scope === "existing_bank") {
      groupMap.set(g.groupId, g);
    }
  }
  const snapshots = new Map<string, ExistingBankMatchSnapshot>();
  for (const q of questions) {
    if (q.duplicateMeta?.scope === "existing_bank" && q.duplicateMeta.kind !== "none") {
      snapshots.set(q.tempId, {
        meta: q.duplicateMeta,
        promptSnapshot: q.prompt,
        optionsSnapshot: q.options.map((o) => o.content).join("|"),
        group: q.duplicateMeta.groupId
          ? groupMap.get(q.duplicateMeta.groupId)
          : undefined,
      });
    }
  }
  return snapshots;
}

function restoreUnchangedExistingBankMatches(
  analyzedQuestions: readonly ParsedQuestion[],
  analyzedGroups: readonly DuplicateGroup[],
  snapshots: ReadonlyMap<string, ExistingBankMatchSnapshot>,
): { questions: ParsedQuestion[]; duplicateGroups: DuplicateGroup[] } {
  if (snapshots.size === 0) {
    return {
      questions: [...analyzedQuestions],
      duplicateGroups: [...analyzedGroups],
    };
  }

  const nextGroups = [...analyzedGroups];
  const addedGroupIds = new Set(nextGroups.map((g) => g.groupId));

  const nextQuestions = analyzedQuestions.map((q) => {
    if (q.duplicateMeta && q.duplicateMeta.kind !== "none") {
      return q;
    }
    const snap = snapshots.get(q.tempId);
    if (!snap) return q;
    if (
      q.prompt !== snap.promptSnapshot ||
      q.options.map((o) => o.content).join("|") !== snap.optionsSnapshot
    ) {
      return q;
    }

    let resolvedGroupId = snap.meta.groupId;
    if (snap.group) {
      let targetGroupId = snap.group.groupId;
      if (addedGroupIds.has(targetGroupId)) {
        targetGroupId = `existing-${snap.group.groupId}`;
      }
      if (!addedGroupIds.has(targetGroupId)) {
        addedGroupIds.add(targetGroupId);
        nextGroups.push({
          ...snap.group,
          groupId: targetGroupId,
        });
      }
      resolvedGroupId = targetGroupId;
    }

    const restoredMeta: QuestionDuplicateMeta = {
      ...snap.meta,
      ...(resolvedGroupId ? { groupId: resolvedGroupId } : {}),
    };

    const revalidated = validateParsedQuestion(
      {
        ...q,
        isDuplicate:
          restoredMeta.kind === "exact_duplicate" ? true : q.isDuplicate,
        duplicateMeta: restoredMeta,
      },
      q.index,
      {
        isDuplicate:
          restoredMeta.kind === "exact_duplicate" ? true : q.isDuplicate,
        duplicateReason: restoredMeta.reason,
      },
    );
    return revalidated;
  });

  return {
    questions: nextQuestions,
    duplicateGroups: nextGroups,
  };
}

function collectStagedPathsFromQuestions(
  questions: readonly ParsedQuestion[],
): string[] {
  const paths = new Set<string>();
  for (const q of questions) {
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

const BATCH_REVALIDATE_DEBOUNCE_MS = 300;

export function ImportWizard({
  studySetId,
  studySetTitle,
  existingQuestionCount = 0,
}: ImportWizardProps) {
  const { locale } = useI18n();
  const vi = locale !== "en";
  const queryClient = useQueryClient();
  const steps = React.useMemo(() => getImportStepLabels(locale), [locale]);

  const [step, setStep] = React.useState<1 | 2 | 3>(1);
  const [sourceMode, setSourceMode] = React.useState<"file" | "paste">("file");
  const [queuedFiles, setQueuedFiles] = React.useState<BatchFileItem[]>([]);
  const [activeGroup, setActiveGroup] = React.useState<ImportFormatGroup | null>(
    null,
  );
  const [rawText, setRawText] = React.useState("");
  const [parseStage, setParseStage] = React.useState<BatchParseStage>("idle");

  // Parse configuration state (housed inside Step 2 collapsible Advanced Options)
  const [detectedFormat, setDetectedFormat] =
    React.useState<ImportFormat>("eduquiz_txt");
  const [formatOverride, setFormatOverride] = React.useState<
    ImportFormat | undefined
  >(undefined);
  const [sheetNames, setSheetNames] = React.useState<string[] | undefined>(
    undefined,
  );
  const [selectedSheet, setSelectedSheet] = React.useState<string | undefined>(
    undefined,
  );
  const [hasHeaderRow, setHasHeaderRow] = React.useState<boolean>(true);
  const [headerRowCount, setHeaderRowCount] = React.useState<1 | 2 | undefined>(
    undefined,
  );
  const [detectedColumns, setDetectedColumns] = React.useState<
    string[] | undefined
  >(undefined);
  const [sampleRows, setSampleRows] = React.useState<string[][] | undefined>(
    undefined,
  );
  const [columnMapping, setColumnMapping] =
    React.useState<ColumnMapping>(EMPTY_MAPPING);
  const [termDelimiter, setTermDelimiter] = React.useState<string>("\\t");
  const [cardDelimiter, setCardDelimiter] = React.useState<string>("\\n");
  const [csvDelimiter, setCsvDelimiter] = React.useState<string>("");
  const [pdfPageRange, setPdfPageRange] = React.useState<string>("");
  const [pdfTwoColumn, setPdfTwoColumn] = React.useState<boolean>(false);
  const [isScannedPdf, setIsScannedPdf] = React.useState<boolean>(false);
  const [pdfPageCount, setPdfPageCount] = React.useState<number | undefined>(
    undefined,
  );
  const [answerRule, setAnswerRule] = React.useState<AnswerRule>({
    mode: "auto",
  });
  const [advancedOpen, setAdvancedOpen] = React.useState<boolean>(false);

  // Parsed preview & Smart Review state
  const [questions, setQuestions] = React.useState<ParsedQuestion[]>([]);
  const [summary, setSummary] =
    React.useState<ImportPreviewSummary>(EMPTY_SUMMARY);
  const [smartCounts, setSmartCounts] =
    React.useState<SmartReviewCounts>(EMPTY_COUNTS);
  const [duplicateGroups, setDuplicateGroups] = React.useState<
    DuplicateGroup[]
  >([]);
  const [detectedChapters, setDetectedChapters] = React.useState<string[]>([]);
  const [fileSizeBytes, setFileSizeBytes] = React.useState<number>(0);
  const [parsedFileName, setParsedFileName] =
    React.useState<string>("import.txt");

  // Import save options (inside Step 2 collapsible Advanced Options)
  const [mode, setMode] = React.useState<"append" | "replace">("append");
  const [duplicatePolicy, setDuplicatePolicy] =
    React.useState<DuplicatePolicy>("skip");
  const [skipInvalidRows, setSkipInvalidRows] = React.useState<boolean>(false);
  const [defaultChapter, setDefaultChapter] = React.useState<string>("");
  const [defaultTagsText, setDefaultTagsText] = React.useState<string>("");
  const [confirmReplaceOpen, setConfirmReplaceOpen] =
    React.useState<boolean>(false);
  const [pendingPartialCommitOnly, setPendingPartialCommitOnly] =
    React.useState<boolean>(false);

  // Loading & Error states
  const [isParsing, setIsParsing] = React.useState(false);
  const [isCommitting, setIsCommitting] = React.useState(false);
  const [parseError, setParseError] = React.useState<string | null>(null);

  // Step 3 commit progress state
  const [commitProgress, setCommitProgress] =
    React.useState<CommitProgressState>(IDLE_COMMIT_PROGRESS);
  const hasUnsavedWork =
    commitProgress.status !== "completed" &&
    (isCommitting || isParsing || rawText.trim().length > 0 || queuedFiles.length > 0 || questions.length > 0);
  const navigationGuard = useUnsavedNavigation(hasUnsavedWork);

  // Refs for lifecycle, concurrency, and race guards
  const batchIdRef = React.useRef<string>(crypto.randomUUID());
  const commitBatchIdRef = React.useRef<string>(crypto.randomUUID());
  const queuedFilesRef = React.useRef<BatchFileItem[]>(queuedFiles);
  const activeGroupRef = React.useRef<ImportFormatGroup | null>(activeGroup);
  const latestQuestionsRef = React.useRef<ParsedQuestion[]>(questions);
  const previewsByFileIdRef = React.useRef<
    Record<string, ExtendedBatchPreviewPayload>
  >({});
  const existingBankMatchesRef = React.useRef<
    Map<string, ExistingBankMatchSnapshot>
  >(new Map());
  const stagedTempPathsRef = React.useRef<Set<string>>(new Set());
  const batchControllerRef = React.useRef<BatchPipelineController | null>(null);
  const pasteAbortControllerRef = React.useRef<AbortController | null>(null);
  const parseRequestIdRef = React.useRef<number>(0);
  const analysisRunnerRef = React.useRef<BatchAnalysisRunner | null>(null);
  const objectUrlPoolRef = React.useRef<ObjectUrlPool | null>(null);
  const revalidateTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const committingRef = React.useRef<boolean>(false);
  const lastCommitSkipInvalidRef = React.useRef<boolean>(false);
  const commitSucceededRef = React.useRef<boolean>(false);
  const commitSessionRef = React.useRef<{
    batchId: string;
    importJobId?: string;
    completedChunks: number;
    totalImported: number;
    totalSkipped: number;
    totalReplaced: number;
    finalSetTotal: number;
  } | null>(null);

  const step2AddInputRef = React.useRef<HTMLInputElement | null>(null);
  const handoffFilesRef = React.useRef<File[] | null>(null);
  const handoffStartedRef = React.useRef<boolean>(false);

  // Step-transition focus management
  const previousStepRef = React.useRef<number>(step);
  const pendingFocusStepRef = React.useRef<number | null>(null);
  const stepHeadingElRef = React.useRef<HTMLHeadingElement | null>(null);
  const stepHeadingStepRef = React.useRef<number>(step);

  const getAnalysisRunner = React.useCallback((): BatchAnalysisRunner => {
    if (analysisRunnerRef.current === null) {
      analysisRunnerRef.current = createBatchAnalysisRunner();
    }
    return analysisRunnerRef.current;
  }, []);

  const getObjectUrlPool = React.useCallback((): ObjectUrlPool => {
    if (objectUrlPoolRef.current === null) {
      objectUrlPoolRef.current = createObjectUrlPool();
    }
    return objectUrlPoolRef.current;
  }, []);

  const handleStepHeadingMount = React.useCallback(
    (el: HTMLHeadingElement | null) => {
      if (el) {
        const targetStep = Number(el.dataset.importStep ?? 0);
        stepHeadingElRef.current = el;
        stepHeadingStepRef.current = targetStep;
        if (pendingFocusStepRef.current === targetStep) {
          pendingFocusStepRef.current = null;
          requestAnimationFrame(() => {
            el.focus();
          });
        }
      } else {
        stepHeadingElRef.current = null;
      }
    },
    [],
  );

  React.useEffect(() => {
    if (previousStepRef.current === step) return;
    previousStepRef.current = step;
    if (stepHeadingElRef.current && stepHeadingStepRef.current === step) {
      pendingFocusStepRef.current = null;
      const el = stepHeadingElRef.current;
      const rafId = requestAnimationFrame(() => el.focus());
      return () => cancelAnimationFrame(rafId);
    }
    pendingFocusStepRef.current = step;
  }, [step]);

  React.useEffect(() => {
    queuedFilesRef.current = queuedFiles;
  }, [queuedFiles]);

  React.useEffect(() => {
    activeGroupRef.current = activeGroup;
  }, [activeGroup]);

  React.useEffect(() => {
    latestQuestionsRef.current = questions;
  }, [questions]);

  React.useEffect(() => {
    // Lazily ensure pool is available for any manual cleanup tracking
    getObjectUrlPool();
    return () => {
      if (revalidateTimerRef.current) {
        clearTimeout(revalidateTimerRef.current);
      }
      pasteAbortControllerRef.current?.abort();
      if (batchControllerRef.current && !batchControllerRef.current.isCancelled()) {
        // Abort any in-flight batch parse requests on unmount; do not clean up committed temp paths
        if (!commitSucceededRef.current) {
          void batchControllerRef.current.cancelBatch();
        }
      }
      analysisRunnerRef.current?.dispose();
      analysisRunnerRef.current = null;
      objectUrlPoolRef.current?.revokeAll();
    };
  }, [getObjectUrlPool]);

  const applyAnalysisState = React.useCallback(
    (result: {
      questions: ParsedQuestion[];
      duplicateGroups: DuplicateGroup[];
      counts: SmartReviewCounts;
      summary: ImportPreviewSummary;
      detectedChapters: string[];
    }) => {
      const restored = restoreUnchangedExistingBankMatches(
        result.questions,
        result.duplicateGroups,
        existingBankMatchesRef.current,
      );
      const nextSummary =
        restored.questions === result.questions
          ? result.summary
          : computeImportSummary(restored.questions);
      const nextCounts =
        restored.questions === result.questions
          ? result.counts
          : computeSmartReviewCounts(restored.questions);

      latestQuestionsRef.current = restored.questions;
      setQuestions(restored.questions);
      setDuplicateGroups(restored.duplicateGroups);
      setSummary(nextSummary);
      setSmartCounts(nextCounts);
      setDetectedChapters(result.detectedChapters);
      return restored.questions;
    },
    [],
  );

  const scheduleWorkerAnalysis = React.useCallback(() => {
    if (revalidateTimerRef.current) {
      clearTimeout(revalidateTimerRef.current);
    }
    revalidateTimerRef.current = setTimeout(() => {
      revalidateTimerRef.current = null;
      const runner = getAnalysisRunner();
      void runner
        .run({ questions: latestQuestionsRef.current })
        .then((res) => {
          applyAnalysisState(res);
        })
        .catch((err) => {
          if (err instanceof BatchAnalysisCancelledError) return;
        });
    }, BATCH_REVALIDATE_DEBOUNCE_MS);
  }, [applyAnalysisState, getAnalysisRunner]);

  const flushBatchRevalidation = React.useCallback((): ParsedQuestion[] => {
    if (revalidateTimerRef.current) {
      clearTimeout(revalidateTimerRef.current);
      revalidateTimerRef.current = null;
      getAnalysisRunner().cancel();
      const analyzed = runBatchAnalysisDirect({
        questions: latestQuestionsRef.current,
      });
      return applyAnalysisState(analyzed);
    }
    return latestQuestionsRef.current;
  }, [applyAnalysisState, getAnalysisRunner]);

  const buildCurrentImportOptions = React.useCallback(
    (overrideOpts?: Partial<ImportOptions>, resetMapping?: boolean): ImportOptions => {
      const effectiveMapping = resetMapping
        ? undefined
        : overrideOpts && "columnMapping" in overrideOpts
          ? overrideOpts.columnMapping
          : hasAnyMapping(columnMapping)
            ? columnMapping
            : undefined;

      return {
        formatOverride:
          overrideOpts && "formatOverride" in overrideOpts
            ? overrideOpts.formatOverride
            : formatOverride,
        sheetName:
          overrideOpts && "sheetName" in overrideOpts
            ? overrideOpts.sheetName
            : selectedSheet,
        hasHeaderRow:
          overrideOpts && "hasHeaderRow" in overrideOpts
            ? overrideOpts.hasHeaderRow
            : hasHeaderRow,
        headerRowCount:
          overrideOpts && "headerRowCount" in overrideOpts
            ? overrideOpts.headerRowCount
            : headerRowCount,
        answerRule:
          overrideOpts && "answerRule" in overrideOpts
            ? overrideOpts.answerRule
            : answerRule,
        columnMapping: effectiveMapping,
        csvDelimiter:
          overrideOpts && "csvDelimiter" in overrideOpts
            ? overrideOpts.csvDelimiter
            : csvDelimiter || undefined,
        termDelimiter:
          overrideOpts && "termDelimiter" in overrideOpts
            ? overrideOpts.termDelimiter
            : termDelimiter,
        cardDelimiter:
          overrideOpts && "cardDelimiter" in overrideOpts
            ? overrideOpts.cardDelimiter
            : cardDelimiter,
        pdfPageRange:
          overrideOpts && "pdfPageRange" in overrideOpts
            ? overrideOpts.pdfPageRange
            : pdfPageRange.trim() || undefined,
        pdfTwoColumn:
          overrideOpts && "pdfTwoColumn" in overrideOpts
            ? overrideOpts.pdfTwoColumn
            : pdfTwoColumn,
        preserveMediaPreviews: true,
      };
    },
    [
      answerRule,
      cardDelimiter,
      columnMapping,
      csvDelimiter,
      formatOverride,
      hasHeaderRow,
      headerRowCount,
      pdfPageRange,
      pdfTwoColumn,
      selectedSheet,
      termDelimiter,
    ],
  );

  const syncBatchHeaderMetadata = React.useCallback(
    (
      doneFiles: readonly BatchFileItem[],
      previews: Record<string, ExtendedBatchPreviewPayload>,
      totalQsCount: number,
      totalErrors: number,
      totalMissingAns: number,
    ) => {
      const firstDone = doneFiles[0];
      const firstPreview = firstDone ? previews[firstDone.id] : undefined;

      if (firstPreview) {
        setDetectedFormat(firstPreview.format);
        setSheetNames(firstPreview.sheetNames);
        setSelectedSheet(firstPreview.selectedSheet);
        setHeaderRowCount(firstPreview.headerRowCount);
        setDetectedColumns(firstPreview.detectedColumns);
        setSampleRows(firstPreview.sampleRows);
        if (firstPreview.suggestedMapping && !hasAnyMapping(columnMapping)) {
          setColumnMapping(firstPreview.suggestedMapping);
        }
        setIsScannedPdf(Boolean(firstPreview.isScannedPdf));
        setPdfPageCount(firstPreview.pdfPageCount);
      }

      const totalSize = doneFiles.reduce((sum, f) => sum + f.sizeBytes, 0);
      setFileSizeBytes(totalSize);

      if (doneFiles.length === 1) {
        setParsedFileName(doneFiles[0].name);
      } else if (doneFiles.length > 1) {
        setParsedFileName(
          vi
            ? `${doneFiles.length} tệp (${doneFiles[0].name}…)`
            : `${doneFiles.length} files (${doneFiles[0].name}…)`,
        );
      }

      const needsAdvanced =
        Boolean(firstPreview?.isScannedPdf) ||
        totalQsCount === 0 ||
        (totalMissingAns > 0 && totalQsCount === totalErrors);
      setAdvancedOpen(needsAdvanced);
    },
    [columnMapping, vi],
  );

  const handleFilePatch = React.useCallback(
    (
      fileId: string,
      patch: Partial<BatchFileItem>,
      preview?: ExtendedBatchPreviewPayload,
    ) => {
      if (preview) {
        previewsByFileIdRef.current[fileId] = preview;
      }
      setQueuedFiles((prev) => {
        const next = prev.map((item) =>
          item.id === fileId ? { ...item, ...patch } : item,
        );
        queuedFilesRef.current = next;
        return next;
      });
    },
    [],
  );

  const executeBatchParse = React.useCallback(
    async (
      filesToParse: readonly BatchFileItem[],
      opts?: {
        importOptions?: ImportOptions;
        resetMapping?: boolean;
        moveToStep2?: boolean;
      },
    ) => {
      if (filesToParse.length === 0) return;

      const requestId = ++parseRequestIdRef.current;
      pasteAbortControllerRef.current?.abort();
      if (batchControllerRef.current && !batchControllerRef.current.isCancelled()) {
        await batchControllerRef.current.cancelBatch();
      }

      const runBatchId = crypto.randomUUID();
      batchIdRef.current = runBatchId;
      const controller = createBatchPipelineController(runBatchId);
      batchControllerRef.current = controller;
      commitSucceededRef.current = false;

      setIsParsing(true);
      setParseStage("parsing");
      setParseError(null);
      setSourceMode("file");

      const effectiveOptions =
        opts?.importOptions ??
        buildCurrentImportOptions(undefined, opts?.resetMapping);

      try {
        const result = await runBatchParsePipeline({
          batchId: runBatchId,
          files: filesToParse,
          studySetId,
          options: effectiveOptions,
          controller,
          analysisRunner: getAnalysisRunner(),
          onFileUpdate: handleFilePatch,
          onStageChange: (stage) => {
            if (parseRequestIdRef.current === requestId) {
              setParseStage(stage);
            }
          },
        });

        if (
          parseRequestIdRef.current !== requestId ||
          result.cancelled ||
          controller.isCancelled()
        ) {
          return;
        }

        for (const p of result.stagedTempMediaPaths) {
          stagedTempPathsRef.current.add(p);
        }

        previewsByFileIdRef.current = {
          ...previewsByFileIdRef.current,
          ...result.previewsByFileId,
        };

        const resultById = new Map(result.files.map((f) => [f.id, f]));
        const nextQueue = queuedFilesRef.current.map(
          (item) => resultById.get(item.id) ?? item,
        );
        queuedFilesRef.current = nextQueue;
        setQueuedFiles(nextQueue);
        const resolvedGroup = resolveActiveGroupFromQueue(nextQueue);
        activeGroupRef.current = resolvedGroup;
        setActiveGroup(resolvedGroup);

        const doneFiles = result.files.filter((f) => f.status === "done");
        const failedFiles = result.files.filter((f) => f.status === "error");

        existingBankMatchesRef.current = snapshotExistingBankMatches(
          result.questions,
          result.duplicateGroups,
        );
        latestQuestionsRef.current = result.questions;
        setQuestions(result.questions);
        setDuplicateGroups(result.duplicateGroups);
        setSummary(result.summary);
        setSmartCounts(result.counts);
        setDetectedChapters(result.detectedChapters);

        commitBatchIdRef.current = crypto.randomUUID();
        commitSessionRef.current = null;

        if (doneFiles.length === 0) {
          const firstErr = failedFiles[0];
          const msg = firstErr
            ? localizeBatchFileError(
                firstErr.errorCode,
                firstErr.errorMessage,
                firstErr.name,
                locale,
              )
            : vi
              ? "Không thể đọc tệp đã chọn. Vui lòng kiểm tra định dạng."
              : "Failed to parse selected files.";
          setParseError(msg);
          toast.error(msg);
          return;
        }

        syncBatchHeaderMetadata(
          doneFiles,
          result.previewsByFileId,
          result.summary.totalDetected,
          result.summary.errorCount,
          result.summary.missingAnswerCount,
        );

        if (failedFiles.length > 0) {
          toast.warning(
            vi
              ? `Đã đọc ${doneFiles.length} tệp (${failedFiles.length} tệp lỗi — bạn có thể thử lại bên dưới).`
              : `Parsed ${doneFiles.length} file(s), ${failedFiles.length} failed — you can retry failed files.`,
          );
        }

        if (opts?.moveToStep2 !== false) {
          setStep(2);
        }
      } catch (err) {
        if (parseRequestIdRef.current !== requestId || controller.isCancelled()) {
          return;
        }
        const msg =
          err instanceof Error
            ? err.message
            : vi
              ? "Lỗi kết nối khi phân tích tệp."
              : "Network error while parsing files.";
        setParseError(msg);
        toast.error(msg);
      } finally {
        if (parseRequestIdRef.current === requestId) {
          setIsParsing(false);
        }
      }
    },
    [
      buildCurrentImportOptions,
      getAnalysisRunner,
      handleFilePatch,
      locale,
      studySetId,
      syncBatchHeaderMetadata,
      vi,
    ],
  );

  // Add/validate files onto Step 1 queue (staging before user clicks Analyze)
  const handleQueueFiles = React.useCallback(
    async (incoming: File[]) => {
      if (incoming.length === 0) return;
      setParseError(null);
      const validated = await validateQueuedFiles(
        incoming,
        queuedFilesRef.current,
        activeGroupRef.current,
      );

      const nextQueue = [
        ...queuedFilesRef.current,
        ...validated.accepted,
        ...validated.rejected,
      ];
      queuedFilesRef.current = nextQueue;
      setQueuedFiles(nextQueue);
      activeGroupRef.current = validated.activeGroup;
      setActiveGroup(validated.activeGroup);

      if (validated.rejected.length > 0) {
        const firstRejected = validated.rejected[0];
        toast.error(
          localizeBatchFileError(
            firstRejected.errorCode,
            firstRejected.errorMessage,
            firstRejected.name,
            locale,
          ),
        );
      }
    },
    [locale],
  );

  // Add more files directly from Step 2 while preserving existing edits!
  const handleAddMoreFilesInStep2 = React.useCallback(
    async (incoming: File[]) => {
      if (incoming.length === 0 || isParsing || isCommitting) return;

      const validated = await validateQueuedFiles(
        incoming,
        queuedFilesRef.current,
        activeGroupRef.current,
      );

      if (validated.rejected.length > 0) {
        const firstRejected = validated.rejected[0];
        toast.error(
          localizeBatchFileError(
            firstRejected.errorCode,
            firstRejected.errorMessage,
            firstRejected.name,
            locale,
          ),
        );
      }

      if (validated.accepted.length === 0) {
        if (validated.rejected.length > 0) {
          const nextQ = [...queuedFilesRef.current, ...validated.rejected];
          queuedFilesRef.current = nextQ;
          setQueuedFiles(nextQ);
        }
        return;
      }

      const fileIndexOffset = queuedFilesRef.current.length;
      const nextQueue = [
        ...queuedFilesRef.current,
        ...validated.accepted,
        ...validated.rejected,
      ];
      queuedFilesRef.current = nextQueue;
      setQueuedFiles(nextQueue);
      activeGroupRef.current = validated.activeGroup;
      setActiveGroup(validated.activeGroup);

      const preservedEdited = flushBatchRevalidation();
      const requestId = ++parseRequestIdRef.current;
      const controller =
        batchControllerRef.current && !batchControllerRef.current.isCancelled()
          ? batchControllerRef.current
          : createBatchPipelineController(batchIdRef.current);
      batchControllerRef.current = controller;

      setIsParsing(true);
      setParseStage("parsing");

      try {
        const addedResult = await runBatchParsePipeline({
          batchId: batchIdRef.current,
          files: validated.accepted,
          studySetId,
          options: buildCurrentImportOptions(),
          controller,
          analysisRunner: getAnalysisRunner(),
          onFileUpdate: handleFilePatch,
          onStageChange: (stage) => {
            if (parseRequestIdRef.current === requestId) {
              setParseStage(stage);
            }
          },
        });

        if (
          parseRequestIdRef.current !== requestId ||
          addedResult.cancelled ||
          controller.isCancelled()
        ) {
          return;
        }

        for (const p of addedResult.stagedTempMediaPaths) {
          stagedTempPathsRef.current.add(p);
        }
        previewsByFileIdRef.current = {
          ...previewsByFileIdRef.current,
          ...addedResult.previewsByFileId,
        };

        const resultById = new Map(addedResult.files.map((f) => [f.id, f]));
        const syncedQueue = queuedFilesRef.current.map(
          (item) => resultById.get(item.id) ?? item,
        );
        queuedFilesRef.current = syncedQueue;
        setQueuedFiles(syncedQueue);

        const newExistingSnapshots = snapshotExistingBankMatches(
          addedResult.questions,
          addedResult.duplicateGroups,
        );
        for (const [k, v] of newExistingSnapshots.entries()) {
          existingBankMatchesRef.current.set(k, v);
        }

        const newQuestionsShifted = addedResult.questions.map((q) => ({
          ...q,
          source: q.source
            ? {
                ...q.source,
                fileIndex: (q.source.fileIndex ?? 0) + fileIndexOffset,
              }
            : undefined,
        }));

        const mergedQuestions = [...preservedEdited, ...newQuestionsShifted].map(
          (q, idx) => ({ ...q, index: idx }),
        );

        const analyzed = await getAnalysisRunner().run({
          questions: mergedQuestions,
        });
        if (parseRequestIdRef.current !== requestId) return;

        applyAnalysisState(analyzed);
        commitBatchIdRef.current = crypto.randomUUID();
        commitSessionRef.current = null;

        const doneFiles = syncedQueue.filter((f) => f.status === "done");
        syncBatchHeaderMetadata(
          doneFiles,
          previewsByFileIdRef.current,
          analyzed.summary.totalDetected,
          analyzed.summary.errorCount,
          analyzed.summary.missingAnswerCount,
        );

        toast.success(
          vi
            ? `Đã thêm ${newQuestionsShifted.length.toLocaleString()} câu hỏi từ ${validated.accepted.length} tệp mới.`
            : `Added ${newQuestionsShifted.length.toLocaleString()} question(s) from ${validated.accepted.length} new file(s).`,
        );
      } catch (err) {
        if (parseRequestIdRef.current !== requestId || controller.isCancelled()) {
          return;
        }
        toast.error(
          err instanceof Error
            ? err.message
            : vi
              ? "Không thể đọc tệp mới thêm."
              : "Failed to parse added files.",
        );
      } finally {
        if (parseRequestIdRef.current === requestId) {
          setIsParsing(false);
        }
      }
    },
    [
      applyAnalysisState,
      buildCurrentImportOptions,
      flushBatchRevalidation,
      getAnalysisRunner,
      handleFilePatch,
      isCommitting,
      isParsing,
      locale,
      studySetId,
      syncBatchHeaderMetadata,
      vi,
    ],
  );

  // Auto-consume pre-selected File(s) handed off from `/import` on mount and auto-start batch parsing
  const autoStartHandoff = React.useCallback(
    async (pendingFiles: File[]) => {
      const validated = await validateQueuedFiles(pendingFiles, [], null);
      const combined = [...validated.accepted, ...validated.rejected];
      queuedFilesRef.current = combined;
      setQueuedFiles(combined);
      activeGroupRef.current = validated.activeGroup;
      setActiveGroup(validated.activeGroup);

      if (validated.rejected.length > 0) {
        const firstRejected = validated.rejected[0];
        toast.error(
          localizeBatchFileError(
            firstRejected.errorCode,
            firstRejected.errorMessage,
            firstRejected.name,
            locale,
          ),
        );
      }

      if (validated.accepted.length > 0) {
        await executeBatchParse(validated.accepted, {
          resetMapping: true,
          moveToStep2: true,
        });
      }
    },
    [executeBatchParse, locale],
  );

  const autoStartHandoffRef = React.useRef(autoStartHandoff);
  React.useEffect(() => {
    autoStartHandoffRef.current = autoStartHandoff;
  }, [autoStartHandoff]);

  React.useEffect(() => {
    if (!handoffFilesRef.current) {
      const multi = consumePendingImportFiles(studySetId);
      if (multi.length > 0) {
        handoffFilesRef.current = multi;
      } else {
        const single = consumePendingImportFile(studySetId);
        if (single) {
          handoffFilesRef.current = [single];
        }
      }
    }

    const pending = handoffFilesRef.current;
    if (!pending || pending.length === 0 || handoffStartedRef.current) {
      return;
    }

    handoffStartedRef.current = true;
    let active = true;
    void autoStartHandoffRef.current?.(pending).then(() => {
      if (active) {
        handoffFilesRef.current = null;
      }
    });

    return () => {
      active = false;
      if (handoffFilesRef.current) {
        handoffStartedRef.current = false;
      }
    };
  }, [studySetId]);

  const handleRemoveFile = React.useCallback((fileId: string) => {
    setQueuedFiles((prev) => {
      const next = prev.filter((item) => item.id !== fileId);
      queuedFilesRef.current = next;
      const nextGroup = resolveActiveGroupFromQueue(next);
      activeGroupRef.current = nextGroup;
      setActiveGroup(nextGroup);
      return next;
    });
    delete previewsByFileIdRef.current[fileId];
    setParseError(null);
  }, []);

  const handleClearAllFiles = React.useCallback(() => {
    setQueuedFiles([]);
    queuedFilesRef.current = [];
    activeGroupRef.current = null;
    setActiveGroup(null);
    previewsByFileIdRef.current = {};
    setFormatOverride(undefined);
    setSelectedSheet(undefined);
    setHeaderRowCount(undefined);
    setColumnMapping(EMPTY_MAPPING);
    setParseError(null);
  }, []);

  const handleCancelBatch = React.useCallback(async () => {
    parseRequestIdRef.current += 1;
    pasteAbortControllerRef.current?.abort();
    getAnalysisRunner().cancel();
    getObjectUrlPool().revokeAll();

    const ctrl = batchControllerRef.current;
    const cleanupPromise = ctrl ? ctrl.cancelBatch() : Promise.resolve({ cleanedCount: 0 });

    const nextQueue = queuedFilesRef.current.map((item) =>
      item.status === "validating" ||
      item.status === "uploading" ||
      item.status === "parsing" ||
      item.status === "queued" ||
      item.status === "done"
        ? {
            ...item,
            status: "cancelled" as const,
            progress: 0,
            stageLabel: "cancelled",
            errorCode: "BATCH_CANCELLED",
          }
        : item,
    );
    queuedFilesRef.current = nextQueue;
    setQueuedFiles(nextQueue);
    const nextGroup = resolveActiveGroupFromQueue(nextQueue);
    activeGroupRef.current = nextGroup;
    setActiveGroup(nextGroup);
    setFormatOverride(undefined);
    setSelectedSheet(undefined);
    setHeaderRowCount(undefined);
    setColumnMapping(EMPTY_MAPPING);

    stagedTempPathsRef.current.clear();
    setIsParsing(false);
    setParseStage("cancelled");

    await cleanupPromise;
  }, [getAnalysisRunner, getObjectUrlPool]);

  const handleRetryFile = React.useCallback(
    async (fileId: string) => {
      const targetIndex = queuedFilesRef.current.findIndex(
        (f) => f.id === fileId,
      );
      if (targetIndex === -1) return;
      const targetFile = queuedFilesRef.current[targetIndex];
      if (PERMANENT_VALIDATION_ERROR_CODES.has(targetFile.errorCode ?? "")) {
        return;
      }

      const requestId = ++parseRequestIdRef.current;
      const controller =
        batchControllerRef.current && !batchControllerRef.current.isCancelled()
          ? batchControllerRef.current
          : createBatchPipelineController(batchIdRef.current);
      batchControllerRef.current = controller;

      setIsParsing(true);
      setParseStage("parsing");
      setParseError(null);

      try {
        const res = await retryFile({
          batchId: batchIdRef.current,
          fileItem: targetFile,
          fileIndex: targetIndex,
          totalFilesInBatch: queuedFilesRef.current.length,
          existingQuestions: latestQuestionsRef.current,
          studySetId,
          options: buildCurrentImportOptions(),
          controller,
          analysisRunner: getAnalysisRunner(),
          onFileUpdate: handleFilePatch,
        });

        if (parseRequestIdRef.current !== requestId || controller.isCancelled()) {
          return;
        }

        for (const p of res.stagedTempMediaPaths) {
          stagedTempPathsRef.current.add(p);
        }
        if (res.filePreview) {
          previewsByFileIdRef.current[res.fileItem.id] = res.filePreview;
        }

        const nextQueue = queuedFilesRef.current.map((item) =>
          item.id === res.fileItem.id ? res.fileItem : item,
        );
        queuedFilesRef.current = nextQueue;
        setQueuedFiles(nextQueue);
        const resolvedGroup = resolveActiveGroupFromQueue(nextQueue);
        activeGroupRef.current = resolvedGroup;
        setActiveGroup(resolvedGroup);

        const newSnapshots = snapshotExistingBankMatches(
          res.questions,
          res.duplicateGroups,
        );
        existingBankMatchesRef.current = newSnapshots;
        latestQuestionsRef.current = res.questions;
        setQuestions(res.questions);
        setDuplicateGroups(res.duplicateGroups);
        setSummary(res.summary);
        setSmartCounts(res.counts);
        setDetectedChapters(res.detectedChapters);

        if (res.fileItem.status === "done") {
          const doneFiles = nextQueue.filter((f) => f.status === "done");
          syncBatchHeaderMetadata(
            doneFiles,
            previewsByFileIdRef.current,
            res.summary.totalDetected,
            res.summary.errorCount,
            res.summary.missingAnswerCount,
          );
          setParseStage("complete");
          if (step === 1 && res.questions.length > 0) {
            setStep(2);
          }
        } else {
          const errText = localizeBatchFileError(
            res.fileItem.errorCode,
            res.fileItem.errorMessage,
            res.fileItem.name,
            locale,
          );
          setParseError(errText);
          toast.error(errText);
        }
      } finally {
        if (parseRequestIdRef.current === requestId) {
          setIsParsing(false);
        }
      }
    },
    [
      buildCurrentImportOptions,
      getAnalysisRunner,
      handleFilePatch,
      locale,
      step,
      studySetId,
      syncBatchHeaderMetadata,
    ],
  );

  const handleRetryAllFailed = React.useCallback(async () => {
    const failedIds = queuedFilesRef.current
      .filter(
        (f) =>
          f.status === "error" &&
          !PERMANENT_VALIDATION_ERROR_CODES.has(f.errorCode ?? ""),
      )
      .map((f) => f.id);
    for (const id of failedIds) {
      await handleRetryFile(id);
    }
  }, [handleRetryFile]);

  // Parse pasted text or re-parse single/batch files when options change in Step 2
  const runPasteOrReparse = React.useCallback(
    async (
      overrideOpts?: Partial<ImportOptions>,
      control?: { resetMapping?: boolean },
    ): Promise<boolean> => {
      if (sourceMode === "file") {
        const runnableFiles = queuedFilesRef.current.filter(
          (f) => f.status === "queued" || f.status === "done",
        );
        if (runnableFiles.length === 0) return false;

        const runnableGroup = resolveActiveGroupFromQueue(runnableFiles);
        activeGroupRef.current = runnableGroup;
        setActiveGroup(runnableGroup);

        const nextOpts = buildCurrentImportOptions(
          overrideOpts,
          control?.resetMapping,
        );
        await executeBatchParse(runnableFiles, {
          importOptions: nextOpts,
          resetMapping: control?.resetMapping,
          moveToStep2: true,
        });
        return true;
      }

      // Paste text mode
      const requestId = ++parseRequestIdRef.current;
      pasteAbortControllerRef.current?.abort();
      const abortCtrl = new AbortController();
      pasteAbortControllerRef.current = abortCtrl;

      const effectiveOptions = buildCurrentImportOptions(
        overrideOpts,
        control?.resetMapping,
      );

      setIsParsing(true);
      setParseStage("parsing");
      setParseError(null);

      try {
        let response: Response;
        const textBytes = new TextEncoder().encode(rawText);
        if (textBytes.byteLength > VERCEL_SAFE_DIRECT_PAYLOAD_BYTES) {
          const textBlob = new Blob([textBytes], {
            type: "text/plain;charset=utf-8",
          });
          const staged = await uploadFileToTempStorage({
            file: textBlob,
            fileName: "pasted-input.txt",
            purpose: "import",
            contentType: "text/plain",
            studySetId,
          });
          if (
            abortCtrl.signal.aborted ||
            parseRequestIdRef.current !== requestId
          ) {
            return false;
          }
          response = await fetch("/api/import/parse", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: abortCtrl.signal,
            body: JSON.stringify({
              storagePath: staged.storagePath,
              fileName: staged.fileName,
              fileSizeBytes: textBytes.byteLength,
              studySetId,
              options: effectiveOptions,
            }),
          });
        } else {
          response = await fetch("/api/import/parse", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: abortCtrl.signal,
            body: JSON.stringify({
              rawText,
              fileName: "pasted-input.txt",
              studySetId,
              options: effectiveOptions,
            }),
          });
        }

        const payload = (await response.json()) as ParseApiResponse;
        if (
          abortCtrl.signal.aborted ||
          parseRequestIdRef.current !== requestId
        ) {
          return false;
        }
        if (!response.ok || !payload.data) {
          const msg =
            payload.error?.message ??
            (vi
              ? "Không thể đọc dữ liệu. Vui lòng kiểm tra định dạng nội dung."
              : "Failed to read input. Please check your content format.");
          setParseError(msg);
          toast.error(msg);
          return false;
        }

        const data = payload.data;
        const resolvedMapping =
          control?.resetMapping || !hasAnyMapping(columnMapping)
            ? (data.suggestedMapping ?? EMPTY_MAPPING)
            : (effectiveOptions.columnMapping ?? columnMapping);

        setDetectedFormat(data.format);
        setSheetNames(data.sheetNames);
        setSelectedSheet(data.selectedSheet);
        setHeaderRowCount(data.headerRowCount);
        setDetectedColumns(data.detectedColumns);
        setSampleRows(data.sampleRows);
        setColumnMapping(resolvedMapping);
        setIsScannedPdf(Boolean(data.isScannedPdf));
        setPdfPageCount(data.pdfPageCount);
        setFileSizeBytes(data.fileSizeBytes ?? textBytes.byteLength);
        setParsedFileName(data.fileName ?? "pasted-input.txt");
        commitBatchIdRef.current = crypto.randomUUID();
        commitSessionRef.current = null;

        const analyzed = await getAnalysisRunner().run({
          questions: data.questions,
        });
        if (parseRequestIdRef.current !== requestId) return false;

        existingBankMatchesRef.current = snapshotExistingBankMatches(
          analyzed.questions,
          analyzed.duplicateGroups,
        );
        applyAnalysisState(analyzed);
        setParseStage("complete");

        const needsAdvanced =
          Boolean(data.isScannedPdf) ||
          analyzed.summary.totalDetected === 0 ||
          (analyzed.summary.missingAnswerCount > 0 &&
            analyzed.summary.validCount === 0);
        setAdvancedOpen(needsAdvanced);
        setStep(2);
        return true;
      } catch (err) {
        if (
          abortCtrl.signal.aborted ||
          parseRequestIdRef.current !== requestId ||
          (err instanceof DOMException && err.name === "AbortError")
        ) {
          return false;
        }
        const msg =
          err instanceof Error
            ? err.message
            : vi
              ? "Lỗi kết nối khi đọc nội dung."
              : "Network error while reading content.";
        setParseError(msg);
        toast.error(msg);
        return false;
      } finally {
        if (parseRequestIdRef.current === requestId) {
          setIsParsing(false);
        }
      }
    },
    [
      applyAnalysisState,
      buildCurrentImportOptions,
      columnMapping,
      executeBatchParse,
      getAnalysisRunner,
      rawText,
      sourceMode,
      studySetId,
      vi,
    ],
  );

  // O(1) immediate single-item validation + 300ms debounced Web Worker batch analysis
  const handleUpdateQuestion = React.useCallback(
    (tempId: string, updater: (q: ParsedQuestion) => ParsedQuestion) => {
      setQuestions((prev) => {
        const idx = prev.findIndex((q) => q.tempId === tempId);
        if (idx === -1) return prev;
        const nextList = prev.slice();
        const updated = updater(prev[idx]);
        nextList[idx] = validateParsedQuestion(updated, idx, {
          isDuplicate: updated.isDuplicate,
        });
        latestQuestionsRef.current = nextList;
        setSummary(computeImportSummary(nextList));
        setSmartCounts(computeSmartReviewCounts(nextList));
        return nextList;
      });

      scheduleWorkerAnalysis();
    },
    [scheduleWorkerAnalysis],
  );

  const handleDeleteQuestions = React.useCallback(
    (tempIds: string[]) => {
      if (tempIds.length === 0) return;
      const toRemove = new Set(tempIds);
      setQuestions((prev) => {
        const remaining = prev
          .filter((q) => !toRemove.has(q.tempId))
          .map((q, idx) => ({ ...q, index: idx }));
        latestQuestionsRef.current = remaining;
        setSummary(computeImportSummary(remaining));
        setSmartCounts(computeSmartReviewCounts(remaining));
        return remaining;
      });
      scheduleWorkerAnalysis();
    },
    [scheduleWorkerAnalysis],
  );

  const handleDeleteQuestion = React.useCallback(
    (tempId: string) => {
      handleDeleteQuestions([tempId]);
    },
    [handleDeleteQuestions],
  );

  const handleBulkSetExcluded = React.useCallback(
    (tempIds: string[], excluded: boolean) => {
      if (tempIds.length === 0) return;
      const targets = new Set(tempIds);
      setQuestions((prev) => {
        const nextList = prev.map((q) =>
          targets.has(q.tempId) ? { ...q, excluded } : q,
        );
        latestQuestionsRef.current = nextList;
        setSummary(computeImportSummary(nextList));
        setSmartCounts(computeSmartReviewCounts(nextList));
        return nextList;
      });
      scheduleWorkerAnalysis();
    },
    [scheduleWorkerAnalysis],
  );

  const handleMoveMediaToQuestion = React.useCallback(
    (
      sourceTempId: string,
      mediaId: string,
      sourceSlot: "prompt" | string,
      targetQuestionIndex: number,
    ) => {
      setQuestions((prev) => {
        const srcIdx = prev.findIndex((q) => q.tempId === sourceTempId);
        if (
          srcIdx === -1 ||
          targetQuestionIndex < 0 ||
          targetQuestionIndex >= prev.length
        ) {
          return prev;
        }
        const srcQ = prev[srcIdx];
        const moved =
          sourceSlot === "prompt"
            ? (srcQ.promptMedia ?? []).find((m) => m.id === mediaId)
            : sourceSlot === "explanation"
              ? (srcQ.explanationMedia ?? []).find((m) => m.id === mediaId)
              : srcQ.options
                  .find((o) => o.id === sourceSlot)
                  ?.media?.find((m) => m.id === mediaId);
        if (!moved) return prev;

        const cleanMoved = { ...moved, ambiguous: false };
        const nextList = prev.slice();

        const nextSrcPromptMedia = (srcQ.promptMedia ?? []).filter(
          (m) => m.id !== mediaId,
        );
        const nextSrcExplanationMedia = (srcQ.explanationMedia ?? []).filter(
          (m) => m.id !== mediaId,
        );
        const nextSrcOptions = srcQ.options.map((o) => {
          const rem = (o.media ?? []).filter((m) => m.id !== mediaId);
          return { ...o, media: rem.length > 0 ? rem : undefined };
        });
        const srcStillFloating =
          nextSrcPromptMedia.some((m) => m.ambiguous) ||
          nextSrcExplanationMedia.some((m) => m.ambiguous) ||
          nextSrcOptions.some((o) => (o.media ?? []).some((m) => m.ambiguous));

        nextList[srcIdx] = validateParsedQuestion(
          {
            ...srcQ,
            promptMedia:
              nextSrcPromptMedia.length > 0 ? nextSrcPromptMedia : undefined,
            explanationMedia:
              nextSrcExplanationMedia.length > 0
                ? nextSrcExplanationMedia
                : undefined,
            options: nextSrcOptions,
            ambiguousMedia: srcStillFloating ? true : undefined,
            issues: srcStillFloating
              ? srcQ.issues
              : srcQ.issues.filter((i) => i.code !== "AMBIGUOUS_MEDIA_MAPPING"),
          },
          srcIdx,
          { isDuplicate: srcQ.isDuplicate },
        );

        const destQ = nextList[targetQuestionIndex];
        nextList[targetQuestionIndex] = validateParsedQuestion(
          {
            ...destQ,
            promptMedia: [...(destQ.promptMedia ?? []), cleanMoved],
          },
          targetQuestionIndex,
          { isDuplicate: destQ.isDuplicate },
        );

        latestQuestionsRef.current = nextList;
        setSummary(computeImportSummary(nextList));
        setSmartCounts(computeSmartReviewCounts(nextList));
        return nextList;
      });
      scheduleWorkerAnalysis();
    },
    [scheduleWorkerAnalysis],
  );

  const selectedNonExcludedQuestions = React.useMemo(
    () => questions.filter((q) => !q.excluded),
    [questions],
  );

  const validReadyQuestions = React.useMemo(
    () =>
      questions.filter(
        (q) => !q.excluded && !q.issues.some((i) => i.severity === "error"),
      ),
    [questions],
  );

  const readyToImportQuestions = React.useMemo(
    () => (skipInvalidRows ? validReadyQuestions : selectedNonExcludedQuestions),
    [skipInvalidRows, validReadyQuestions, selectedNonExcludedQuestions],
  );

  const blockedByErrors = summary.errorCount > 0 && !skipInvalidRows;

  const executeCommit = React.useCallback(
    async (
      overrideRows?: ParsedQuestion[],
      options?: { skipInvalidRowsOverride?: boolean },
    ) => {
      if (committingRef.current) return;

      const effectiveSkipInvalid =
        options?.skipInvalidRowsOverride ?? skipInvalidRows;
      const flushedAll = flushBatchRevalidation();
      const latestAll =
        overrideRows ??
        flushedAll.filter((q) => {
          if (q.excluded) return false;
          if (effectiveSkipInvalid && q.issues.some((i) => i.severity === "error")) {
            return false;
          }
          return true;
        });

      if (latestAll.length === 0) return;

      committingRef.current = true;
      setIsCommitting(true);
      lastCommitSkipInvalidRef.current = effectiveSkipInvalid;

      const stripTransientPreviewUrls = <
        T extends { previewUrl?: string; thumbUrl?: string },
      >(
        m: T,
      ): Omit<T, "previewUrl" | "thumbUrl"> => {
        const { previewUrl: _unusedPreview, thumbUrl: _unusedThumb, ...rest } = m;
        void _unusedPreview;
        void _unusedThumb;
        return rest;
      };

      const commitPayloadQuestions: ParsedQuestion[] = latestAll.map((q) => ({
        ...q,
        promptMedia: q.promptMedia?.map((m) =>
          stripTransientPreviewUrls(m as typeof m & { previewUrl?: string; thumbUrl?: string }),
        ),
        explanationMedia: q.explanationMedia?.map((m) =>
          stripTransientPreviewUrls(m as typeof m & { previewUrl?: string; thumbUrl?: string }),
        ),
        options: q.options.map((o) => ({
          ...o,
          media: o.media?.map((m) =>
            stripTransientPreviewUrls(m as typeof m & { previewUrl?: string; thumbUrl?: string }),
          ),
        })),
      }));

      // Collect staged tempStoragePath values across the entire batch so the final chunk cleans them once
      const allTempMediaPaths = Array.from(
        new Set([
          ...stagedTempPathsRef.current,
          ...collectStagedPathsFromQuestions(commitPayloadQuestions),
        ]),
      );

      const chunks: ParsedQuestion[][] =
        buildVercelSafeCommitChunks(commitPayloadQuestions);
      const defaultTags = defaultTagsText
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);

      const doneBatchFilesMeta = queuedFilesRef.current
        .filter((f) => f.status === "done")
        .map((f) => ({
          fileId: f.id,
          fileName: f.name,
          fileSizeBytes: f.sizeBytes,
          ...(f.contentHash ? { contentHash: f.contentHash } : {}),
          ...(f.detectedFormat ? { sourceFormat: f.detectedFormat } : {}),
          questionCount: f.questionCount,
          imageCount: f.imageCount,
          sheetName: f.selectedSheet ?? null,
        }));

      const commitKeySeed = commitBatchIdRef.current;
      const resumable =
        commitSessionRef.current?.batchId === commitKeySeed &&
        commitSessionRef.current.completedChunks < chunks.length
          ? commitSessionRef.current
          : null;

      const startChunkIndex = resumable ? resumable.completedChunks : 0;
      let importJobId = resumable?.importJobId;
      let totalImported = resumable?.totalImported ?? 0;
      let totalSkipped = resumable?.totalSkipped ?? 0;
      let totalReplaced = resumable?.totalReplaced ?? 0;
      let finalSetTotal = resumable?.finalSetTotal ?? 0;

      setStep(3);
      setCommitProgress({
        status: "committing",
        completedChunks: startChunkIndex,
        totalChunks: chunks.length,
        importedCount: totalImported,
        skippedCount: totalSkipped,
        replacedCount: totalReplaced,
        totalSetQuestions: finalSetTotal,
        errorMessage: null,
      });

      try {
        for (let i = startChunkIndex; i < chunks.length; i += 1) {
          const chunk = chunks[i];
          const idempotencyKey = `${commitKeySeed}-chunk-${i}`;
          const isFinalChunk = i === chunks.length - 1;

          const response = await fetch("/api/import/commit", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              studySetId,
              idempotencyKey,
              importJobId,
              batchId: batchIdRef.current,
              ...(doneBatchFilesMeta.length > 0
                ? { batchFilesMeta: doneBatchFilesMeta }
                : {}),
              isFirstChunk: i === 0,
              isFinalChunk,
              tempMediaPathsToCleanup:
                isFinalChunk && allTempMediaPaths.length > 0
                  ? allTempMediaPaths
                  : undefined,
              sourceFormat: formatOverride ?? detectedFormat,
              fileName: parsedFileName,
              fileSizeBytes,
              answerRule,
              mode,
              duplicatePolicy,
              skipInvalidRows: effectiveSkipInvalid,
              defaultChapter: defaultChapter.trim() || undefined,
              defaultTags: defaultTags.length > 0 ? defaultTags : undefined,
              totalDetectedOverall: latestQuestionsRef.current.length,
              questions: chunk,
            }),
          });

          const payload = (await response.json()) as CommitApiResponse;
          if (!response.ok || !payload.data) {
            throw new Error(
              payload.error?.message ??
                (vi
                  ? `Lỗi khi lưu lô dữ liệu thứ ${i + 1}.`
                  : `Batch ${i + 1} failed to save.`),
            );
          }

          if (payload.data.importJobId) {
            importJobId = payload.data.importJobId;
          }
          totalImported += payload.data.importedCount;
          totalSkipped += payload.data.skippedCount;
          totalReplaced += payload.data.replacedCount;
          finalSetTotal = payload.data.totalSetQuestions;

          commitSessionRef.current = {
            batchId: commitKeySeed,
            importJobId,
            completedChunks: i + 1,
            totalImported,
            totalSkipped,
            totalReplaced,
            finalSetTotal,
          };

          setCommitProgress({
            status: isFinalChunk ? "completed" : "committing",
            completedChunks: i + 1,
            totalChunks: chunks.length,
            importedCount: totalImported,
            skippedCount: totalSkipped,
            replacedCount: totalReplaced,
            totalSetQuestions: finalSetTotal,
            errorMessage: null,
          });
        }

        commitSucceededRef.current = true;
        stagedTempPathsRef.current.clear();

        await invalidateStudySetCaches(queryClient, studySetId);

        toast.success(
          vi
            ? `Đã nhập thành công ${totalImported.toLocaleString()} câu hỏi.`
            : `Imported ${totalImported.toLocaleString()} question(s) successfully.`,
        );
      } catch (err) {
        if (totalImported > 0 || totalReplaced > 0) {
          void invalidateStudySetCaches(queryClient, studySetId);
        }
        const msg =
          err instanceof Error
            ? err.message
            : vi
              ? "Quá trình lưu dữ liệu gặp lỗi."
              : "Import failed while saving.";
        setCommitProgress((prev) => ({
          ...prev,
          status: "error",
          errorMessage: msg,
        }));
        toast.error(msg);
      } finally {
        committingRef.current = false;
        setIsCommitting(false);
      }
    },
    [
      answerRule,
      defaultChapter,
      defaultTagsText,
      detectedFormat,
      duplicatePolicy,
      fileSizeBytes,
      flushBatchRevalidation,
      formatOverride,
      mode,
      parsedFileName,
      queryClient,
      skipInvalidRows,
      studySetId,
      vi,
    ],
  );

  const handleRequestImport = React.useCallback(() => {
    if (committingRef.current || isCommitting) return;
    const flushed = flushBatchRevalidation();
    const activeRows = flushed.filter((q) => {
      if (q.excluded) return false;
      if (skipInvalidRows && q.issues.some((i) => i.severity === "error")) {
        return false;
      }
      return true;
    });
    if (activeRows.length === 0) return;

    if (mode === "replace") {
      setPendingPartialCommitOnly(false);
      setConfirmReplaceOpen(true);
      return;
    }
    void executeCommit(activeRows, { skipInvalidRowsOverride: skipInvalidRows });
  }, [
    executeCommit,
    flushBatchRevalidation,
    isCommitting,
    mode,
    skipInvalidRows,
  ]);

  const handleRequestPartialValidImport = React.useCallback(() => {
    if (committingRef.current || isCommitting) return;
    const flushed = flushBatchRevalidation();
    const validRows = flushed.filter(
      (q) => !q.excluded && !q.issues.some((i) => i.severity === "error"),
    );
    if (validRows.length === 0) return;

    if (mode === "replace") {
      setPendingPartialCommitOnly(true);
      setConfirmReplaceOpen(true);
      return;
    }
    void executeCommit(validRows, { skipInvalidRowsOverride: true });
  }, [executeCommit, flushBatchRevalidation, isCommitting, mode]);

  const handleImportAnother = React.useCallback(() => {
    parseRequestIdRef.current += 1;
    pasteAbortControllerRef.current?.abort();
    getAnalysisRunner().cancel();
    getObjectUrlPool().revokeAll();

    if (!commitSucceededRef.current && stagedTempPathsRef.current.size > 0) {
      void cleanupStagedTempPaths(Array.from(stagedTempPathsRef.current));
    }
    stagedTempPathsRef.current.clear();
    commitSucceededRef.current = false;

    setIsParsing(false);
    setParseStage("idle");
    setQueuedFiles([]);
    queuedFilesRef.current = [];
    setActiveGroup(null);
    activeGroupRef.current = null;
    previewsByFileIdRef.current = {};
    existingBankMatchesRef.current = new Map();
    setRawText("");
    setQuestions([]);
    latestQuestionsRef.current = [];
    setSummary(EMPTY_SUMMARY);
    setSmartCounts(EMPTY_COUNTS);
    setDuplicateGroups([]);
    setDetectedChapters([]);
    setFormatOverride(undefined);
    setSelectedSheet(undefined);
    setHeaderRowCount(undefined);
    setColumnMapping(EMPTY_MAPPING);
    setAnswerRule({ mode: "auto" });
    setMode("append");
    setDuplicatePolicy("skip");
    setSkipInvalidRows(false);
    setIsScannedPdf(false);
    setParseError(null);
    setAdvancedOpen(false);
    setPendingPartialCommitOnly(false);
    setCommitProgress(IDLE_COMMIT_PROGRESS);
    batchIdRef.current = crypto.randomUUID();
    commitBatchIdRef.current = crypto.randomUUID();
    commitSessionRef.current = null;
    setStep(1);
  }, [getAnalysisRunner, getObjectUrlPool]);

  const activeFormat = formatOverride ?? detectedFormat;
  const activeStepMeta = steps[step - 1] ?? steps[0];
  const progressPercent = Math.round((step / steps.length) * 100);

  const importButtonLabel =
    mode === "replace"
      ? vi
        ? `Thay thế & Nhập ${readyToImportQuestions.length.toLocaleString()} câu hỏi`
        : `Replace & Import ${readyToImportQuestions.length.toLocaleString()} Question(s)`
      : vi
        ? `Nhập ${readyToImportQuestions.length.toLocaleString()} câu hỏi`
        : `Import ${readyToImportQuestions.length.toLocaleString()} Question(s)`;

  const showPartialValidCta =
    summary.errorCount > 0 &&
    !skipInvalidRows &&
    validReadyQuestions.length > 0;

  const partialValidCtaLabel = vi
    ? `Chỉ nhập ${validReadyQuestions.length.toLocaleString()} câu hợp lệ`
    : `Import ${validReadyQuestions.length.toLocaleString()} Valid Only`;

  const retryableStep2FailedFiles = queuedFiles.filter(
    (f) =>
      f.status === "error" &&
      !PERMANENT_VALIDATION_ERROR_CODES.has(f.errorCode ?? ""),
  );

  return (
    <div className="mx-auto w-full max-w-6xl min-w-0 space-y-5">
      {/* Top Breadcrumb & Heading */}
      <div className="min-w-0">
        <Link
          href={`/sets/${studySetId}`}
          className="mb-1 inline-flex max-w-full items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{studySetTitle}</span>
        </Link>
        <h1 className="text-foreground font-[Spectral,Georgia,serif] text-3xl leading-tight tracking-tight sm:text-5xl">
          {vi ? "Nhập câu hỏi vào học phần" : "Import Questions"}
        </h1>
      </div>

      <div className="grid min-w-0 grid-cols-1 items-start gap-4 sm:gap-5 xl:grid-cols-[12rem_minmax(0,1fr)]">
      {/* Responsive 3-Step Progress Indicator */}
      <nav
        aria-label={vi ? "Tiến trình nhập dữ liệu" : "Import progress"}
        className="w-full min-w-0 xl:sticky xl:top-24"
      >
        <div className="border-border bg-card space-y-2 rounded-xl border p-3 sm:hidden">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-primary tabular-nums">
              {vi ? `Bước ${step} / 3` : `Step ${step} / 3`}
            </span>
            <span className="min-w-0 truncate font-medium text-foreground">
              {activeStepMeta.title}
            </span>
          </div>
          <div
            className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-label={vi ? "Tiến trình nhập dữ liệu" : "Import progress"}
            aria-valuenow={step}
            aria-valuemin={1}
            aria-valuemax={3}
          >
            <div
              className="h-full rounded-full bg-primary"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
        </div>

        <ol className="border-border bg-card hidden grid-cols-3 gap-1 border-y border-t-primary p-2 sm:grid xl:grid-cols-1 xl:gap-2 xl:border-t-[3px] xl:px-0 xl:py-4">
          {steps.map((s) => {
            const isActive = step === s.step;
            const isCompleted = step > s.step;
            const canGoBack =
              s.step < step &&
              commitProgress.status !== "committing" &&
              !(step === 3 && commitProgress.status === "completed");

            return (
              <li key={s.step} className="min-w-0">
                <button
                  type="button"
                  aria-current={isActive ? "step" : undefined}
                  disabled={!canGoBack}
                  onClick={() => canGoBack && setStep(s.step)}
                  className={cn(
                    "flex min-h-[44px] w-full min-w-0 items-center gap-2.5 rounded-md border px-3 py-3 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    isActive &&
                      "border-primary/20 bg-primary-subtle font-semibold text-primary-subtle-foreground",
                    isCompleted &&
                      canGoBack &&
                      "border-border bg-card text-primary hover:bg-muted/60",
                    isCompleted &&
                      !canGoBack &&
                      "border-border bg-card text-muted-foreground",
                    !isActive &&
                      !isCompleted &&
                      "border-transparent text-muted-foreground",
                  )}
                >
                  <span
                    className={cn(
                      "flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold tabular-nums",
                      isCompleted &&
                        "border-primary bg-primary text-primary-foreground",
                      isActive && "border-primary bg-primary text-primary-foreground",
                      !isActive &&
                        !isCompleted &&
                        "border-border bg-muted text-muted-foreground",
                    )}
                  >
                    {isCompleted ? (
                      <Check className="size-3.5" aria-hidden="true" />
                    ) : (
                      s.step
                    )}
                  </span>
                  <span className="min-w-0">{s.title}</span>
                </button>
              </li>
            );
          })}
        </ol>
      </nav>

      {/* Step 1: Choose Files or Paste Content */}
      {step === 1 && (
        <StepSourceInput
          locale={locale}
          sourceMode={sourceMode}
          onSourceModeChange={(m) => {
            setSourceMode(m);
            setParseError(null);
          }}
          queuedFiles={queuedFiles}
          activeGroup={activeGroup}
          onQueueFiles={handleQueueFiles}
          onRemoveFile={handleRemoveFile}
          onRetryFile={(fileId) => void handleRetryFile(fileId)}
          onRetryAllFailed={() => void handleRetryAllFailed()}
          onCancelBatch={() => void handleCancelBatch()}
          onClearAllFiles={handleClearAllFiles}
          rawText={rawText}
          onRawTextChange={(txt) => {
            setRawText(txt);
            setParseError(null);
          }}
          isParsing={isParsing}
          parseStage={parseStage}
          errorMessage={parseError}
          headingRef={handleStepHeadingMount}
          onContinue={() => {
            void runPasteOrReparse(undefined, { resetMapping: true });
          }}
        />
      )}

      {/* Step 2: Smart Review Preview & Confirm */}
      {step === 2 && (
        <div className="min-w-0 space-y-4">
          {sourceMode === "file" && (
            <input
              ref={step2AddInputRef}
              type="file"
              multiple
              accept=".docx,.xlsx,.pdf,.csv,.tsv,.txt,.json,.doc,.xls"
              className="sr-only"
              disabled={isParsing || isCommitting}
              onChange={(e) => {
                if (e.target.files?.length) {
                  void handleAddMoreFilesInStep2(Array.from(e.target.files));
                }
                e.currentTarget.value = "";
              }}
              aria-label={
                vi ? "Thêm tệp vào đợt nhập hiện tại" : "Add files to current batch"
              }
            />
          )}

          {/* Compact Top Readiness & Action Banner */}
          <Card className="notebook-sheet border-l-4 border-l-primary py-0">
            <CardContent className="space-y-3.5 p-4 sm:p-5">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 space-y-1.5">
                  <h2
                    ref={handleStepHeadingMount}
                    data-import-step="2"
                    tabIndex={-1}
                    className="rounded-sm text-base font-semibold text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:text-lg"
                  >
                    {vi ? "Xem trước & Xác nhận nhập" : "Preview & Confirm"}
                  </h2>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    <span className="inline-flex max-w-full items-center gap-1 font-medium text-foreground">
                      <FileCheck2
                        className="size-3.5 shrink-0 text-primary"
                        aria-hidden="true"
                      />
                      <span className="truncate">{parsedFileName}</span>
                    </span>
                    <span aria-hidden="true">·</span>
                    <Badge
                      variant="secondary"
                      className="max-w-full truncate text-[11px] font-normal"
                    >
                      {getFormatLabel(activeFormat, locale)}
                    </Badge>
                    <span aria-hidden="true">·</span>
                    <span className="truncate">
                      {vi ? `Vào: ${studySetTitle}` : `Into: ${studySetTitle}`}
                    </span>
                  </div>
                </div>

                {/* Top Primary Import CTAs */}
                <div className="flex shrink-0 flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
                  {sourceMode === "file" && (
                    <Button
                      type="button"
                      variant="outline"
                      size="default"
                      className="min-h-[44px] w-full sm:w-auto"
                      disabled={isParsing || isCommitting}
                      onClick={() => step2AddInputRef.current?.click()}
                    >
                      {isParsing ? (
                        <Loader2
                          className="mr-1.5 size-4 animate-spin"
                          aria-hidden="true"
                        />
                      ) : (
                        <FolderPlus
                          className="mr-1.5 size-4"
                          aria-hidden="true"
                        />
                      )}
                      <span>
                        {vi ? "+ Thêm tệp vào đợt này" : "+ Add files to batch"}
                      </span>
                    </Button>
                  )}

                  {showPartialValidCta && (
                    <Button
                      type="button"
                      size="lg"
                      variant="secondary"
                      className="min-h-[44px] w-full sm:w-auto"
                      disabled={isParsing || isCommitting}
                      onClick={handleRequestPartialValidImport}
                    >
                      <UploadCloud className="mr-2 size-4" aria-hidden="true" />
                      {partialValidCtaLabel}
                    </Button>
                  )}

                  <Button
                    type="button"
                    size="lg"
                    variant={mode === "replace" ? "destructive" : "default"}
                    className="min-h-[44px] w-full sm:w-auto"
                    disabled={
                      isParsing ||
                      isCommitting ||
                      blockedByErrors ||
                      readyToImportQuestions.length === 0
                    }
                    onClick={handleRequestImport}
                  >
                    {isCommitting ? (
                      <Loader2
                        className="mr-2 size-4 animate-spin"
                        aria-hidden="true"
                      />
                    ) : (
                      <UploadCloud className="mr-2 size-4" aria-hidden="true" />
                    )}
                    {importButtonLabel}
                  </Button>
                </div>
              </div>

              {/* Partial batch error retry bar if some files in a batch failed */}
              {retryableStep2FailedFiles.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive-subtle/40 px-3 py-2 text-xs text-destructive">
                  <span className="min-w-0 flex-1 break-words">
                    {vi
                      ? `${retryableStep2FailedFiles.length} tệp trong đợt chưa đọc được: ${retryableStep2FailedFiles.map((f) => f.name).join(", ")}`
                      : `${retryableStep2FailedFiles.length} file(s) failed in this batch: ${retryableStep2FailedFiles.map((f) => f.name).join(", ")}`}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isParsing || isCommitting}
                    onClick={() => void handleRetryAllFailed()}
                    className="min-h-[44px] bg-background/80 px-2.5 text-xs sm:min-h-8"
                  >
                    <RotateCcw className="mr-1.5 size-3.5" aria-hidden="true" />
                    <span>
                      {vi ? "Thử lại các tệp lỗi" : "Retry failed files"}
                    </span>
                  </Button>
                </div>
              )}

              {/* Scanned PDF Honest Alert */}
              {isScannedPdf && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-lg border border-warning/50 bg-warning-subtle p-3 text-xs text-warning-subtle-foreground sm:text-sm"
                >
                  <AlertTriangle
                    className="mt-0.5 size-4 shrink-0"
                    aria-hidden="true"
                  />
                  <span className="min-w-0 break-words">
                    {vi
                      ? "Tệp PDF này là bản quét (chỉ gồm hình ảnh), không có văn bản để trích xuất. StudyHub không sử dụng AI OCR — vui lòng chuyển sang tệp Word (.docx) hoặc PDF có văn bản rồi tải lại."
                      : "This PDF appears to be scanned / image-only with no selectable text layer. StudyHub does not run AI OCR — please convert it to a text-layer PDF or Word (.docx) before importing."}
                  </span>
                </div>
              )}

              {/* Ready vs Attention Banner */}
              {!isScannedPdf &&
                summary.errorCount === 0 &&
                readyToImportQuestions.length > 0 && (
                  <div className="flex items-start gap-2 rounded-lg border border-success/30 bg-success-subtle px-3 py-2 text-xs text-success-subtle-foreground sm:text-sm">
                    <CheckCircle2
                      className="mt-0.5 size-4 shrink-0"
                      aria-hidden="true"
                    />
                    <span>
                      {vi
                        ? `Đã nhận diện ${readyToImportQuestions.length.toLocaleString()} câu hỏi hợp lệ, không có lỗi. Bạn có thể bấm trực tiếp vào đáp án bên dưới để chỉnh nhanh hoặc nhập ngay.`
                        : `${readyToImportQuestions.length.toLocaleString()} question(s) detected cleanly with 0 errors. Tap any option below to adjust answers, or import right away.`}
                    </span>
                  </div>
                )}

              {!isScannedPdf && blockedByErrors && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive sm:text-sm"
                >
                  <AlertCircle
                    className="mt-0.5 size-4 shrink-0"
                    aria-hidden="true"
                  />
                  <span className="min-w-0 break-words">
                    {vi
                      ? `Có ${summary.errorCount.toLocaleString()} câu cần kiểm tra. Sửa trực tiếp bên dưới, bấm "Chỉ nhập ${validReadyQuestions.length.toLocaleString()} câu hợp lệ", hoặc bật "Tự động bỏ qua các câu còn lỗi".`
                      : `${summary.errorCount.toLocaleString()} question(s) need attention. Fix inline below, click "Import ${validReadyQuestions.length.toLocaleString()} Valid Only", or enable "Skip invalid rows".`}
                  </span>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Collapsible Native <details> Advanced Options */}
          <details
            open={advancedOpen}
            onToggle={(e) => setAdvancedOpen(e.currentTarget.open)}
            className="group rounded-xl border border-border bg-card"
          >
            <summary className="flex min-h-[44px] cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-sm font-medium text-foreground [&::-webkit-details-marker]:hidden">
              <span className="inline-flex min-w-0 items-center gap-2">
                <SlidersHorizontal
                  className="size-4 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <span className="truncate">
                  {vi
                    ? "Tùy chọn nâng cao (Định dạng, Cột, Quy tắc đáp án & Trùng lặp)"
                    : "Advanced options (Format, Columns, Answer Rules & Save Mode)"}
                </span>
              </span>
              <ChevronDown
                className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
                aria-hidden="true"
              />
            </summary>
            <div className="space-y-6 border-t border-border p-4 sm:p-5">
              <FormatConfigSection
                locale={locale}
                detectedFormat={detectedFormat}
                formatOverride={formatOverride}
                onFormatOverrideChange={(fmt) => {
                  setFormatOverride(fmt);
                  setColumnMapping(EMPTY_MAPPING);
                  void runPasteOrReparse(
                    { formatOverride: fmt },
                    { resetMapping: true },
                  );
                }}
                sheetNames={sheetNames}
                selectedSheet={selectedSheet}
                onSheetChange={async (sheet) => {
                  setSelectedSheet(sheet);
                  setHeaderRowCount(undefined);
                  setColumnMapping(EMPTY_MAPPING);
                  await runPasteOrReparse(
                    { sheetName: sheet, headerRowCount: undefined },
                    { resetMapping: true },
                  );
                }}
                hasHeaderRow={hasHeaderRow}
                onHasHeaderRowChange={async (val) => {
                  setHasHeaderRow(val);
                  setHeaderRowCount(undefined);
                  setColumnMapping(EMPTY_MAPPING);
                  await runPasteOrReparse(
                    { hasHeaderRow: val, headerRowCount: undefined },
                    { resetMapping: true },
                  );
                }}
                headerRowCount={headerRowCount ?? 1}
                onHeaderRowCountChange={async (rows) => {
                  setHeaderRowCount(rows);
                  setColumnMapping(EMPTY_MAPPING);
                  await runPasteOrReparse(
                    { headerRowCount: rows },
                    { resetMapping: true },
                  );
                }}
                detectedColumns={detectedColumns}
                sampleRows={sampleRows}
                columnMapping={columnMapping}
                onColumnMappingChange={setColumnMapping}
                termDelimiter={termDelimiter}
                onTermDelimiterChange={setTermDelimiter}
                cardDelimiter={cardDelimiter}
                onCardDelimiterChange={setCardDelimiter}
                csvDelimiter={csvDelimiter}
                onCsvDelimiterChange={setCsvDelimiter}
                pdfPageRange={pdfPageRange}
                onPdfPageRangeChange={setPdfPageRange}
                pdfTwoColumn={pdfTwoColumn}
                onPdfTwoColumnChange={setPdfTwoColumn}
                isScannedPdf={isScannedPdf}
                pdfPageCount={pdfPageCount}
                isParsing={isParsing}
                onApplyReparse={() => {
                  void runPasteOrReparse();
                }}
              />

              <div className="border-t border-border pt-5">
                <AnswerRuleSection
                  locale={locale}
                  activeFormat={activeFormat}
                  answerRule={answerRule}
                  onAnswerRuleChange={(nextRule) => {
                    setAnswerRule(nextRule);
                    void runPasteOrReparse({ answerRule: nextRule });
                  }}
                  isParsing={isParsing}
                />
              </div>

              <div className="border-t border-border pt-5">
                <ImportOptionsPanel
                  locale={locale}
                  mode={mode}
                  onModeChange={setMode}
                  duplicatePolicy={duplicatePolicy}
                  onDuplicatePolicyChange={setDuplicatePolicy}
                  skipInvalidRows={skipInvalidRows}
                  onSkipInvalidRowsChange={setSkipInvalidRows}
                  defaultChapter={defaultChapter}
                  onDefaultChapterChange={setDefaultChapter}
                  defaultTagsText={defaultTagsText}
                  onDefaultTagsTextChange={setDefaultTagsText}
                  summary={summary}
                  embedded={true}
                />
              </div>
            </div>
          </details>

          {/* Unified Smart Review + Virtualized Preview + Inline Editing */}
          <VirtualizedPreviewList
            locale={locale}
            questions={questions}
            summary={summary}
            counts={smartCounts}
            duplicateGroups={duplicateGroups}
            detectedChapters={detectedChapters}
            allowInlineEdit={true}
            onUpdateQuestion={handleUpdateQuestion}
            onDeleteQuestion={handleDeleteQuestion}
            onDeleteQuestions={handleDeleteQuestions}
            onBulkSetExcluded={handleBulkSetExcluded}
            onMoveMediaToQuestion={handleMoveMediaToQuestion}
          />

          {/* Bottom Action Bar */}
          <div className="flex flex-col-reverse gap-2.5 pt-1 sm:flex-row sm:items-center sm:justify-between">
            <Button
              type="button"
              variant="outline"
              className="min-h-[44px] w-full sm:w-auto"
              disabled={isParsing || isCommitting}
              onClick={() => setStep(1)}
            >
              <ArrowLeft className="mr-2 size-4" aria-hidden="true" />
              {vi ? "Chọn tệp / nội dung khác" : "Choose Another Source"}
            </Button>

            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              {showPartialValidCta && (
                <Button
                  type="button"
                  size="lg"
                  variant="secondary"
                  className="min-h-[44px] w-full sm:w-auto"
                  disabled={isParsing || isCommitting}
                  onClick={handleRequestPartialValidImport}
                >
                  <UploadCloud className="mr-2 size-4" aria-hidden="true" />
                  {partialValidCtaLabel}
                </Button>
              )}

              <Button
                type="button"
                size="lg"
                variant={mode === "replace" ? "destructive" : "default"}
                className="min-h-[44px] w-full sm:w-auto"
                disabled={
                  isParsing ||
                  isCommitting ||
                  blockedByErrors ||
                  readyToImportQuestions.length === 0
                }
                onClick={handleRequestImport}
              >
                {isCommitting ? (
                  <Loader2
                    className="mr-2 size-4 animate-spin"
                    aria-hidden="true"
                  />
                ) : (
                  <UploadCloud className="mr-2 size-4" aria-hidden="true" />
                )}
                {importButtonLabel}
              </Button>
            </div>
          </div>

          <ReplaceConfirmDialog
            open={confirmReplaceOpen}
            onOpenChange={(nextOpen) => {
              setConfirmReplaceOpen(nextOpen);
              if (!nextOpen) {
                setPendingPartialCommitOnly(false);
              }
            }}
            locale={locale}
            studySetTitle={studySetTitle}
            existingQuestionCount={existingQuestionCount}
            readyCount={
              pendingPartialCommitOnly
                ? validReadyQuestions.length
                : readyToImportQuestions.length
            }
            onConfirm={() => {
              const usePartialOnly = pendingPartialCommitOnly;
              setPendingPartialCommitOnly(false);
              void executeCommit(
                usePartialOnly ? validReadyQuestions : undefined,
                usePartialOnly
                  ? { skipInvalidRowsOverride: true }
                  : { skipInvalidRowsOverride: skipInvalidRows },
              );
            }}
          />
        </div>
      )}

      {/* Step 3: Saving Progress & Completion */}
      {step === 3 && (
        <StepCommit
          locale={locale}
          studySetId={studySetId}
          studySetTitle={studySetTitle}
          progress={commitProgress}
          headingRef={handleStepHeadingMount}
          onBack={() => setStep(2)}
          onRetryCommit={() => {
            void executeCommit(undefined, {
              skipInvalidRowsOverride: lastCommitSkipInvalidRef.current,
            });
          }}
          onImportAnother={handleImportAnother}
        />
      )}

      </div>

      <AlertDialog
        open={navigationGuard.pendingHref !== null}
        onOpenChange={(open) => {
          if (!open) navigationGuard.cancelNavigation();
        }}
      >
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            navigationGuard.restoreFocus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>
              {isCommitting
                ? vi ? "Rời trang khi đang nhập?" : "Leave while importing?"
                : vi ? "Rời trang và bỏ bản nhập?" : "Discard this import and leave?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {isCommitting
                ? vi
                  ? "Quá trình nhập chưa hoàn tất. Rời trang có thể làm gián đoạn phần còn lại; các câu đã lưu vẫn được giữ."
                  : "The import is still saving. Leaving may interrupt the remaining items; questions already saved will be kept."
                : vi
                  ? "Các tệp, nội dung và chỉnh sửa trong bản xem trước chưa được lưu. Rời trang sẽ bỏ bản nhập này."
                  : "Your files, pasted content, and preview edits have not been saved. Leaving will discard this import."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>
              {isCommitting
                ? vi ? "Ở lại trang" : "Stay on page"
                : vi ? "Tiếp tục chỉnh sửa" : "Keep editing"}
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={navigationGuard.confirmNavigation}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {vi ? "Rời trang" : "Leave page"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
