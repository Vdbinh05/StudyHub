"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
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
import { buildLosslessCommitChunks } from "@/lib/import/commit-chunker";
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
  buildDuplicateFlags,
  computeImportSummary,
  computeSmartReviewCounts,
  getOccurrenceId,
  getUserDecision,
  getValidationStatus,
  isAccountingBalanced,
  summarizeOutcomesAccounting,
  validateParsedQuestion,
  withUserDecision,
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
  ImportCommitResponse,
  ImportDbReconciliation,
  ImportFormat,
  ImportFormatGroup,
  ImportOptions,
  ImportPreviewSummary,
  ImportSessionAccounting,
  OccurrenceCommitOutcome,
  ParsedQuestion,
  QuestionDuplicateMeta,
  QuestionUserDecision,
  SmartReviewCounts,
  UnimportedReasonKind,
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
  Step2DuplicateChoicePanel,
  StepCommit,
  type CommitFailedOccurrence,
  type CommitProgressState,
  type DuplicateChoiceMode,
  type DuplicatePolicy,
  type UnimportedOccurrenceItem,
} from "./StepImportOptionsAndCommit";
import { StepSourceInput } from "./StepSourceInput";
import {
  VirtualizedPreviewList,
  type PreviewFocusQuestionRequest,
} from "./VirtualizedPreviewList";

interface ParseApiResponse {
  data?: ExtendedBatchPreviewPayload;
  error?: { code: string; message: string };
}

type CommitApiData = Partial<ImportCommitResponse> & {
  importJobId: string | null;
  importedCount: number;
  skippedCount: number;
  replacedCount: number;
  totalSetQuestions: number;
  idempotentReplay: boolean;
};

interface CommitApiResponse {
  data?: CommitApiData;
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

const IDLE_COMMIT_PROGRESS: CommitProgressState = {
  status: "idle",
  importSessionId: null,
  completedChunks: 0,
  totalChunks: 0,
  submittedCount: 0,
  importedCount: 0,
  skippedCount: 0,
  replacedCount: 0,
  failedCount: 0,
  pendingCorrectionCount: 0,
  totalSetQuestions: 0,
  accounting: null,
  reconciliation: null,
  failedOccurrences: [],
  errorMessage: null,
};

function normalizeOccurrenceIdentity(
  list: readonly ParsedQuestion[],
): ParsedQuestion[] {
  return list.map((q, idx) => {
    const occurrenceId = getOccurrenceId(q);
    const userDecision = getUserDecision(q);
    const validationStatus = getValidationStatus(q);
    return {
      ...q,
      tempId: q.tempId || occurrenceId,
      occurrenceId,
      occurrenceIndex: q.occurrenceIndex ?? idx,
      userDecision,
      excluded: userDecision.action === "exclude",
      validationStatus,
    };
  });
}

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
        duplicateFlags: buildDuplicateFlags(
          restoredMeta,
          q.duplicateFlags?.matches ?? [],
          q.duplicateFlags?.fingerprint,
        ),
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

function resolveQuestionSourceIndex(q: ParsedQuestion, fallbackIdx?: number): number {
  if (
    typeof q.source?.questionIndexInFile === "number" &&
    Number.isFinite(q.source.questionIndexInFile) &&
    q.source.questionIndexInFile > 0
  ) {
    return q.source.questionIndexInFile;
  }
  if (
    typeof q.localQuestionNumber === "number" &&
    Number.isFinite(q.localQuestionNumber) &&
    q.localQuestionNumber > 0
  ) {
    return q.localQuestionNumber;
  }
  if (typeof q.occurrenceIndex === "number" && Number.isFinite(q.occurrenceIndex)) {
    return q.occurrenceIndex + 1;
  }
  return (fallbackIdx ?? q.index) + 1;
}

function computeAutoSkippedExactIds(
  questions: readonly ParsedQuestion[],
  saveMode: "append" | "replace",
): Set<string> {
  const skippedIds = new Set<string>();
  const keptOccurrenceIds = new Set<string>();
  const seenKeptFingerprints = new Set<string>();

  for (const q of questions) {
    const occId = getOccurrenceId(q);
    if (
      q.persistenceResult === "persisted" ||
      q.persistenceResult === "consolidated"
    ) {
      const fp = q.duplicateFlags?.fingerprint;
      if (fp) seenKeptFingerprints.add(fp);
      keptOccurrenceIds.add(occId);
      continue;
    }

    const decision = getUserDecision(q);
    if (decision.action !== "keep") continue;
    if (getValidationStatus(q) === "error") continue;

    const matchesExistingSet =
      saveMode !== "replace" &&
      (Boolean(q.duplicateFlags?.isExactDuplicateInSet) ||
        (q.duplicateMeta?.kind === "exact_duplicate" &&
          q.duplicateMeta.scope === "existing_bank"));

    if (matchesExistingSet) {
      skippedIds.add(occId);
      continue;
    }

    const fp = q.duplicateFlags?.fingerprint;
    if (fp) {
      if (seenKeptFingerprints.has(fp)) {
        skippedIds.add(occId);
        continue;
      }
      seenKeptFingerprints.add(fp);
      keptOccurrenceIds.add(occId);
      continue;
    }

    const isExactBatchDup =
      Boolean(q.isDuplicate) ||
      Boolean(q.duplicateFlags?.isExactDuplicateInBatch) ||
      q.duplicateMeta?.kind === "exact_duplicate";
    const anchorId =
      q.duplicateMeta?.matchedOccurrenceId ?? q.duplicateMeta?.matchedTempId;
    if (isExactBatchDup && (!anchorId || keptOccurrenceIds.has(anchorId))) {
      skippedIds.add(occId);
      continue;
    }
    keptOccurrenceIds.add(occId);
  }

  return skippedIds;
}

function inferFailedReasonKind(
  errorCode: string | null | undefined,
): UnimportedReasonKind {
  const norm = (errorCode ?? "").trim().toUpperCase();
  if (norm === "NO_CORRECT_ANSWER" || norm === "INVALID_CORRECT_ANSWER") {
    return "missing_correct_answer";
  }
  if (norm === "MEDIA_UPLOAD_FAILED") {
    return "media_upload_failed";
  }
  if (norm === "MERGE_TARGET_NOT_FOUND" || norm === "MERGE_TARGET_UNAVAILABLE") {
    return "merge_target_unavailable";
  }
  if (
    norm === "EMPTY_PROMPT" ||
    norm === "TOO_FEW_OPTIONS" ||
    norm === "TOO_MANY_OPTIONS" ||
    norm === "EMPTY_FLASHCARD_BACK" ||
    norm === "VALIDATION_ERROR"
  ) {
    return "validation_error";
  }
  return "db_write_error";
}

const BATCH_REVALIDATE_DEBOUNCE_MS = 300;

export function ImportWizard({
  studySetId,
  studySetTitle,
  existingQuestionCount = 0,
}: ImportWizardProps) {
  const { locale } = useI18n();
  const vi = locale !== "en";
  const router = useRouter();
  const queryClient = useQueryClient();
  const steps = React.useMemo(() => getImportStepLabels(locale), [locale]);
  const [committedExistingQuestionCount, setCommittedExistingQuestionCount] =
    React.useState<number | null>(null);
  const liveExistingQuestionCount =
    committedExistingQuestionCount ?? existingQuestionCount;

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
  const summary = React.useMemo<ImportPreviewSummary>(
    () => computeImportSummary(questions),
    [questions],
  );
  const smartCounts = React.useMemo<SmartReviewCounts>(
    () => computeSmartReviewCounts(questions),
    [questions],
  );
  const [duplicateGroups, setDuplicateGroups] = React.useState<
    DuplicateGroup[]
  >([]);
  const [detectedChapters, setDetectedChapters] = React.useState<string[]>([]);
  const [fileSizeBytes, setFileSizeBytes] = React.useState<number>(0);
  const [parsedFileName, setParsedFileName] =
    React.useState<string>("import.txt");

  // Import save options (surfaced visibly in Step 2; default lossless keep_both)
  const [mode, setMode] = React.useState<"append" | "replace">("append");
  const [duplicatePolicy, setDuplicatePolicy] =
    React.useState<DuplicatePolicy>("keep_both");
  const [duplicateChoiceMode, setDuplicateChoiceMode] =
    React.useState<DuplicateChoiceMode>("keep_all");
  const [reviewDuplicatesSignal, setReviewDuplicatesSignal] =
    React.useState<number>(0);
  const [focusQuestionRequest, setFocusQuestionRequest] =
    React.useState<PreviewFocusQuestionRequest | null>(null);
  const [editingRemainingOnly, setEditingRemainingOnly] =
    React.useState<boolean>(false);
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
  const isSubmittingRef = React.useRef<boolean>(false);
  const editingRemainingOnlyRef = React.useRef<boolean>(editingRemainingOnly);
  const lastCommitSkipInvalidRef = React.useRef<boolean>(false);
  const lastCommitValidOnlyRef = React.useRef<boolean>(false);
  const commitSucceededRef = React.useRef<boolean>(false);
  const commitSessionRef = React.useRef<{
    batchId: string;
    importSessionId: string;
    importJobId?: string;
    confirmedImportCount: number;
    effectiveDuplicatePolicy: DuplicatePolicy;
    completedChunkIndices: Set<number>;
    outcomesByOccurrenceId: Map<string, OccurrenceCommitOutcome>;
    replacedByChunkIndex: Map<number, number>;
    retainedTempPaths: Set<string>;
    totalImported: number;
    totalSkipped: number;
    totalReplaced: number;
    finalSetTotal: number;
    lastAccounting: ImportSessionAccounting | null;
    lastReconciliation: ImportDbReconciliation | null;
    failedOccurrences: CommitFailedOccurrence[];
    unimportedItems: UnimportedOccurrenceItem[];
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
    editingRemainingOnlyRef.current = editingRemainingOnly;
  }, [editingRemainingOnly]);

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
      const prevByOccId = new Map<string, ParsedQuestion>();
      if (editingRemainingOnlyRef.current) {
        for (const prevQ of latestQuestionsRef.current) {
          prevByOccId.set(getOccurrenceId(prevQ), prevQ);
        }
      }
      const normalized = normalizeOccurrenceIdentity(restored.questions).map(
        (q) => {
          if (!editingRemainingOnlyRef.current) return q;
          const prevQ = prevByOccId.get(getOccurrenceId(q));
          if (
            prevQ &&
            (prevQ.persistenceResult === "persisted" ||
              prevQ.persistenceResult === "consolidated")
          ) {
            return {
              ...q,
              persistenceResult: prevQ.persistenceResult,
              committedQuestionId: prevQ.committedQuestionId,
              mergedIntoQuestionId: prevQ.mergedIntoQuestionId,
              commitErrorCode: prevQ.commitErrorCode,
            };
          }
          return q;
        },
      );

      latestQuestionsRef.current = normalized;
      setQuestions(normalized);
      setDuplicateGroups(restored.duplicateGroups);
      setDetectedChapters(result.detectedChapters);
      return normalized;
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

        const normalizedBatch = normalizeOccurrenceIdentity(result.questions);
        existingBankMatchesRef.current = snapshotExistingBankMatches(
          normalizedBatch,
          result.duplicateGroups,
        );
        latestQuestionsRef.current = normalizedBatch;
        setQuestions(normalizedBatch);
        setDuplicateGroups(result.duplicateGroups);
        setDetectedChapters(result.detectedChapters);

        commitBatchIdRef.current = crypto.randomUUID();
        commitSessionRef.current = null;
        setEditingRemainingOnly(false);
        editingRemainingOnlyRef.current = false;
        setFocusQuestionRequest(null);
        if (previousStepRef.current === 1) {
          setDuplicatePolicy("keep_both");
          setDuplicateChoiceMode("keep_all");
        }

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
        setEditingRemainingOnly(false);
        editingRemainingOnlyRef.current = false;
        setFocusQuestionRequest(null);
        if (previousStepRef.current === 1) {
          setDuplicatePolicy("keep_both");
          setDuplicateChoiceMode("keep_all");
        }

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

        const normalizedRetried = normalizeOccurrenceIdentity(res.questions);
        const newSnapshots = snapshotExistingBankMatches(
          normalizedRetried,
          res.duplicateGroups,
        );
        existingBankMatchesRef.current = newSnapshots;
        latestQuestionsRef.current = normalizedRetried;
        setQuestions(normalizedRetried);
        setDuplicateGroups(res.duplicateGroups);
        setDetectedChapters(res.detectedChapters);
        commitBatchIdRef.current = crypto.randomUUID();
        commitSessionRef.current = null;
        setEditingRemainingOnly(false);
        editingRemainingOnlyRef.current = false;
        setFocusQuestionRequest(null);
        if (previousStepRef.current === 1) {
          setDuplicatePolicy("keep_both");
          setDuplicateChoiceMode("keep_all");
        }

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
        setEditingRemainingOnly(false);
        editingRemainingOnlyRef.current = false;
        setFocusQuestionRequest(null);
        if (previousStepRef.current === 1) {
          setDuplicatePolicy("keep_both");
          setDuplicateChoiceMode("keep_all");
        }
        setEditingRemainingOnly(false);
        editingRemainingOnlyRef.current = false;
        setFocusQuestionRequest(null);
        if (previousStepRef.current === 1) {
          setDuplicatePolicy("keep_both");
          setDuplicateChoiceMode("keep_all");
        }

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
  const invalidateCommitSession = React.useCallback(() => {
    if (editingRemainingOnlyRef.current) return;
    commitBatchIdRef.current = crypto.randomUUID();
    commitSessionRef.current = null;
  }, []);

  const handleModeChange = React.useCallback(
    (nextMode: "append" | "replace") => {
      setMode(nextMode);
      if (nextMode === "replace") {
        setDuplicatePolicy((prev) => (prev === "replace" ? "keep_both" : prev));
        setDuplicateChoiceMode((prev) =>
          prev === "replace_existing" ? "keep_all" : prev,
        );
      }
      invalidateCommitSession();
    },
    [invalidateCommitSession],
  );

  const handleDuplicatePolicyChange = React.useCallback(
    (nextPolicy: DuplicatePolicy) => {
      setDuplicatePolicy(nextPolicy);
      setDuplicateChoiceMode(
        nextPolicy === "skip"
          ? "skip_exact"
          : nextPolicy === "replace"
            ? "replace_existing"
            : "keep_all",
      );
      invalidateCommitSession();
    },
    [invalidateCommitSession],
  );

  const handleDuplicateChoiceModeChange = React.useCallback(
    (nextChoice: DuplicateChoiceMode) => {
      setDuplicateChoiceMode(nextChoice);
      if (nextChoice === "skip_exact") {
        setDuplicatePolicy("skip");
      } else if (nextChoice === "replace_existing") {
        setDuplicatePolicy("replace");
      } else {
        setDuplicatePolicy("keep_both");
      }
      if (nextChoice === "review_each") {
        setReviewDuplicatesSignal((n) => n + 1);
      }
      invalidateCommitSession();
    },
    [invalidateCommitSession],
  );

  const handleUpdateQuestion = React.useCallback(
    (tempId: string, updater: (q: ParsedQuestion) => ParsedQuestion) => {
      invalidateCommitSession();
      setQuestions((prev) => {
        const idx = prev.findIndex(
          (q) => q.tempId === tempId || getOccurrenceId(q) === tempId,
        );
        if (idx === -1) return prev;
        const nextList = prev.slice();
        const updated = updater(prev[idx]);
        const validated = validateParsedQuestion(updated, idx, {
          isDuplicate: updated.isDuplicate,
        });
        const occId = getOccurrenceId(validated);
        const userDecision = getUserDecision(validated);
        nextList[idx] = {
          ...validated,
          tempId: validated.tempId || occId,
          occurrenceId: occId,
          occurrenceIndex: validated.occurrenceIndex ?? idx,
          userDecision,
          excluded: userDecision.action === "exclude",
          validationStatus: getValidationStatus(validated),
          persistenceResult: undefined,
          committedQuestionId: null,
          mergedIntoQuestionId: null,
          commitErrorCode: null,
        };
        latestQuestionsRef.current = nextList;
        return nextList;
      });

      scheduleWorkerAnalysis();
    },
    [invalidateCommitSession, scheduleWorkerAnalysis],
  );

  const handleDeleteQuestions = React.useCallback(
    (tempIds: string[]) => {
      if (tempIds.length === 0) return;
      invalidateCommitSession();
      const toRemove = new Set(tempIds);
      setQuestions((prev) => {
        const remaining = prev
          .filter((q) => !toRemove.has(q.tempId) && !toRemove.has(getOccurrenceId(q)))
          .map((q, idx) => ({ ...q, index: idx }));
        latestQuestionsRef.current = remaining;
        return remaining;
      });
      scheduleWorkerAnalysis();
    },
    [invalidateCommitSession, scheduleWorkerAnalysis],
  );

  const handleDeleteQuestion = React.useCallback(
    (tempId: string) => {
      handleDeleteQuestions([tempId]);
    },
    [handleDeleteQuestions],
  );

  const handleBulkSetDecision = React.useCallback(
    (occurrenceIds: string[], decision: QuestionUserDecision) => {
      if (occurrenceIds.length === 0) return;
      invalidateCommitSession();
      const targets = new Set(occurrenceIds);
      setQuestions((prev) => {
        const nextList = prev.map((q) => {
          const occId = getOccurrenceId(q);
          if (!targets.has(occId) && !targets.has(q.tempId)) return q;
          return {
            ...withUserDecision(q, decision),
            persistenceResult: undefined,
            committedQuestionId: null,
            mergedIntoQuestionId: null,
            commitErrorCode: null,
          };
        });
        latestQuestionsRef.current = nextList;
        return nextList;
      });
      scheduleWorkerAnalysis();
    },
    [invalidateCommitSession, scheduleWorkerAnalysis],
  );

  const handleBulkSetExcluded = React.useCallback(
    (tempIds: string[], excluded: boolean) => {
      handleBulkSetDecision(
        tempIds,
        excluded
          ? { action: "exclude", reason: "manual" }
          : { action: "keep" },
      );
    },
    [handleBulkSetDecision],
  );

  const handleMoveMediaToQuestion = React.useCallback(
    (
      sourceTempId: string,
      mediaId: string,
      sourceSlot: "prompt" | string,
      targetQuestionIndex: number,
    ) => {
      invalidateCommitSession();
      setQuestions((prev) => {
        const srcIdx = prev.findIndex(
          (q) => q.tempId === sourceTempId || getOccurrenceId(q) === sourceTempId,
        );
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
        return nextList;
      });
      scheduleWorkerAnalysis();
    },
    [invalidateCommitSession, scheduleWorkerAnalysis],
  );

  const autoSkippedExactIds = React.useMemo(
    () => computeAutoSkippedExactIds(questions, mode),
    [questions, mode],
  );

  const candidatePoolQuestions = React.useMemo(
    () =>
      editingRemainingOnly
        ? questions.filter(
            (q) =>
              q.persistenceResult !== "persisted" &&
              q.persistenceResult !== "consolidated",
          )
        : questions,
    [editingRemainingOnly, questions],
  );

  const manuallyExcludedInPoolCount = React.useMemo(
    () =>
      candidatePoolQuestions.filter(
        (q) => getUserDecision(q).action === "exclude",
      ).length,
    [candidatePoolQuestions],
  );

  const handleRestoreManuallyExcluded = React.useCallback(() => {
    const excludedIds = candidatePoolQuestions
      .filter((q) => getUserDecision(q).action === "exclude")
      .map((q) => getOccurrenceId(q));
    if (excludedIds.length > 0) {
      handleBulkSetDecision(excludedIds, { action: "keep" });
    }
  }, [candidatePoolQuestions, handleBulkSetDecision]);

  const selectedNonExcludedQuestions = React.useMemo(
    () =>
      candidatePoolQuestions.filter((q) => {
        const decision = getUserDecision(q);
        if (decision.action === "exclude") return false;
        if (
          duplicatePolicy === "skip" &&
          decision.action === "keep" &&
          autoSkippedExactIds.has(getOccurrenceId(q))
        ) {
          return false;
        }
        return true;
      }),
    [autoSkippedExactIds, candidatePoolQuestions, duplicatePolicy],
  );

  const validReadyQuestions = React.useMemo(
    () =>
      candidatePoolQuestions.filter((q) => {
        const decision = getUserDecision(q);
        if (decision.action === "exclude") return false;
        if (decision.action === "merge_into") return true;
        if (getValidationStatus(q) === "error") return false;
        if (
          duplicatePolicy === "skip" &&
          autoSkippedExactIds.has(getOccurrenceId(q))
        ) {
          return false;
        }
        return true;
      }),
    [autoSkippedExactIds, candidatePoolQuestions, duplicatePolicy],
  );

  const readyToImportQuestions = React.useMemo(
    () => (skipInvalidRows ? validReadyQuestions : selectedNonExcludedQuestions),
    [skipInvalidRows, validReadyQuestions, selectedNonExcludedQuestions],
  );

  const remainingErrorCount = React.useMemo(
    () =>
      candidatePoolQuestions.filter(
        (q) =>
          getUserDecision(q).action === "keep" &&
          getValidationStatus(q) === "error",
      ).length,
    [candidatePoolQuestions],
  );

  const blockedByErrors = remainingErrorCount > 0 && !skipInvalidRows;

  const executeCommit = React.useCallback(
    async (
      overrideRows?: ParsedQuestion[],
      options?: {
        skipInvalidRowsOverride?: boolean;
        validOnlyOverride?: boolean;
        isTargetedUnimportedRetry?: boolean;
        duplicatePolicyOverride?: DuplicatePolicy;
        modeOverride?: "append" | "replace";
      },
    ) => {
      if (isSubmittingRef.current) return;
      isSubmittingRef.current = true;

      try {
        const isTargetedRetry = Boolean(options?.isTargetedUnimportedRetry);
        const isRemainingEditCommit =
          editingRemainingOnlyRef.current && !isTargetedRetry;

        const effectiveSkipInvalid =
          options?.skipInvalidRowsOverride ?? skipInvalidRows;
        const effectiveValidOnly =
          options?.validOnlyOverride ??
          (overrideRows && !isTargetedRetry
            ? true
            : lastCommitValidOnlyRef.current);
        const effectiveDuplicatePolicy =
          options?.duplicatePolicyOverride ?? duplicatePolicy;

        const flushedAll = normalizeOccurrenceIdentity(flushBatchRevalidation());
        const alreadyPersistedIds = new Set<string>();
        for (const q of flushedAll) {
          if (
            q.persistenceResult === "persisted" ||
            q.persistenceResult === "consolidated"
          ) {
            alreadyPersistedIds.add(getOccurrenceId(q));
          }
        }

        const commitKeySeed = commitBatchIdRef.current;
        const existingSession =
          commitSessionRef.current?.batchId === commitKeySeed
            ? commitSessionRef.current
            : null;
        if (existingSession) {
          for (const [occId, prevOut] of existingSession.outcomesByOccurrenceId.entries()) {
            if (
              prevOut.persistenceResult === "persisted" ||
              prevOut.persistenceResult === "consolidated"
            ) {
              alreadyPersistedIds.add(occId);
            }
          }
        }

        const effectiveMode: "append" | "replace" =
          options?.modeOverride ??
          (alreadyPersistedIds.size > 0 ? "append" : mode);

        const retryableFailedIds = new Set(
          (existingSession?.failedOccurrences ?? []).map((f) => f.occurrenceId),
        );
        const isFailedOccurrenceRetry =
          Boolean(existingSession) &&
          retryableFailedIds.size > 0 &&
          !overrideRows &&
          !isRemainingEditCommit &&
          !isTargetedRetry &&
          existingSession!.completedChunkIndices.size >= 1;

        let targetQuestions: ParsedQuestion[];
        if (isTargetedRetry && overrideRows) {
          targetQuestions = overrideRows;
        } else if (isFailedOccurrenceRetry) {
          targetQuestions = flushedAll.filter((q) =>
            retryableFailedIds.has(getOccurrenceId(q)),
          );
        } else if (isRemainingEditCommit) {
          const remainingCandidates = overrideRows ?? flushedAll;
          targetQuestions = remainingCandidates.filter((q) => {
            const occId = getOccurrenceId(q);
            if (alreadyPersistedIds.has(occId)) return false;
            const d = getUserDecision(q);
            if (d.action === "exclude") return false;
            if (
              effectiveValidOnly &&
              d.action !== "merge_into" &&
              getValidationStatus(q) === "error"
            ) {
              return false;
            }
            return true;
          });
        } else {
          targetQuestions =
            overrideRows ??
            (effectiveValidOnly
              ? flushedAll.filter((q) => {
                  const d = getUserDecision(q);
                  if (d.action === "exclude") return false;
                  if (d.action === "merge_into") return true;
                  return getValidationStatus(q) !== "error";
                })
              : flushedAll);
        }

        if (targetQuestions.length === 0) {
          isSubmittingRef.current = false;
          return;
        }

        // Compute exact confirmed import count expected for this session
        const exactSkipPreview = computeAutoSkippedExactIds(
          flushedAll,
          effectiveMode,
        );
        let confirmedImportCount: number;
        if (isFailedOccurrenceRetry && existingSession) {
          confirmedImportCount = existingSession.confirmedImportCount;
        } else if (isTargetedRetry && existingSession) {
          const newlyAddedFromPreviouslySkipped = targetQuestions.filter((q) => {
            const prevOut = existingSession.outcomesByOccurrenceId.get(
              getOccurrenceId(q),
            );
            return (
              prevOut?.persistenceResult === "excluded" ||
              prevOut?.persistenceResult === "pending_correction"
            );
          }).length;
          confirmedImportCount =
            existingSession.confirmedImportCount + newlyAddedFromPreviouslySkipped;
        } else if (isRemainingEditCommit) {
          const willPersistInTarget = targetQuestions.filter((q) => {
            const d = getUserDecision(q);
            if (d.action === "exclude") return false;
            if (
              effectiveSkipInvalid &&
              d.action !== "merge_into" &&
              getValidationStatus(q) === "error"
            ) {
              return false;
            }
            if (
              effectiveDuplicatePolicy === "skip" &&
              d.action === "keep" &&
              exactSkipPreview.has(getOccurrenceId(q))
            ) {
              return false;
            }
            return true;
          }).length;
          confirmedImportCount = alreadyPersistedIds.size + willPersistInTarget;
        } else {
          confirmedImportCount = flushedAll.filter((q) => {
            const occId = getOccurrenceId(q);
            const d = getUserDecision(q);
            if (d.action === "exclude") return false;
            if (
              (effectiveSkipInvalid || effectiveValidOnly) &&
              d.action !== "merge_into" &&
              getValidationStatus(q) === "error"
            ) {
              return false;
            }
            if (
              effectiveDuplicatePolicy === "skip" &&
              d.action === "keep" &&
              exactSkipPreview.has(occId)
            ) {
              return false;
            }
            return true;
          }).length;
        }

        setIsCommitting(true);
        lastCommitSkipInvalidRef.current = effectiveSkipInvalid;
        lastCommitValidOnlyRef.current = effectiveValidOnly;

        const stripTransientPreviewUrls = <
          T extends { previewUrl?: string; thumbUrl?: string },
        >(
          m: T,
        ): Omit<T, "previewUrl" | "thumbUrl"> => {
          const {
            previewUrl: _unusedPreview,
            thumbUrl: _unusedThumb,
            ...rest
          } = m;
          void _unusedPreview;
          void _unusedThumb;
          return rest;
        };

        const sanitizedQuestions: ParsedQuestion[] = targetQuestions.map(
          (q) => ({
            ...q,
            promptMedia: q.promptMedia?.map((m) =>
              stripTransientPreviewUrls(
                m as typeof m & { previewUrl?: string; thumbUrl?: string },
              ),
            ),
            explanationMedia: q.explanationMedia?.map((m) =>
              stripTransientPreviewUrls(
                m as typeof m & { previewUrl?: string; thumbUrl?: string },
              ),
            ),
            options: q.options.map((o) => ({
              ...o,
              media: o.media?.map((m) =>
                stripTransientPreviewUrls(
                  m as typeof m & { previewUrl?: string; thumbUrl?: string },
                ),
              ),
            })),
          }),
        );

        const protectedTempPaths = new Set<string>(
          existingSession?.retainedTempPaths ?? [],
        );
        for (const q of flushedAll) {
          const decision = getUserDecision(q);
          const valStatus = getValidationStatus(q);
          if (
            (valStatus === "error" && decision.action !== "exclude") ||
            q.persistenceResult === "failed" ||
            q.persistenceResult === "pending_correction"
          ) {
            for (const p of collectStagedPathsFromQuestions([q])) {
              protectedTempPaths.add(p);
            }
          }
        }

        const allCleanableTempPaths = Array.from(
          new Set([
            ...stagedTempPathsRef.current,
            ...collectStagedPathsFromQuestions(sanitizedQuestions),
          ]),
        ).filter((p) => !protectedTempPaths.has(p));

        const chunks = buildLosslessCommitChunks(sanitizedQuestions);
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
            sourceFormat: f.detectedFormat ?? formatOverride ?? detectedFormat,
            questionCount: f.questionCount,
            imageCount: f.imageCount,
            warningCount: f.warningCount ?? 0,
            errorCount: f.errorCount ?? 0,
            sheetName: f.selectedSheet ?? null,
          }));

        const isIncrementalFollowUp =
          isFailedOccurrenceRetry || isTargetedRetry || isRemainingEditCommit;
        const resumable =
          existingSession && !isIncrementalFollowUp ? existingSession : null;

        let importSessionId =
          existingSession?.importSessionId ?? crypto.randomUUID();
        let importJobId = existingSession?.importJobId;
        const completedChunkIndices = new Set<number>(
          resumable?.completedChunkIndices ?? [],
        );
        const outcomesByOccurrenceId = new Map<string, OccurrenceCommitOutcome>(
          existingSession?.outcomesByOccurrenceId ?? [],
        );
        const replacedByChunkIndex = new Map<number, number>(
          existingSession?.replacedByChunkIndex ?? [],
        );
        const serverRetainedTempPaths = new Set<string>(
          existingSession?.retainedTempPaths ?? [],
        );

        let legacyAccumImported = existingSession?.totalImported ?? 0;
        let legacyAccumSkipped = existingSession?.totalSkipped ?? 0;
        let totalReplaced = existingSession?.totalReplaced ?? 0;
        let finalSetTotal =
          existingSession?.finalSetTotal ?? liveExistingQuestionCount;
        let lastServerAccounting: ImportSessionAccounting | null = null;
        let lastReconciliation: ImportDbReconciliation | null =
          existingSession?.lastReconciliation ?? null;

        const groupById = new Map<string, DuplicateGroup>();
        for (const g of duplicateGroups) {
          groupById.set(g.groupId, g);
        }
        const questionByOccId = new Map<string, ParsedQuestion>();
        for (const q of flushedAll) {
          questionByOccId.set(getOccurrenceId(q), q);
          if (q.tempId !== getOccurrenceId(q)) {
            questionByOccId.set(q.tempId, q);
          }
        }

        const resolveSessionLedger = (
          outcomesMap: ReadonlyMap<string, OccurrenceCommitOutcome>,
          allChunksDone: boolean,
          serverAcc: ImportSessionAccounting | null,
          serverScope?: "session" | "chunk_fallback",
        ): {
          accounting: ImportSessionAccounting;
          unimportedItems: UnimportedOccurrenceItem[];
        } => {
          if (outcomesMap.size === 0) {
            if (
              serverAcc &&
              serverScope !== "chunk_fallback" &&
              serverAcc.detected === flushedAll.length &&
              isAccountingBalanced(serverAcc)
            ) {
              return { accounting: serverAcc, unimportedItems: [] };
            }
            const pendingErrCount =
              effectiveValidOnly || effectiveSkipInvalid
                ? flushedAll.filter(
                    (q) =>
                      getUserDecision(q).action !== "exclude" &&
                      getValidationStatus(q) === "error",
                  ).length
                : 0;
            const excludedUserCount = flushedAll.filter(
              (q) => getUserDecision(q).action === "exclude",
            ).length;
            const mergedUserCount = flushedAll.filter(
              (q) => getUserDecision(q).action === "merge_into",
            ).length;
            const persistedFallback = legacyAccumImported;
            const excludedFallback = Math.max(
              excludedUserCount,
              Math.max(0, legacyAccumSkipped - pendingErrCount),
            );
            const failedFallback = Math.max(
              0,
              flushedAll.length -
                (persistedFallback +
                  excludedFallback +
                  mergedUserCount +
                  pendingErrCount),
            );

            const legacyUnimported: UnimportedOccurrenceItem[] = [];
            for (let idx = 0; idx < flushedAll.length; idx += 1) {
              const q = flushedAll[idx];
              const occId = getOccurrenceId(q);
              const decision = getUserDecision(q);
              if (decision.action === "exclude") {
                legacyUnimported.push({
                  occurrenceId: occId,
                  tempId: q.tempId,
                  sourceIndex: resolveQuestionSourceIndex(q, idx),
                  sourceFileName: q.source?.fileName ?? null,
                  prompt: q.prompt.trim(),
                  category: "user_skipped",
                  reasonKind: "manual_excluded",
                  isDuplicateSkipManual:
                    decision.action === "exclude" &&
                    decision.reason === "duplicate_skip",
                  duplicateOfSourceIndex:
                    q.duplicateMeta?.matchedQuestionNumber ?? null,
                  duplicateOfFileName: q.duplicateMeta?.matchedFileName ?? null,
                  duplicateOfQuestionId:
                    q.duplicateMeta?.matchedExistingQuestionId ?? null,
                  duplicateOfPromptSnippet:
                    q.duplicateMeta?.matchedPromptPreview ?? null,
                  hasBlockingValidationError:
                    getValidationStatus(q) === "error",
                });
              } else if (
                (effectiveValidOnly || effectiveSkipInvalid) &&
                getValidationStatus(q) === "error"
              ) {
                const errIssue = q.issues.find((iss) => iss.severity === "error");
                legacyUnimported.push({
                  occurrenceId: occId,
                  tempId: q.tempId,
                  sourceIndex: resolveQuestionSourceIndex(q, idx),
                  sourceFileName: q.source?.fileName ?? null,
                  prompt: q.prompt.trim(),
                  category: "user_skipped",
                  reasonKind:
                    errIssue?.code === "NO_CORRECT_ANSWER" ||
                    errIssue?.code === "INVALID_CORRECT_ANSWER"
                      ? "missing_correct_answer"
                      : "validation_error",
                  errorCode: errIssue?.code ?? "VALIDATION_ERROR",
                  reasonDetail: errIssue?.message ?? null,
                  hasBlockingValidationError: true,
                });
              } else if (
                effectiveDuplicatePolicy === "skip" &&
                exactSkipPreview.has(occId)
              ) {
                legacyUnimported.push({
                  occurrenceId: occId,
                  tempId: q.tempId,
                  sourceIndex: resolveQuestionSourceIndex(q, idx),
                  sourceFileName: q.source?.fileName ?? null,
                  prompt: q.prompt.trim(),
                  category: "user_skipped",
                  reasonKind: "duplicate_policy_skip",
                  errorCode: "EXACT_DUPLICATE_SKIPPED",
                  duplicateOfSourceIndex:
                    q.duplicateMeta?.matchedQuestionNumber ?? null,
                  duplicateOfFileName: q.duplicateMeta?.matchedFileName ?? null,
                  duplicateOfQuestionId:
                    q.duplicateMeta?.matchedExistingQuestionId ?? null,
                  duplicateOfPromptSnippet:
                    q.duplicateMeta?.matchedPromptPreview ?? null,
                  hasBlockingValidationError: false,
                });
              }
            }

            return {
              accounting: {
                detected: flushedAll.length,
                persisted: persistedFallback,
                excluded: excludedFallback,
                consolidated: mergedUserCount,
                pendingCorrection: pendingErrCount,
                failed: failedFallback,
              },
              unimportedItems: legacyUnimported,
            };
          }

          if (!allChunksDone) {
            return {
              accounting: summarizeOutcomesAccounting(
                Array.from(outcomesMap.values()),
              ),
              unimportedItems: [],
            };
          }

          // Full-batch deterministic reconciliation keyed by occurrenceId across ALL chunks
          const completeOutcomes: OccurrenceCommitOutcome[] = [];
          const unimportedItems: UnimportedOccurrenceItem[] = [];
          const policyContext =
            existingSession?.effectiveDuplicatePolicy ?? effectiveDuplicatePolicy;

          // Build fallback fingerprint anchor map for exact duplicate references
          const firstAnchorByFp = new Map<string, ParsedQuestion>();
          for (const q of flushedAll) {
            const fp = q.duplicateFlags?.fingerprint;
            if (fp && !firstAnchorByFp.has(fp)) {
              firstAnchorByFp.set(fp, q);
            }
          }

          for (let idx = 0; idx < flushedAll.length; idx += 1) {
            const q = flushedAll[idx];
            const occId = getOccurrenceId(q);
            let outcome = outcomesMap.get(occId);

            if (!outcome) {
              if (
                q.persistenceResult === "persisted" ||
                q.persistenceResult === "consolidated"
              ) {
                outcome = {
                  occurrenceId: occId,
                  occurrenceIndex: q.occurrenceIndex ?? idx,
                  persistenceResult: q.persistenceResult,
                  committedQuestionId: q.committedQuestionId,
                  mergedIntoQuestionId: q.mergedIntoQuestionId,
                };
              } else if (getUserDecision(q).action === "exclude") {
                outcome = {
                  occurrenceId: occId,
                  occurrenceIndex: q.occurrenceIndex ?? idx,
                  persistenceResult: "excluded",
                  reasonKind: "manual_excluded",
                };
              } else if (
                (effectiveValidOnly || effectiveSkipInvalid) &&
                getValidationStatus(q) === "error"
              ) {
                const errIssue = q.issues.find((iss) => iss.severity === "error");
                outcome = {
                  occurrenceId: occId,
                  occurrenceIndex: q.occurrenceIndex ?? idx,
                  persistenceResult: "pending_correction",
                  errorCode: errIssue?.code ?? "VALIDATION_ERROR",
                  reasonKind:
                    errIssue?.code === "NO_CORRECT_ANSWER" ||
                    errIssue?.code === "INVALID_CORRECT_ANSWER"
                      ? "missing_correct_answer"
                      : "validation_error",
                };
              } else {
                outcome = {
                  occurrenceId: occId,
                  occurrenceIndex: q.occurrenceIndex ?? idx,
                  persistenceResult: "failed",
                  errorCode: "UNACCOUNTED_OCCURRENCE",
                  reasonKind: "db_write_error",
                };
              }
            }

            completeOutcomes.push(outcome);

            if (
              outcome.persistenceResult !== "persisted" &&
              outcome.persistenceResult !== "consolidated"
            ) {
              const decision = getUserDecision(q);
              const errIssue = q.issues.find((iss) => iss.severity === "error");

              const isUserManualExclude = decision.action === "exclude";
              const isUserPolicyDupSkip =
                outcome.persistenceResult === "excluded" &&
                (policyContext === "skip" ||
                  outcome.reasonKind === "duplicate_policy_skip" ||
                  outcome.errorCode === "EXACT_DUPLICATE_SKIPPED");
              const isUserPendingInvalidSkip =
                outcome.persistenceResult === "pending_correction" &&
                (effectiveSkipInvalid || effectiveValidOnly);

              const consentedSkip =
                isUserManualExclude ||
                isUserPolicyDupSkip ||
                isUserPendingInvalidSkip;

              let reasonKind: UnimportedReasonKind =
                outcome.reasonKind ??
                (isUserManualExclude
                  ? "manual_excluded"
                  : isUserPolicyDupSkip
                    ? "duplicate_policy_skip"
                    : isUserPendingInvalidSkip
                      ? errIssue?.code === "NO_CORRECT_ANSWER" ||
                        errIssue?.code === "INVALID_CORRECT_ANSWER"
                        ? "missing_correct_answer"
                        : "validation_error"
                      : inferFailedReasonKind(outcome.errorCode));

              if (!consentedSkip && outcome.persistenceResult === "excluded") {
                // Never disguise an unconsented skip as user-approved!
                reasonKind = "db_write_error";
              }

              // Resolve colliding question details if duplicate
              const matchedBatchAnchorId =
                q.duplicateMeta?.matchedOccurrenceId ??
                q.duplicateMeta?.matchedTempId;
              const matchedBatchQ = matchedBatchAnchorId
                ? questionByOccId.get(matchedBatchAnchorId)
                : undefined;
              const fpFallbackAnchor =
                !matchedBatchQ && q.duplicateFlags?.fingerprint
                  ? firstAnchorByFp.get(q.duplicateFlags.fingerprint)
                  : undefined;
              const resolvedAnchorQ =
                matchedBatchQ ??
                (fpFallbackAnchor && getOccurrenceId(fpFallbackAnchor) !== occId
                  ? fpFallbackAnchor
                  : undefined);

              const dupGroup = q.duplicateMeta?.groupId
                ? groupById.get(q.duplicateMeta.groupId)
                : undefined;
              const existingGroupItem = dupGroup?.items.find(
                (it) => it.kind === "existing",
              );

              const dupSourceIndex =
                outcome.duplicateOfSourceIndex ??
                q.duplicateMeta?.matchedQuestionNumber ??
                (resolvedAnchorQ
                  ? resolveQuestionSourceIndex(resolvedAnchorQ)
                  : null);

              const dupFileName =
                q.duplicateMeta?.matchedFileName ??
                resolvedAnchorQ?.source?.fileName ??
                null;

              const dupQuestionId =
                outcome.duplicateOfQuestionId ??
                q.duplicateMeta?.matchedExistingQuestionId ??
                existingGroupItem?.existingQuestionId ??
                null;

              const dupSnippet =
                outcome.duplicateOfPromptSnippet ??
                q.duplicateMeta?.matchedPromptPreview ??
                (resolvedAnchorQ
                  ? resolvedAnchorQ.prompt.trim().slice(0, 120)
                  : existingGroupItem?.promptPreview ?? null);

              unimportedItems.push({
                occurrenceId: occId,
                tempId: q.tempId,
                sourceIndex:
                  outcome.sourceIndex ?? resolveQuestionSourceIndex(q, idx),
                sourceFileName:
                  outcome.sourceFileName ?? q.source?.fileName ?? null,
                prompt: q.prompt.trim() || outcome.promptSnippet || "",
                category: consentedSkip ? "user_skipped" : "failed",
                reasonKind,
                errorCode: outcome.errorCode ?? errIssue?.code ?? null,
                reasonDetail:
                  outcome.reasonDetail ?? errIssue?.message ?? null,
                isDuplicateSkipManual:
                  decision.action === "exclude" &&
                  decision.reason === "duplicate_skip",
                duplicateOfSourceIndex: dupSourceIndex,
                duplicateOfFileName: dupFileName,
                duplicateOfQuestionId: dupQuestionId,
                duplicateOfPromptSnippet: dupSnippet,
                hasBlockingValidationError:
                  getValidationStatus(q) === "error",
              });
            }
          }

          return {
            accounting: summarizeOutcomesAccounting(completeOutcomes),
            unimportedItems,
          };
        };

        const buildFailedList = (
          outcomesMap: ReadonlyMap<string, OccurrenceCommitOutcome>,
          chunkErrors?: CommitApiData["errors"],
        ): CommitFailedOccurrence[] => {
          const list: CommitFailedOccurrence[] = [];
          const seen = new Set<string>();
          for (const outcome of outcomesMap.values()) {
            if (outcome.persistenceResult === "failed") {
              seen.add(outcome.occurrenceId);
              list.push({
                occurrenceId: outcome.occurrenceId,
                occurrenceIndex: outcome.occurrenceIndex,
                code: outcome.errorCode ?? "COMMIT_FAILED",
                message:
                  outcome.reasonDetail ?? outcome.errorCode ?? "COMMIT_FAILED",
              });
            }
          }
          for (const errItem of chunkErrors ?? []) {
            const occId = errItem.occurrenceId ?? `err-${errItem.index}`;
            if (!seen.has(occId)) {
              seen.add(occId);
              list.push({
                occurrenceId: occId,
                occurrenceIndex: errItem.index,
                code: errItem.code,
                message: errItem.message,
              });
            }
          }
          return list;
        };

        setStep(3);
        setCommitProgress((prev) => ({
          status: "committing",
          importSessionId,
          mode: effectiveMode,
          completedChunks: completedChunkIndices.size,
          totalChunks: chunks.length,
          totalSourceCount: flushedAll.length,
          confirmedImportCount,
          submittedCount: sanitizedQuestions.length,
          importedCount: existingSession?.totalImported ?? 0,
          skippedCount: existingSession?.totalSkipped ?? 0,
          replacedCount: totalReplaced,
          failedCount: 0,
          pendingCorrectionCount: 0,
          totalSetQuestions: finalSetTotal,
          accounting: existingSession?.lastAccounting ?? null,
          reconciliation: lastReconciliation,
          failedOccurrences: [],
          unimportedItems: prev.unimportedItems ?? [],
          errorMessage: null,
        }));

        const retryAttemptSeed = isIncrementalFollowUp
          ? `retry-${crypto.randomUUID().slice(0, 8)}`
          : null;

        try {
          let lastChunkErrors: CommitApiData["errors"] = [];
          let lastServerScope: "session" | "chunk_fallback" | undefined =
            undefined;

          for (let i = 0; i < chunks.length; i += 1) {
            if (!isIncrementalFollowUp && completedChunkIndices.has(i)) {
              continue;
            }

            const chunk = chunks[i];
            const idempotencyKey = retryAttemptSeed
              ? `${importSessionId}-${retryAttemptSeed}-chunk-${i}`
              : `${importSessionId}-chunk-${i}`;
            const isFinalChunk = i === chunks.length - 1;

            const response = await fetch("/api/import/commit", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                studySetId,
                importSessionId,
                idempotencyKey,
                importJobId,
                batchId: batchIdRef.current,
                ...(doneBatchFilesMeta.length > 0
                  ? { batchFilesMeta: doneBatchFilesMeta }
                  : {}),
                isFirstChunk:
                  i === 0 &&
                  !isIncrementalFollowUp &&
                  alreadyPersistedIds.size === 0 &&
                  completedChunkIndices.size === 0,
                isFinalChunk,
                chunkIndex: chunk.chunkIndex,
                totalChunks: chunks.length,
                tempMediaPathsToCleanup:
                  isFinalChunk && allCleanableTempPaths.length > 0
                    ? allCleanableTempPaths
                    : undefined,
                sourceFormat: formatOverride ?? detectedFormat,
                fileName: parsedFileName,
                fileSizeBytes,
                answerRule,
                mode: effectiveMode,
                duplicatePolicy: effectiveDuplicatePolicy,
                skipInvalidRows: effectiveSkipInvalid,
                defaultChapter: defaultChapter.trim() || undefined,
                defaultTags: defaultTags.length > 0 ? defaultTags : undefined,
                totalDetectedOverall: flushedAll.length,
                questions: chunk.items,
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

            const data = payload.data;
            if (data.importSessionId) {
              importSessionId = data.importSessionId;
            }
            if (data.importJobId) {
              importJobId = data.importJobId;
            }
            if (data.sessionAccountingScope) {
              lastServerScope = data.sessionAccountingScope;
            }
            if (data.sessionAccounting) {
              lastServerAccounting = data.sessionAccounting;
            }

            if (Array.isArray(data.outcomes) && data.outcomes.length > 0) {
              for (const outcome of data.outcomes) {
                outcomesByOccurrenceId.set(outcome.occurrenceId, outcome);
              }
              setQuestions((prev) => {
                const updated = prev.map((q) => {
                  const outcome = outcomesByOccurrenceId.get(getOccurrenceId(q));
                  if (!outcome) return q;
                  return {
                    ...q,
                    persistenceResult: outcome.persistenceResult,
                    committedQuestionId:
                      outcome.committedQuestionId ?? q.committedQuestionId,
                    mergedIntoQuestionId:
                      outcome.mergedIntoQuestionId ?? q.mergedIntoQuestionId,
                    commitErrorCode: outcome.errorCode ?? null,
                  };
                });
                latestQuestionsRef.current = updated;
                return updated;
              });
            } else {
              legacyAccumImported += data.importedCount;
              legacyAccumSkipped += data.skippedCount;
            }

            for (const retained of data.retainedTempPaths ?? []) {
              serverRetainedTempPaths.add(retained);
            }

            if (!isIncrementalFollowUp) {
              replacedByChunkIndex.set(chunk.chunkIndex, data.replacedCount);
              totalReplaced = Array.from(replacedByChunkIndex.values()).reduce(
                (sum, val) => sum + val,
                0,
              );
            } else {
              totalReplaced += data.replacedCount;
            }

            if (data.reconciliation) {
              lastReconciliation = data.reconciliation;
              finalSetTotal = data.reconciliation.finalVisibleStudySetCount;
            } else {
              finalSetTotal = data.totalSetQuestions;
            }

            if (Array.isArray(data.errors) && data.errors.length > 0) {
              lastChunkErrors = data.errors;
            }

            completedChunkIndices.add(i);
            const chunkProgressDone =
              completedChunkIndices.size >= chunks.length;

            const currentFailed = buildFailedList(
              outcomesByOccurrenceId,
              lastChunkErrors,
            );
            const resolved = resolveSessionLedger(
              outcomesByOccurrenceId,
              chunkProgressDone,
              lastServerAccounting,
              lastServerScope,
            );

            const uiAccounting = resolved.accounting;
            const totalImportedResolved = uiAccounting.persisted;
            const totalSkippedResolved =
              uiAccounting.excluded + uiAccounting.pendingCorrection;

            // Normalize multi-chunk fallback reconciliation so single-chunk expectedNewRecords doesn't false-alarm when cumulative outcomes balance!
            if (
              chunkProgressDone &&
              lastReconciliation &&
              chunks.length > 1 &&
              outcomesByOccurrenceId.size > 0 &&
              uiAccounting.failed === 0 &&
              lastReconciliation.actualCommittedNewRecords <
                uiAccounting.persisted
            ) {
              lastReconciliation = {
                ...lastReconciliation,
                expectedNewRecords: uiAccounting.persisted,
                actualCommittedNewRecords: uiAccounting.persisted,
                isReconciled:
                  lastReconciliation.isReconciled &&
                  lastReconciliation.countTriggerSynced,
                isBalanced:
                  lastReconciliation.isReconciled &&
                  lastReconciliation.countTriggerSynced,
              };
            }

            const effectivePolicyStored =
              existingSession?.effectiveDuplicatePolicy ??
              effectiveDuplicatePolicy;

            commitSessionRef.current = {
              batchId: commitKeySeed,
              importSessionId,
              importJobId,
              confirmedImportCount,
              effectiveDuplicatePolicy: effectivePolicyStored,
              completedChunkIndices: new Set(completedChunkIndices),
              outcomesByOccurrenceId: new Map(outcomesByOccurrenceId),
              replacedByChunkIndex: new Map(replacedByChunkIndex),
              retainedTempPaths: new Set(serverRetainedTempPaths),
              totalImported: totalImportedResolved,
              totalSkipped: totalSkippedResolved,
              totalReplaced,
              finalSetTotal,
              lastAccounting: uiAccounting,
              lastReconciliation,
              failedOccurrences: currentFailed,
              unimportedItems: resolved.unimportedItems,
            };

            const unconsentedFailedCount = resolved.unimportedItems.filter(
              (u) => u.category === "failed",
            ).length;
            const mergedFailedCount = Math.max(
              currentFailed.length,
              unconsentedFailedCount,
              uiAccounting.failed,
            );

            const nextStatus: CommitProgressState["status"] = chunkProgressDone
              ? mergedFailedCount > 0
                ? "partial_failure"
                : "completed"
              : "committing";

            setCommitProgress({
              status: nextStatus,
              importSessionId,
              mode: effectiveMode,
              completedChunks: completedChunkIndices.size,
              totalChunks: chunks.length,
              totalSourceCount: flushedAll.length,
              confirmedImportCount,
              submittedCount: sanitizedQuestions.length,
              importedCount: totalImportedResolved,
              skippedCount: totalSkippedResolved,
              replacedCount: totalReplaced,
              failedCount: mergedFailedCount,
              pendingCorrectionCount: uiAccounting.pendingCorrection,
              totalSetQuestions: finalSetTotal,
              accounting: uiAccounting,
              reconciliation: lastReconciliation,
              failedOccurrences: currentFailed,
              unimportedItems: resolved.unimportedItems,
              errorMessage:
                nextStatus === "partial_failure"
                  ? vi
                    ? `${mergedFailedCount} câu hỏi chưa thể lưu hoàn tất.`
                    : `${mergedFailedCount} question(s) failed to save.`
                  : null,
            });
          }

          const finalResolved = resolveSessionLedger(
            outcomesByOccurrenceId,
            true,
            lastServerAccounting,
            lastServerScope,
          );
          const finalAccounting = finalResolved.accounting;
          const finalFailed = buildFailedList(
            outcomesByOccurrenceId,
            lastChunkErrors,
          );
          const finalFailedCount = Math.max(
            finalFailed.length,
            finalAccounting.failed,
            finalResolved.unimportedItems.filter((u) => u.category === "failed")
              .length,
          );

          const hasReconciliationError = Boolean(
            lastReconciliation &&
              (!lastReconciliation.isReconciled ||
                lastReconciliation.isBalanced === false ||
                !lastReconciliation.countTriggerSynced ||
                lastReconciliation.actualCommittedNewRecords <
                  lastReconciliation.expectedNewRecords),
          );

          const persistedOrConsolidated =
            finalAccounting.persisted + finalAccounting.consolidated;
          const hasConfirmedMismatch =
            persistedOrConsolidated !== confirmedImportCount;

          if (
            serverRetainedTempPaths.size === 0 &&
            finalAccounting.pendingCorrection === 0 &&
            finalFailedCount === 0
          ) {
            stagedTempPathsRef.current.clear();
            commitSucceededRef.current = !hasConfirmedMismatch;
          } else {
            for (const cleaned of allCleanableTempPaths) {
              if (!serverRetainedTempPaths.has(cleaned)) {
                stagedTempPathsRef.current.delete(cleaned);
              }
            }
            commitSucceededRef.current =
              finalFailedCount === 0 &&
              !hasReconciliationError &&
              !hasConfirmedMismatch;
          }

          setEditingRemainingOnly(false);
          editingRemainingOnlyRef.current = false;

          if (finalSetTotal > 0 || effectiveMode === "replace") {
            setCommittedExistingQuestionCount(finalSetTotal);
          }

          await invalidateStudySetCaches(queryClient, studySetId);
          router.refresh();

          if (hasReconciliationError || hasConfirmedMismatch) {
            toast.error(
              vi
                ? "Cảnh báo: Số câu hỏi lưu thành công chưa khớp số lượng đã xác nhận."
                : "Warning: Saved question count did not match the confirmed import count.",
            );
          } else if (finalFailedCount > 0) {
            toast.warning(
              vi
                ? `Đã lưu ${finalAccounting.persisted.toLocaleString()} câu hỏi, còn ${finalFailedCount.toLocaleString()} câu chưa lưu được.`
                : `Saved ${finalAccounting.persisted.toLocaleString()} question(s); ${finalFailedCount.toLocaleString()} failed and can be retried.`,
            );
          } else if (finalAccounting.pendingCorrection > 0) {
            toast.warning(
              vi
                ? `Đã lưu ${finalAccounting.persisted.toLocaleString()} câu hợp lệ (${finalAccounting.pendingCorrection.toLocaleString()} câu chờ sửa lỗi).`
                : `Saved ${finalAccounting.persisted.toLocaleString()} valid question(s) (${finalAccounting.pendingCorrection.toLocaleString()} pending correction).`,
            );
          } else {
            toast.success(
              vi
                ? `Đã nhập thành công ${finalAccounting.persisted.toLocaleString()} câu hỏi.`
                : `Imported ${finalAccounting.persisted.toLocaleString()} question(s) successfully.`,
            );
          }
        } catch (err) {
          const partialAcc =
            outcomesByOccurrenceId.size > 0
              ? summarizeOutcomesAccounting(
                  Array.from(outcomesByOccurrenceId.values()),
                )
              : null;
          const partialImported =
            partialAcc?.persisted ?? legacyAccumImported;

          if (partialImported > 0 || totalReplaced > 0) {
            void invalidateStudySetCaches(queryClient, studySetId);
            router.refresh();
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
            importSessionId,
            mode: effectiveMode,
            totalSourceCount: flushedAll.length,
            confirmedImportCount,
            importedCount: partialImported,
            skippedCount:
              partialAcc
                ? partialAcc.excluded + partialAcc.pendingCorrection
                : legacyAccumSkipped,
            replacedCount: totalReplaced,
            totalSetQuestions: finalSetTotal,
            accounting:
              partialAcc ?? {
                detected: flushedAll.length,
                persisted: partialImported,
                excluded: legacyAccumSkipped,
                consolidated: 0,
                pendingCorrection: 0,
                failed: Math.max(
                  0,
                  flushedAll.length - (partialImported + legacyAccumSkipped),
                ),
              },
            reconciliation: lastReconciliation,
            errorMessage: msg,
          }));
          toast.error(msg);
        }
      } finally {
        isSubmittingRef.current = false;
        setIsCommitting(false);
      }
    },
    [
      answerRule,
      defaultChapter,
      defaultTagsText,
      detectedFormat,
      duplicateGroups,
      duplicatePolicy,
      fileSizeBytes,
      flushBatchRevalidation,
      formatOverride,
      liveExistingQuestionCount,
      mode,
      parsedFileName,
      queryClient,
      router,
      skipInvalidRows,
      studySetId,
      vi,
    ],
  );

  const handleEditOccurrenceFromStep3 = React.useCallback(
    (occurrenceId: string) => {
      if (isSubmittingRef.current || isCommitting) return;
      const currentList = latestQuestionsRef.current;
      const targetIdx = currentList.findIndex(
        (q) =>
          getOccurrenceId(q) === occurrenceId || q.tempId === occurrenceId,
      );
      if (targetIdx === -1) return;

      const targetQ = currentList[targetIdx];
      const sourceIndex = resolveQuestionSourceIndex(targetQ, targetIdx);
      const hasAlreadyPersisted = currentList.some(
        (q) =>
          q.persistenceResult === "persisted" ||
          q.persistenceResult === "consolidated",
      );

      if (hasAlreadyPersisted) {
        editingRemainingOnlyRef.current = true;
        setEditingRemainingOnly(true);
      }

      // If duplicatePolicy was "skip", materialize any OTHER policy-skipped exact duplicates as explicit excludes
      // and switch duplicatePolicy to "keep_both" so ONLY the target item becomes active!
      const wasPolicySkip = duplicatePolicy === "skip";
      const currentAutoSkipIds = wasPolicySkip
        ? computeAutoSkippedExactIds(currentList, mode)
        : new Set<string>();

      if (wasPolicySkip) {
        setDuplicatePolicy("keep_both");
        setDuplicateChoiceMode("review_each");
      }

      setQuestions((prev) => {
        const nextList = prev.map((q) => {
          const occId = getOccurrenceId(q);
          if (occId === occurrenceId || q.tempId === occurrenceId) {
            return {
              ...withUserDecision(q, { action: "keep" }),
              persistenceResult: undefined,
              committedQuestionId: null,
              mergedIntoQuestionId: null,
              commitErrorCode: null,
            };
          }
          if (
            wasPolicySkip &&
            currentAutoSkipIds.has(occId) &&
            q.persistenceResult !== "persisted" &&
            q.persistenceResult !== "consolidated"
          ) {
            return withUserDecision(q, {
              action: "exclude",
              reason: "duplicate_skip",
            });
          }
          return q;
        });
        latestQuestionsRef.current = nextList;
        return nextList;
      });

      setFocusQuestionRequest({
        occurrenceId: getOccurrenceId(targetQ),
        tempId: targetQ.tempId,
        sourceIndex,
        nonce: Date.now(),
      });
      setStep(2);
    },
    [duplicatePolicy, isCommitting, mode],
  );

  const handleRetryOccurrenceFromStep3 = React.useCallback(
    (occurrenceId: string) => {
      if (isSubmittingRef.current || isCommitting) return;
      const currentList = latestQuestionsRef.current;
      const targetQ = currentList.find(
        (q) =>
          getOccurrenceId(q) === occurrenceId || q.tempId === occurrenceId,
      );
      if (!targetQ) return;
      if (getValidationStatus(targetQ) === "error") {
        handleEditOccurrenceFromStep3(occurrenceId);
        return;
      }

      const reIncluded = {
        ...withUserDecision(targetQ, { action: "keep" }),
        persistenceResult: undefined,
        commitErrorCode: null,
      };

      setQuestions((prev) => {
        const nextList = prev.map((q) =>
          getOccurrenceId(q) === occurrenceId || q.tempId === occurrenceId
            ? reIncluded
            : q,
        );
        latestQuestionsRef.current = nextList;
        return nextList;
      });

      void executeCommit([reIncluded], {
        isTargetedUnimportedRetry: true,
        duplicatePolicyOverride: "keep_both",
        modeOverride: "append",
        skipInvalidRowsOverride: false,
        validOnlyOverride: false,
      });
    },
    [executeCommit, handleEditOccurrenceFromStep3, isCommitting],
  );

  const handleBackToFixRemaining = React.useCallback(() => {
    const hasAlreadyPersisted = latestQuestionsRef.current.some(
      (q) =>
        q.persistenceResult === "persisted" ||
        q.persistenceResult === "consolidated",
    );
    if (hasAlreadyPersisted) {
      editingRemainingOnlyRef.current = true;
      setEditingRemainingOnly(true);
    }
    setStep(2);
  }, []);

  const handleRequestImport = React.useCallback(() => {
    if (isSubmittingRef.current || isCommitting) return;
    const flushed = flushBatchRevalidation();
    const pool = editingRemainingOnlyRef.current
      ? flushed.filter(
          (q) =>
            q.persistenceResult !== "persisted" &&
            q.persistenceResult !== "consolidated",
        )
      : flushed;
    const exactSkips =
      duplicatePolicy === "skip"
        ? computeAutoSkippedExactIds(flushed, mode)
        : new Set<string>();
    const activeRows = pool.filter((q) => {
      const d = getUserDecision(q);
      if (d.action === "exclude") return false;
      if (
        skipInvalidRows &&
        d.action !== "merge_into" &&
        getValidationStatus(q) === "error"
      ) {
        return false;
      }
      if (
        duplicatePolicy === "skip" &&
        d.action === "keep" &&
        exactSkips.has(getOccurrenceId(q))
      ) {
        return false;
      }
      return true;
    });
    if (activeRows.length === 0) return;

    if (mode === "replace" && !editingRemainingOnlyRef.current) {
      setPendingPartialCommitOnly(false);
      setConfirmReplaceOpen(true);
      return;
    }
    void executeCommit(undefined, {
      skipInvalidRowsOverride: skipInvalidRows,
      validOnlyOverride: false,
    });
  }, [
    duplicatePolicy,
    executeCommit,
    flushBatchRevalidation,
    isCommitting,
    mode,
    skipInvalidRows,
  ]);

  const handleRequestPartialValidImport = React.useCallback(() => {
    if (isSubmittingRef.current || isCommitting) return;
    const flushed = flushBatchRevalidation();
    const pool = editingRemainingOnlyRef.current
      ? flushed.filter(
          (q) =>
            q.persistenceResult !== "persisted" &&
            q.persistenceResult !== "consolidated",
        )
      : flushed;
    const validRows = pool.filter((q) => {
      const d = getUserDecision(q);
      if (d.action === "exclude") return false;
      if (d.action === "merge_into") return true;
      return getValidationStatus(q) !== "error";
    });
    if (validRows.length === 0) return;

    if (mode === "replace" && !editingRemainingOnlyRef.current) {
      setPendingPartialCommitOnly(true);
      setConfirmReplaceOpen(true);
      return;
    }
    void executeCommit(validRows, {
      skipInvalidRowsOverride: true,
      validOnlyOverride: true,
    });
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
    setDuplicateGroups([]);
    setDetectedChapters([]);
    setFormatOverride(undefined);
    setSelectedSheet(undefined);
    setHeaderRowCount(undefined);
    setColumnMapping(EMPTY_MAPPING);
    setAnswerRule({ mode: "auto" });
    setMode("append");
    setDuplicatePolicy("keep_both");
    setDuplicateChoiceMode("keep_all");
    setReviewDuplicatesSignal(0);
    setFocusQuestionRequest(null);
    setEditingRemainingOnly(false);
    editingRemainingOnlyRef.current = false;
    setSkipInvalidRows(false);
    setIsScannedPdf(false);
    setParseError(null);
    setAdvancedOpen(false);
    setPendingPartialCommitOnly(false);
    setCommitProgress(IDLE_COMMIT_PROGRESS);
    lastCommitValidOnlyRef.current = false;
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
    remainingErrorCount > 0 &&
    !skipInvalidRows &&
    validReadyQuestions.length > 0;

  const hasAnyDuplicates =
    smartCounts.exactDuplicates > 0 ||
    smartCounts.nearDuplicates > 0 ||
    smartCounts.sameTextDifferentImage > 0;

  const similarContentCount =
    smartCounts.nearDuplicates + smartCounts.sameTextDifferentImage;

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
            const hasCompletedCleanly =
              step === 3 &&
              commitProgress.status === "completed" &&
              (commitProgress.failedCount ?? 0) === 0 &&
              (commitProgress.pendingCorrectionCount ?? 0) === 0 &&
              (commitProgress.unimportedItems?.length ?? 0) === 0 &&
              (!commitProgress.reconciliation ||
                (commitProgress.reconciliation.isReconciled &&
                  commitProgress.reconciliation.isBalanced !== false));
            const canGoBack =
              s.step < step &&
              commitProgress.status !== "committing" &&
              !hasCompletedCleanly;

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
              accept=".docx,.xlsx,.pdf,.csv,.tsv,.txt,.md,.json,.doc,.xls"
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
                        ? `Đã nhận diện ${questions.length.toLocaleString()} câu hỏi${
                            smartCounts.excludedCount > 0 || smartCounts.mergedCount > 0
                              ? ` (${validReadyQuestions.length.toLocaleString()} giữ nhập · ${smartCounts.mergedCount.toLocaleString()} gộp · ${smartCounts.excludedCount.toLocaleString()} loại trừ)`
                              : ""
                          }, không có lỗi. Bạn có thể bấm trực tiếp vào đáp án bên dưới để chỉnh nhanh hoặc nhập ngay.`
                        : `${questions.length.toLocaleString()} question(s) detected${
                            smartCounts.excludedCount > 0 || smartCounts.mergedCount > 0
                              ? ` (${validReadyQuestions.length.toLocaleString()} to save · ${smartCounts.mergedCount.toLocaleString()} merged · ${smartCounts.excludedCount.toLocaleString()} excluded)`
                              : ""
                          } with 0 errors. Tap any option below to adjust answers, or import right away.`}
                    </span>
                  </div>
                )}

              {!isScannedPdf &&
                duplicatePolicy === "skip" &&
                smartCounts.exactDuplicates > 0 && (
                  <div
                    role="status"
                    className="flex items-start gap-2 rounded-lg border border-warning/50 bg-warning-subtle px-3 py-2 text-xs text-warning-subtle-foreground sm:text-sm"
                  >
                    <AlertTriangle
                      className="mt-0.5 size-4 shrink-0"
                      aria-hidden="true"
                    />
                    <span>
                      {vi
                        ? `Chế độ "Bỏ qua trùng 100%" đang bật: ${smartCounts.exactDuplicates.toLocaleString()} câu trùng chính xác có thể bị bỏ qua khi lưu. Chuyển sang "Giữ tất cả (Mặc định)" bên dưới nếu bạn muốn giữ toàn bộ câu hỏi.`
                        : `"Skip Exact" duplicate policy is active: ${smartCounts.exactDuplicates.toLocaleString()} exact duplicate(s) may be excluded on commit. Switch to "Keep All (Default)" below to preserve every question.`}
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

          {/* Prominent Duplicate Warning & Choice Panel (outside <details>) */}
          {hasAnyDuplicates && (
            <Step2DuplicateChoicePanel
              locale={locale}
              choiceMode={duplicateChoiceMode}
              onChoiceModeChange={handleDuplicateChoiceModeChange}
              exactDuplicatesCount={smartCounts.exactDuplicates}
              similarContentCount={similarContentCount}
              autoSkippedExactCount={autoSkippedExactIds.size}
              manuallyExcludedCount={manuallyExcludedInPoolCount}
              willImportCount={readyToImportQuestions.length}
              totalSourceCount={candidatePoolQuestions.length}
              existingQuestionCount={liveExistingQuestionCount}
              saveMode={mode}
              onRestoreManuallyExcluded={handleRestoreManuallyExcluded}
            />
          )}

          {/* Visible Save Mode & Metadata Controls */}
          <ImportOptionsPanel
            locale={locale}
            mode={mode}
            onModeChange={handleModeChange}
            duplicatePolicy={duplicatePolicy}
            onDuplicatePolicyChange={handleDuplicatePolicyChange}
            skipInvalidRows={skipInvalidRows}
            onSkipInvalidRowsChange={setSkipInvalidRows}
            defaultChapter={defaultChapter}
            onDefaultChapterChange={setDefaultChapter}
            defaultTagsText={defaultTagsText}
            onDefaultTagsTextChange={setDefaultTagsText}
            summary={summary}
            existingQuestionCount={liveExistingQuestionCount}
            hideDuplicateSection={hasAnyDuplicates}
            embedded={false}
          />

          {/* Collapsible Native <details> Advanced Parse Options */}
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
                    ? "Tùy chọn phân tích tệp (Định dạng, Cột & Quy tắc đáp án)"
                    : "Advanced parse options (Format, Columns & Answer Rules)"}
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
            reviewDuplicatesSignal={reviewDuplicatesSignal}
            focusQuestionRequest={focusQuestionRequest}
            onUpdateQuestion={handleUpdateQuestion}
            onDeleteQuestion={handleDeleteQuestion}
            onDeleteQuestions={handleDeleteQuestions}
            onBulkSetExcluded={handleBulkSetExcluded}
            onBulkSetDecision={handleBulkSetDecision}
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
            existingQuestionCount={liveExistingQuestionCount}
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
                  ? { skipInvalidRowsOverride: true, validOnlyOverride: true }
                  : { skipInvalidRowsOverride: skipInvalidRows, validOnlyOverride: false },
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
          onBackToFixRemaining={handleBackToFixRemaining}
          onEditOccurrence={handleEditOccurrenceFromStep3}
          onRetryOccurrence={handleRetryOccurrenceFromStep3}
          onRetryCommit={() => {
            void executeCommit(undefined, {
              skipInvalidRowsOverride: lastCommitSkipInvalidRef.current,
              validOnlyOverride: lastCommitValidOnlyRef.current,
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
