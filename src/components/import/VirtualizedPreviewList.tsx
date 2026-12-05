"use client";

import * as React from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeftRight,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Edit3,
  EyeOff,
  FileText,
  GitMerge,
  Image as ImageIcon,
  ImageOff,
  Plus,
  RotateCcw,
  Trash2,
  X,
  ZoomIn,
} from "lucide-react";
import {
  ImageLightbox,
  type LightboxImageItem,
} from "@/components/media/ImageLightbox";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { DuplicateGroup } from "@/lib/import/duplicate-detector";
import { countQuestionValidImages } from "@/lib/import/media-diagnostics";
import {
  getOccurrenceId,
  getUserDecision,
  getValidationStatus,
  withUserDecision,
} from "@/lib/import/occurrence-utils";
import {
  computeSmartReviewCounts,
  filterReviewQuestions,
} from "@/lib/import/review-classifier";
import { stripLeadingOptionPrefix } from "@/lib/import/text-utils";
import { cn } from "@/lib/utils";
import type { Locale } from "@/types/domain";
import type {
  ImportPreviewSummary,
  ParsedMediaAttachment,
  ParsedOption,
  ParsedQuestion,
  QuestionUserDecision,
  SmartReviewCounts,
  SmartReviewFilterKey,
} from "@/types/import";
import { DuplicateGroupDrawer } from "./DuplicateGroupDrawer";
import {
  formatSourceLocation,
  getDetectionSourceBadge,
  getDuplicateMatchLabel,
  getImportErrorCodeLabel,
  getPersistenceResultLabel,
  getQuestionTypeLabel,
} from "./import-copy";
import { ImportImageEditor } from "./ImportImageEditor";
import { SmartReviewDashboard } from "./SmartReviewDashboard";

export interface PreviewFocusQuestionRequest {
  occurrenceId: string;
  tempId: string;
  sourceIndex: number;
  nonce: number;
}

export interface VirtualizedPreviewListProps {
  locale: Locale;
  questions: ParsedQuestion[];
  summary: ImportPreviewSummary;
  counts?: SmartReviewCounts;
  duplicateGroups?: DuplicateGroup[];
  detectedChapters: string[];
  allowInlineEdit: boolean;
  reviewDuplicatesSignal?: number;
  focusQuestionRequest?: PreviewFocusQuestionRequest | null;
  onUpdateQuestion: (
    tempId: string,
    updater: (q: ParsedQuestion) => ParsedQuestion,
  ) => void;
  onDeleteQuestion?: (tempId: string) => void;
  onDeleteQuestions?: (tempIds: string[]) => void;
  onBulkSetExcluded?: (tempIds: string[], excluded: boolean) => void;
  onBulkSetDecision?: (
    occurrenceIds: string[],
    decision: QuestionUserDecision,
  ) => void;
  onMoveMediaToQuestion?: (
    sourceTempId: string,
    mediaId: string,
    sourceSlot: "prompt" | string,
    targetQuestionIndex: number,
  ) => void;
}

const FALLBACK_BLOB_PREFIX = "blob:studyhub-fallback/";

function isRenderablePreviewSrc(url: string | undefined): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith(FALLBACK_BLOB_PREFIX)) return false;
  return (
    trimmed.startsWith("data:image/") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("/api/uploads/") ||
    trimmed.startsWith("blob:")
  );
}

function getPreviewThumbSrc(media: ParsedMediaAttachment): string | null {
  if (media.status === "broken") return null;
  if (isRenderablePreviewSrc(media.thumbUrl)) return media.thumbUrl!.trim();
  if (isRenderablePreviewSrc(media.dataUrl)) return media.dataUrl!.trim();
  if (isRenderablePreviewSrc(media.previewUrl)) return media.previewUrl!.trim();
  if (isRenderablePreviewSrc(media.previewPath)) return media.previewPath.trim();
  return null;
}

function recomputeMediaFlags(q: ParsedQuestion): ParsedQuestion {
  const stillFloating =
    (q.promptMedia ?? []).some((m) => m.ambiguous) ||
    (q.explanationMedia ?? []).some((m) => m.ambiguous) ||
    q.options.some((o) => (o.media ?? []).some((m) => m.ambiguous));

  const counts = countQuestionValidImages(q);
  const nextIssues = q.issues.filter((issue) => {
    if (issue.code === "AMBIGUOUS_MEDIA_MAPPING" && !stillFloating) return false;
    if (issue.code === "BROKEN_OR_MISSING_IMAGE" && counts.broken === 0) return false;
    return true;
  });

  return {
    ...q,
    ambiguousMedia: stillFloating ? true : undefined,
    issues: nextIssues,
  };
}

export function VirtualizedPreviewList({
  locale,
  questions,
  summary: _summary,
  counts: externalCounts,
  duplicateGroups = [],
  detectedChapters,
  allowInlineEdit,
  reviewDuplicatesSignal = 0,
  focusQuestionRequest = null,
  onUpdateQuestion,
  onDeleteQuestion,
  onDeleteQuestions,
  onBulkSetExcluded,
  onBulkSetDecision,
  onMoveMediaToQuestion,
}: VirtualizedPreviewListProps) {
  void _summary;
  const vi = locale !== "en";

  const [activeFilters, setActiveFilters] = React.useState<Set<SmartReviewFilterKey>>(
    () => new Set(),
  );
  const [sourceFile, setSourceFile] = React.useState<string>("all");
  const [searchQuery, setSearchQuery] = React.useState("");
  const deferredSearchQuery = React.useDeferredValue(searchQuery);
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [autoExpandDuplicates, setAutoExpandDuplicates] = React.useState(false);
  const [selectedIdsRaw, setSelectedIdsRaw] = React.useState<Set<string>>(
    () => new Set(),
  );
  const [lightboxState, setLightboxState] = React.useState<{
    images: LightboxImageItem[];
    index: number;
  } | null>(null);
  const scrollParentRef = React.useRef<HTMLDivElement | null>(null);
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const lastReviewSignalRef = React.useRef<number>(0);
  const lastFocusNonceRef = React.useRef<number>(0);

  React.useEffect(() => {
    if (
      reviewDuplicatesSignal > 0 &&
      reviewDuplicatesSignal !== lastReviewSignalRef.current
    ) {
      lastReviewSignalRef.current = reviewDuplicatesSignal;
      setActiveFilters(new Set(["duplicates"]));
      setSearchQuery("");
      setAutoExpandDuplicates(true);
      containerRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    }
  }, [reviewDuplicatesSignal]);

  React.useEffect(() => {
    if (
      focusQuestionRequest &&
      focusQuestionRequest.nonce !== lastFocusNonceRef.current
    ) {
      lastFocusNonceRef.current = focusQuestionRequest.nonce;
      setActiveFilters(new Set());
      setSourceFile("all");
      setSearchQuery(`#${focusQuestionRequest.sourceIndex}`);
      setEditingId(focusQuestionRequest.tempId);
      containerRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    }
  }, [focusQuestionRequest]);

  const counts = React.useMemo(
    () => externalCounts ?? computeSmartReviewCounts(questions),
    [externalCounts, questions],
  );

  const effectiveSourceFile =
    sourceFile !== "all" &&
    !Object.prototype.hasOwnProperty.call(counts.bySourceFile, sourceFile)
      ? "all"
      : sourceFile;

  const questionById = React.useMemo(() => {
    const map = new Map<string, ParsedQuestion>();
    for (const q of questions) {
      const occId = getOccurrenceId(q);
      map.set(occId, q);
      if (q.tempId !== occId) {
        map.set(q.tempId, q);
      }
    }
    return map;
  }, [questions]);

  const groupById = React.useMemo(() => {
    const map = new Map<string, DuplicateGroup>();
    for (const g of duplicateGroups) {
      map.set(g.groupId, g);
    }
    return map;
  }, [duplicateGroups]);

  const selectedTempIds = React.useMemo(() => {
    if (selectedIdsRaw.size === 0) return selectedIdsRaw;
    const pruned = new Set<string>();
    for (const id of selectedIdsRaw) {
      if (questionById.has(id)) {
        pruned.add(id);
      }
    }
    return pruned;
  }, [questionById, selectedIdsRaw]);

  const filteredQuestions = React.useMemo(
    () =>
      filterReviewQuestions(questions, {
        activeFilters,
        sourceFile: effectiveSourceFile,
        searchQuery: deferredSearchQuery,
      }),
    [questions, activeFilters, effectiveSourceFile, deferredSearchQuery],
  );

  // eslint-disable-next-line react-hooks/incompatible-library
  const rowVirtualizer = useVirtualizer({
    count: filteredQuestions.length,
    getScrollElement: () => scrollParentRef.current,
    getItemKey: (index) => {
      const item = filteredQuestions[index];
      return item ? getOccurrenceId(item) : index;
    },
    estimateSize: (index) => {
      const item = filteredQuestions[index];
      if (!item) return 220;
      if (getOccurrenceId(item) === editingId || item.tempId === editingId) {
        return 520;
      }
      return item.options.length > 0 ? 240 + item.options.length * 36 : 190;
    },
    overscan: 6,
  });

  const handleToggleFilter = React.useCallback((key: SmartReviewFilterKey) => {
    if (key === "all") {
      setActiveFilters(new Set());
      return;
    }
    setActiveFilters((prev) => {
      const next = new Set(prev);
      next.delete("all");
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }, []);

  const handleClearFilters = React.useCallback(() => {
    setActiveFilters(new Set());
    setSourceFile("all");
    setSearchQuery("");
  }, []);

  const handleSelectAllFiltered = React.useCallback(() => {
    setSelectedIdsRaw((prev) => {
      const next = new Set(prev);
      for (const q of filteredQuestions) {
        next.add(getOccurrenceId(q));
      }
      return next;
    });
  }, [filteredQuestions]);

  const handleDeselectFiltered = React.useCallback(() => {
    setSelectedIdsRaw((prev) => {
      const next = new Set(prev);
      for (const q of filteredQuestions) {
        next.delete(getOccurrenceId(q));
        if (q.tempId !== getOccurrenceId(q)) {
          next.delete(q.tempId);
        }
      }
      return next;
    });
  }, [filteredQuestions]);

  const handleSelectValidOnly = React.useCallback(() => {
    const next = new Set<string>();
    for (const q of questions) {
      if (
        getUserDecision(q).action !== "exclude" &&
        getValidationStatus(q) !== "error"
      ) {
        next.add(getOccurrenceId(q));
      }
    }
    setSelectedIdsRaw(next);
  }, [questions]);

  const applyBulkDecision = React.useCallback(
    (ids: string[], decision: QuestionUserDecision) => {
      if (ids.length === 0) return;
      if (onBulkSetDecision) {
        onBulkSetDecision(ids, decision);
        return;
      }
      if (decision.action === "exclude" && onBulkSetExcluded) {
        onBulkSetExcluded(ids, true);
        return;
      }
      if (decision.action === "keep" && onBulkSetExcluded) {
        onBulkSetExcluded(ids, false);
        return;
      }
      for (const id of ids) {
        onUpdateQuestion(id, (prev) => withUserDecision(prev, decision));
      }
    },
    [onBulkSetDecision, onBulkSetExcluded, onUpdateQuestion],
  );

  const handleIncludeSelected = React.useCallback(() => {
    const ids = Array.from(selectedTempIds);
    if (ids.length === 0) return;
    applyBulkDecision(ids, { action: "keep" });
    setSelectedIdsRaw(new Set());
  }, [applyBulkDecision, selectedTempIds]);

  const handleExcludeSelected = React.useCallback(() => {
    const ids = Array.from(selectedTempIds);
    if (ids.length === 0) return;
    applyBulkDecision(ids, { action: "exclude", reason: "manual" });
    setSelectedIdsRaw(new Set());
  }, [applyBulkDecision, selectedTempIds]);

  const handleDeleteSelected = React.useCallback(() => {
    const ids = Array.from(selectedTempIds);
    if (ids.length === 0) return;
    if (onDeleteQuestions) {
      onDeleteQuestions(ids);
    } else if (onDeleteQuestion) {
      for (const id of ids) {
        onDeleteQuestion(id);
      }
    }
    setSelectedIdsRaw(new Set());
    if (editingId && selectedTempIds.has(editingId)) {
      setEditingId(null);
    }
  }, [editingId, onDeleteQuestion, onDeleteQuestions, selectedTempIds]);

  const handleToggleRowSelect = React.useCallback((tempId: string, checked: boolean) => {
    setSelectedIdsRaw((prev) => {
      const next = new Set(prev);
      if (checked) next.add(tempId);
      else next.delete(tempId);
      return next;
    });
  }, []);

  const handleToggleRowEdit = React.useCallback((tempId: string) => {
    setEditingId((prev) => (prev === tempId ? null : tempId));
  }, []);

  const handleToggleRowExcluded = React.useCallback(
    (tempId: string, nextExcluded?: boolean) => {
      onUpdateQuestion(tempId, (prev) => {
        const shouldExclude =
          nextExcluded ?? getUserDecision(prev).action !== "exclude";
        return withUserDecision(
          prev,
          shouldExclude
            ? { action: "exclude", reason: "manual" }
            : { action: "keep" },
        );
      });
    },
    [onUpdateQuestion],
  );

  const handleDeleteRow = React.useCallback(
    (tempId: string) => {
      if (editingId === tempId) {
        setEditingId(null);
      }
      setSelectedIdsRaw((prev) => {
        if (!prev.has(tempId)) return prev;
        const next = new Set(prev);
        next.delete(tempId);
        return next;
      });
      if (onDeleteQuestion) {
        onDeleteQuestion(tempId);
      } else if (onDeleteQuestions) {
        onDeleteQuestions([tempId]);
      } else {
        onUpdateQuestion(tempId, (prev) => ({ ...prev, excluded: true }));
      }
    },
    [editingId, onDeleteQuestion, onDeleteQuestions, onUpdateQuestion],
  );

  const handleToggleOptionCorrect = React.useCallback(
    (tempId: string, optionId: string) => {
      onUpdateQuestion(tempId, (prev) => {
        const nextOptions = prev.options.map((opt) =>
          opt.id === optionId
            ? {
                ...opt,
                isCorrect: !opt.isCorrect,
                detectedBy: !opt.isCorrect ? ["manual" as const] : [],
              }
            : opt,
        );
        const correctCount = nextOptions.filter((o) => o.isCorrect).length;
        return {
          ...prev,
          questionType:
            prev.questionType === "true_false"
              ? "true_false"
              : correctCount > 1
                ? "multiple_choice"
                : "single_choice",
          options: nextOptions,
          detectedBy: correctCount > 0 ? ["manual"] : ["none"],
          issues: prev.issues.filter((i) => i.code !== "ANSWER_SIGNAL_CONFLICT"),
        };
      });
    },
    [onUpdateQuestion],
  );

  const handleDismissSuspectedMissingImage = React.useCallback(
    (tempId: string) => {
      onUpdateQuestion(tempId, (prev) => ({
        ...prev,
        mediaReviewDismissed: true,
        suspectedMissingImage: false,
        suspectedMissingImageReason: undefined,
        issues: prev.issues.filter((i) => i.code !== "SUSPECTED_MISSING_IMAGE"),
      }));
    },
    [onUpdateQuestion],
  );

  const handleKeepOnlyThis = React.useCallback(
    (group: DuplicateGroup, keepTempId: string) => {
      const otherBatchIds = group.items
        .filter((it) => it.kind === "batch" && it.tempId && it.tempId !== keepTempId)
        .map((it) => it.tempId!);

      if (otherBatchIds.length > 0) {
        applyBulkDecision(otherBatchIds, {
          action: "exclude",
          reason: "duplicate_skip",
        });
      }
      applyBulkDecision([keepTempId], { action: "keep" });
    },
    [applyBulkDecision],
  );

  const handleKeepAll = React.useCallback(
    (group: DuplicateGroup) => {
      const batchIds = group.items
        .filter((it) => it.kind === "batch" && it.tempId)
        .map((it) => it.tempId!);
      if (batchIds.length === 0) return;

      applyBulkDecision(batchIds, { action: "keep" });
    },
    [applyBulkDecision],
  );

  const handleMergeInto = React.useCallback(
    (
      sourceOccurrenceId: string,
      target: { targetOccurrenceId?: string; targetQuestionId?: string },
    ) => {
      applyBulkDecision([sourceOccurrenceId], {
        action: "merge_into",
        targetOccurrenceId: target.targetOccurrenceId,
        targetQuestionId: target.targetQuestionId,
      });
    },
    [applyBulkDecision],
  );

  const handleUndoDecision = React.useCallback(
    (occurrenceId: string) => {
      applyBulkDecision([occurrenceId], { action: "keep" });
    },
    [applyBulkDecision],
  );

  const handleOpenLightbox = React.useCallback(
    (images: LightboxImageItem[], index: number) => {
      if (images.length === 0) return;
      setLightboxState({ images, index });
    },
    [],
  );

  return (
    <div
      ref={containerRef}
      className="grid min-w-0 grid-cols-1 items-start gap-4 xl:grid-cols-[17rem_minmax(0,1fr)]"
    >
      <SmartReviewDashboard
        locale={locale}
        counts={counts}
        activeFilters={activeFilters}
        onToggleFilter={handleToggleFilter}
        onClearFilters={handleClearFilters}
        sourceFile={effectiveSourceFile}
        onSourceFileChange={setSourceFile}
        searchQuery={searchQuery}
        onSearchQueryChange={setSearchQuery}
        filteredCount={filteredQuestions.length}
        selectedTempIds={selectedTempIds}
        onSelectAllFiltered={handleSelectAllFiltered}
        onDeselectFiltered={handleDeselectFiltered}
        onSelectValidOnly={handleSelectValidOnly}
        onIncludeSelected={handleIncludeSelected}
        onExcludeSelected={handleExcludeSelected}
        onDeleteSelected={handleDeleteSelected}
        allowEdit={allowInlineEdit}
      />

      <div className="min-w-0 space-y-3">
      {/* Detected Chapters */}
      {detectedChapters.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/30 px-3.5 py-2.5 text-xs">
          <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
            <BookOpen className="size-3.5 text-primary" aria-hidden="true" />
            {vi
              ? `Các chương phát hiện (${detectedChapters.length}):`
              : `Detected Chapters (${detectedChapters.length}):`}
          </span>
          {detectedChapters.slice(0, 12).map((ch) => (
            <Badge key={ch} variant="secondary" className="font-normal">
              {ch}
            </Badge>
          ))}
          {detectedChapters.length > 12 && (
            <Badge variant="outline">+{detectedChapters.length - 12}</Badge>
          )}
        </div>
      )}

      {/* Virtualized Question List (handles 10,000+ rows smoothly) */}
      {filteredQuestions.length === 0 ? (
        <Card>
          <CardContent className="space-y-3 py-12 text-center text-sm text-muted-foreground">
            <p>
              {vi
                ? "Không có câu hỏi nào phù hợp với bộ lọc hiện tại."
                : "No questions match the selected filters."}
            </p>
            {(activeFilters.size > 0 || effectiveSourceFile !== "all" || searchQuery.trim()) && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleClearFilters}
                className="min-h-[44px] sm:min-h-9"
              >
                {vi ? "Xóa bộ lọc" : "Clear filters"}
              </Button>
            )}
          </CardContent>
        </Card>
      ) : (
        <div
          ref={scrollParentRef}
          className="h-[65dvh] min-w-0 overflow-y-auto rounded-xl bg-muted/30 px-1 sm:px-2 xl:h-[78dvh]"
          tabIndex={0}
          aria-label={vi ? "Danh sách câu hỏi xem trước" : "Parsed questions list"}
        >
          <div
            style={{
              height: `${rowVirtualizer.getTotalSize()}px`,
              width: "100%",
              position: "relative",
            }}
          >
            {rowVirtualizer.getVirtualItems().map((virtualRow) => {
              const q = filteredQuestions[virtualRow.index];
              if (!q) return null;
              const occurrenceId = getOccurrenceId(q);
              const duplicateGroup = q.duplicateMeta?.groupId
                ? groupById.get(q.duplicateMeta.groupId)
                : undefined;

              return (
                <div
                  key={occurrenceId}
                  data-index={virtualRow.index}
                  ref={rowVirtualizer.measureElement}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                  className="pb-3"
                >
                  <ReviewQuestionRow
                    locale={locale}
                    question={q}
                    totalQuestions={questions.length}
                    allowInlineEdit={allowInlineEdit}
                    isEditing={
                      allowInlineEdit &&
                      (editingId === occurrenceId || editingId === q.tempId)
                    }
                    isSelected={
                      selectedTempIds.has(occurrenceId) ||
                      selectedTempIds.has(q.tempId)
                    }
                    duplicateGroup={duplicateGroup}
                    autoExpandDuplicates={autoExpandDuplicates}
                    questionsByTempId={questionById}
                    onToggleSelect={handleToggleRowSelect}
                    onToggleEdit={handleToggleRowEdit}
                    onToggleExcluded={handleToggleRowExcluded}
                    onDeleteQuestion={handleDeleteRow}
                    onUpdateQuestion={onUpdateQuestion}
                    onToggleOptionCorrect={handleToggleOptionCorrect}
                    onDismissSuspectedMissingImage={handleDismissSuspectedMissingImage}
                    onMoveMediaToQuestion={onMoveMediaToQuestion}
                    onKeepOnlyThis={handleKeepOnlyThis}
                    onKeepAll={handleKeepAll}
                    onMergeInto={handleMergeInto}
                    onUndoDecision={handleUndoDecision}
                    onOpenLightbox={handleOpenLightbox}
                  />
                </div>
              );
            })}
          </div>
        </div>
      )}

      </div>

      {lightboxState && (
        <ImageLightbox
          open={true}
          onOpenChange={(open) => {
            if (!open) setLightboxState(null);
          }}
          images={lightboxState.images}
          initialIndex={lightboxState.index}
          locale={locale}
        />
      )}
    </div>
  );
}

interface ReviewQuestionRowProps {
  locale: Locale;
  question: ParsedQuestion;
  totalQuestions: number;
  allowInlineEdit: boolean;
  isEditing: boolean;
  isSelected: boolean;
  duplicateGroup?: DuplicateGroup;
  autoExpandDuplicates?: boolean;
  questionsByTempId: ReadonlyMap<string, ParsedQuestion>;
  onToggleSelect: (tempId: string, checked: boolean) => void;
  onToggleEdit: (tempId: string) => void;
  onToggleExcluded: (tempId: string, nextExcluded?: boolean) => void;
  onDeleteQuestion: (tempId: string) => void;
  onUpdateQuestion: (
    tempId: string,
    updater: (q: ParsedQuestion) => ParsedQuestion,
  ) => void;
  onToggleOptionCorrect: (tempId: string, optionId: string) => void;
  onDismissSuspectedMissingImage: (tempId: string) => void;
  onMoveMediaToQuestion?: (
    sourceTempId: string,
    mediaId: string,
    sourceSlot: "prompt" | string,
    targetQuestionIndex: number,
  ) => void;
  onKeepOnlyThis: (group: DuplicateGroup, keepTempId: string) => void;
  onKeepAll: (group: DuplicateGroup) => void;
  onMergeInto: (
    sourceOccurrenceId: string,
    target: { targetOccurrenceId?: string; targetQuestionId?: string },
  ) => void;
  onUndoDecision: (occurrenceId: string) => void;
  onOpenLightbox: (images: LightboxImageItem[], index: number) => void;
}

const ReviewQuestionRow = React.memo(function ReviewQuestionRow({
  locale,
  question: q,
  totalQuestions,
  allowInlineEdit,
  isEditing,
  isSelected,
  duplicateGroup,
  autoExpandDuplicates = false,
  questionsByTempId,
  onToggleSelect,
  onToggleEdit,
  onToggleExcluded,
  onDeleteQuestion,
  onUpdateQuestion,
  onToggleOptionCorrect,
  onDismissSuspectedMissingImage,
  onMoveMediaToQuestion,
  onKeepOnlyThis,
  onKeepAll,
  onMergeInto,
  onUndoDecision,
  onOpenLightbox,
}: ReviewQuestionRowProps) {
  const vi = locale !== "en";
  const occurrenceId = getOccurrenceId(q);
  const decision = getUserDecision(q);
  const isExcluded = decision.action === "exclude";
  const isMerged = decision.action === "merge_into";
  const hasError = q.issues.some((i) => i.severity === "error");
  const hasWarning = q.issues.some((i) => i.severity === "warning");
  const sourceLabel = formatSourceLocation(q.source, locale);
  const imgCounts = countQuestionValidImages(q);
  const showSuspectedMissing =
    Boolean(q.suspectedMissingImage) && !q.mediaReviewDismissed;

  const duplicateKind = q.duplicateMeta?.kind;
  const duplicateLabel =
    duplicateKind && duplicateKind !== "none"
      ? getDuplicateMatchLabel(
          duplicateKind,
          q.duplicateMeta?.scope,
          q.duplicateMeta?.similarity,
          locale,
          q.duplicateMeta?.subReason,
        )
      : q.isDuplicate
        ? vi
          ? "Trùng lặp"
          : "Duplicate"
        : null;

  const promptLightboxGallery = React.useMemo<LightboxImageItem[]>(() => {
    const list: LightboxImageItem[] = [];
    for (const m of q.promptMedia ?? []) {
      const src = getPreviewThumbSrc(m);
      if (!src) continue;
      list.push({
        id: m.id,
        src,
        alt: m.alt || m.fileName,
        caption: m.fileName,
        width: m.width,
        height: m.height,
      });
    }
    return list;
  }, [q.promptMedia]);

  return (
    <div
      className={cn(
        "min-w-0 overflow-hidden rounded-xl border bg-card p-3 transition-colors sm:p-4",
        (isExcluded || isMerged) && "opacity-65",
        hasError
          ? "border-destructive/50"
          : hasWarning
            ? "border-warning/50"
            : "border-border",
      )}
    >
      {/* Header Row */}
      <div className="mb-2.5 flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          {allowInlineEdit && (
            <div className="flex min-h-11 min-w-11 shrink-0 items-center justify-center sm:min-h-8 sm:min-w-8">
              <Checkbox
                checked={isSelected}
                aria-label={
                  vi ? `Chọn câu #${q.index + 1}` : `Select question #${q.index + 1}`
                }
                onCheckedChange={(checked) =>
                  onToggleSelect(occurrenceId, Boolean(checked))
                }
              />
            </div>
          )}

          <span className="inline-flex items-center rounded-md bg-muted px-2 py-0.5 text-xs font-semibold text-foreground tabular-nums">
            #{q.index + 1}
          </span>

          {sourceLabel && (
            <Badge
              variant="outline"
              title={sourceLabel}
              className="max-w-[260px] gap-1 text-[11px] font-normal text-muted-foreground"
            >
              <FileText className="size-3 shrink-0" aria-hidden="true" />
              <span className="truncate">{sourceLabel}</span>
            </Badge>
          )}

          {q.chapter && (
            <Badge variant="outline" className="max-w-[200px] truncate text-xs">
              {q.chapter}
            </Badge>
          )}

          <Badge variant="secondary" className="text-xs">
            {getQuestionTypeLabel(q.questionType, locale)}
          </Badge>

          {q.detectedBy.map((src, srcIdx) => (
            <Badge
              key={`${src}-${srcIdx}`}
              variant={src === "none" ? "destructive" : "outline"}
              className="text-xs"
            >
              {getDetectionSourceBadge(src, locale)}
            </Badge>
          ))}

          {imgCounts.broken > 0 && (
            <Badge variant="destructive" className="gap-1 text-xs">
              <AlertCircle className="size-3" aria-hidden="true" />
              <span>
                {vi
                  ? `Ảnh lỗi (${imgCounts.broken})`
                  : `Broken image (${imgCounts.broken})`}
              </span>
            </Badge>
          )}

          {showSuspectedMissing && (
            <Badge variant="warning" className="gap-1 text-xs">
              <ImageOff className="size-3" aria-hidden="true" />
              <span>
                {vi ? "Nghi ngờ thiếu ảnh" : "Possible missing image"}
              </span>
            </Badge>
          )}

          {q.ambiguousMedia && (
            <Badge variant="warning" className="gap-1 text-xs">
              <ImageIcon className="size-3" aria-hidden="true" />
              <span>{vi ? "Kiểm tra ảnh nổi" : "Review Image"}</span>
            </Badge>
          )}

          {duplicateLabel && (
            <Badge
              variant={
                duplicateKind === "same_text_different_image" ? "accent" : "warning"
              }
              className="gap-1 text-xs"
            >
              <Copy className="size-3" aria-hidden="true" />
              <span>{duplicateLabel}</span>
            </Badge>
          )}

          {isExcluded && (
            <Badge variant="secondary" className="gap-1 text-xs">
              <EyeOff className="size-3" aria-hidden="true" />
              <span>{vi ? "Đã loại trừ" : "Excluded"}</span>
            </Badge>
          )}

          {isMerged && (
            <Badge variant="secondary" className="gap-1 text-xs">
              <GitMerge className="size-3 text-primary" aria-hidden="true" />
              <span>{vi ? "Đã gộp câu" : "Merged"}</span>
            </Badge>
          )}

          {q.persistenceResult && (
            <Badge
              variant={
                q.persistenceResult === "persisted"
                  ? "success"
                  : q.persistenceResult === "failed"
                    ? "destructive"
                    : q.persistenceResult === "pending_correction"
                      ? "warning"
                      : "secondary"
              }
              className="text-xs"
            >
              {q.persistenceResult === "failed" && q.commitErrorCode
                ? getImportErrorCodeLabel(q.commitErrorCode, locale)
                : getPersistenceResultLabel(q.persistenceResult, locale)}
            </Badge>
          )}
        </div>

        {allowInlineEdit && (
          <div className="flex shrink-0 flex-wrap items-center gap-1">
            <Button
              type="button"
              variant={isEditing ? "default" : "outline"}
              size="sm"
              onClick={() => onToggleEdit(q.tempId)}
              className="min-h-[44px] px-3 text-xs sm:min-h-8"
            >
              <Edit3 className="mr-1.5 size-3.5" aria-hidden="true" />
              {isEditing ? (vi ? "Xong" : "Done") : vi ? "Sửa" : "Edit"}
            </Button>
            {isMerged ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => onUndoDecision(occurrenceId)}
                className="min-h-[44px] px-2.5 text-xs sm:min-h-8"
              >
                <RotateCcw className="mr-1 size-3.5" aria-hidden="true" />
                {vi ? "Hoàn tác gộp" : "Undo merge"}
              </Button>
            ) : (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => onToggleExcluded(q.tempId)}
                className="min-h-[44px] px-2.5 text-xs sm:min-h-8"
              >
                {isExcluded ? (
                  <>
                    <RotateCcw className="mr-1 size-3.5" aria-hidden="true" />
                    {vi ? "Khôi phục" : "Restore"}
                  </>
                ) : (
                  <>
                    <EyeOff className="mr-1 size-3.5" aria-hidden="true" />
                    {vi ? "Bỏ qua" : "Skip"}
                  </>
                )}
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={() => onDeleteQuestion(q.tempId)}
              aria-label={
                vi ? `Xóa câu #${q.index + 1}` : `Delete question #${q.index + 1}`
              }
              title={vi ? "Xóa câu hỏi" : "Delete question"}
              className="min-h-[44px] min-w-[44px] text-destructive hover:bg-destructive-subtle hover:text-destructive sm:min-h-8 sm:min-w-8"
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
            </Button>
          </div>
        )}
      </div>

      {/* Issues Banner */}
      {(q.issues.length > 0 || showSuspectedMissing) && (
        <div className="mb-3 space-y-1.5">
          {q.issues.map((issue) => (
            <div
              key={issue.id}
              className={cn(
                "flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs",
                issue.severity === "error"
                  ? "bg-destructive-subtle text-destructive-subtle-foreground"
                  : "bg-warning-subtle text-warning-subtle-foreground",
              )}
            >
              <div className="flex min-w-0 flex-1 items-start gap-2">
                {issue.severity === "error" ? (
                  <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                )}
                <span className="min-w-0 break-words">{issue.message}</span>
              </div>
              {allowInlineEdit &&
                issue.code === "SUSPECTED_MISSING_IMAGE" &&
                !q.mediaReviewDismissed && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => onDismissSuspectedMissingImage(q.tempId)}
                    className="min-h-[44px] shrink-0 bg-background/80 px-2.5 text-xs sm:min-h-8"
                  >
                    <Check className="mr-1 size-3.5" aria-hidden="true" />
                    <span>
                      {vi
                        ? "Đã kiểm tra — Không cần ảnh"
                        : "Checked — No image needed"}
                    </span>
                  </Button>
                )}
            </div>
          ))}
          {showSuspectedMissing &&
            !q.issues.some((i) => i.code === "SUSPECTED_MISSING_IMAGE") &&
            allowInlineEdit && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-warning-subtle px-3 py-2 text-xs text-warning-subtle-foreground">
                <span className="min-w-0 flex-1 break-words">
                  {q.suspectedMissingImageReason ??
                    (vi
                      ? "Câu hỏi có nhắc tới hình ảnh nhưng chưa có ảnh đính kèm."
                      : "Question references visual content without an attached image.")}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => onDismissSuspectedMissingImage(q.tempId)}
                  className="min-h-[44px] shrink-0 bg-background/80 px-2.5 text-xs sm:min-h-8"
                >
                  <Check className="mr-1 size-3.5" aria-hidden="true" />
                  <span>
                    {vi
                      ? "Đã kiểm tra — Không cần ảnh"
                      : "Checked — No image needed"}
                  </span>
                </Button>
              </div>
            )}
        </div>
      )}

      {/* Inline Edit Mode vs Read Preview Mode */}
      {isEditing ? (
        <InlineQuestionEditor
          key={q.tempId}
          locale={locale}
          question={q}
          totalQuestions={totalQuestions}
          onUpdateQuestion={onUpdateQuestion}
          onToggleOptionCorrect={(optionId) =>
            onToggleOptionCorrect(q.tempId, optionId)
          }
          onMoveMediaToQuestion={onMoveMediaToQuestion}
        />
      ) : (
        <div className="min-w-0 space-y-2.5">
          <p className="break-words whitespace-pre-wrap text-sm font-medium leading-relaxed text-foreground">
            {q.prompt ||
              (imgCounts.prompt > 0 ? (
                <span className="italic text-muted-foreground">
                  {vi ? "(Câu hỏi hình ảnh)" : "(Image question)"}
                </span>
              ) : (
                <span className="italic text-destructive">
                  {vi ? "(Trống nội dung câu hỏi)" : "(Empty prompt)"}
                </span>
              ))}
          </p>

          {/* Broken Media List */}
          {q.brokenMedia && q.brokenMedia.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {q.brokenMedia.map((bm) => (
                <div
                  key={bm.id}
                  className="flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive-subtle/40 px-2.5 py-1.5 text-xs text-destructive"
                >
                  <ImageOff className="size-4 shrink-0" aria-hidden="true" />
                  <span className="max-w-[180px] truncate font-medium">
                    {bm.fileName}
                  </span>
                  {bm.errorReason && (
                    <span className="text-[11px] opacity-90">· {bm.errorReason}</span>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Prompt extracted media thumbnails */}
          {q.promptMedia && q.promptMedia.length > 0 && (
            <div className="flex flex-wrap items-start gap-2">
              {q.promptMedia.map((media, mediaIdx) => {
                const lightboxIdx = promptLightboxGallery.findIndex(
                  (item) => item.id === media.id,
                );
                return (
                  <MediaPreviewChip
                    key={media.id}
                    locale={locale}
                    media={media}
                    canEdit={allowInlineEdit}
                    canMoveLeft={mediaIdx > 0}
                    canMoveRight={mediaIdx < (q.promptMedia?.length ?? 0) - 1}
                    onZoom={
                      lightboxIdx >= 0
                        ? () => onOpenLightbox(promptLightboxGallery, lightboxIdx)
                        : undefined
                    }
                    onReorder={(dir) =>
                      onUpdateQuestion(q.tempId, (prev) => {
                        const list = [...(prev.promptMedia ?? [])];
                        const swapIdx = mediaIdx + dir;
                        if (swapIdx < 0 || swapIdx >= list.length) return prev;
                        [list[mediaIdx], list[swapIdx]] = [
                          list[swapIdx],
                          list[mediaIdx],
                        ];
                        return { ...prev, promptMedia: list };
                      })
                    }
                    onRemove={() =>
                      onUpdateQuestion(q.tempId, (prev) => {
                        const remaining = (prev.promptMedia ?? []).filter(
                          (m) => m.id !== media.id,
                        );
                        return recomputeMediaFlags({
                          ...prev,
                          promptMedia:
                            remaining.length > 0 ? remaining : undefined,
                        });
                      })
                    }
                    onConfirmPlacement={
                      media.ambiguous
                        ? () =>
                            onUpdateQuestion(q.tempId, (prev) =>
                              recomputeMediaFlags({
                                ...prev,
                                promptMedia: (prev.promptMedia ?? []).map((m) =>
                                  m.id === media.id
                                    ? { ...m, ambiguous: false }
                                    : m,
                                ),
                              }),
                            )
                        : undefined
                    }
                  />
                );
              })}
            </div>
          )}

          {q.questionType === "flashcard" ? (
            <div className="rounded-lg border border-success/30 bg-success-subtle px-3 py-2 text-sm text-foreground">
              <span className="mr-2 text-xs font-semibold text-success-subtle-foreground">
                {vi ? "Mặt sau:" : "Back:"}
              </span>
              <span className="whitespace-pre-wrap">{q.backText || "—"}</span>
            </div>
          ) : (
            q.options.length > 0 && (
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {q.options.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={!allowInlineEdit}
                    onClick={() =>
                      allowInlineEdit && onToggleOptionCorrect(q.tempId, opt.id)
                    }
                    className={cn(
                      "flex min-h-[44px] flex-col gap-1.5 rounded-lg border px-3 py-2 text-left text-xs transition-colors",
                      opt.isCorrect
                        ? "border-success/50 bg-success-subtle font-medium text-success-subtle-foreground"
                        : "border-border bg-background text-foreground",
                      allowInlineEdit && "cursor-pointer hover:border-primary/50",
                    )}
                  >
                    <div className="flex items-start gap-2">
                      <span
                        className={cn(
                          "mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold",
                          opt.isCorrect
                            ? "bg-success text-success-foreground"
                            : "bg-muted text-muted-foreground",
                        )}
                      >
                        {opt.label}
                      </span>
                      <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                        {stripLeadingOptionPrefix(opt.content) ||
                          ((opt.media?.length ?? 0) > 0
                            ? vi
                              ? "(Đáp án hình ảnh)"
                              : "(Image option)"
                            : "")}
                      </span>
                      {opt.isCorrect && (
                        <Check
                          className="mt-0.5 size-3.5 shrink-0 text-success"
                          aria-hidden="true"
                        />
                      )}
                    </div>
                    {opt.media && opt.media.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pl-7">
                        {opt.media.map((m) => (
                          <PreviewOptionThumbnail
                            key={m.id}
                            media={m}
                            onZoom={(src) =>
                              onOpenLightbox(
                                [
                                  {
                                    id: m.id,
                                    src,
                                    alt: m.alt || m.fileName,
                                    caption: m.fileName,
                                    width: m.width,
                                    height: m.height,
                                  },
                                ],
                                0,
                              )
                            }
                          />
                        ))}
                      </div>
                    )}
                  </button>
                ))}
              </div>
            )
          )}

          {(q.explanation ||
            (q.explanationMedia && q.explanationMedia.length > 0)) && (
            <div className="space-y-1.5 rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
              {q.explanation && (
                <p>
                  <span className="font-medium text-foreground">
                    {vi ? "Giải thích: " : "Explanation: "}
                  </span>
                  {q.explanation}
                </p>
              )}
              {q.explanationMedia && q.explanationMedia.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {q.explanationMedia.map((m) => (
                    <PreviewOptionThumbnail
                      key={m.id}
                      media={m}
                      onZoom={(src) =>
                        onOpenLightbox(
                          [
                            {
                              id: m.id,
                              src,
                              alt: m.alt || m.fileName,
                              caption: m.fileName,
                              width: m.width,
                              height: m.height,
                            },
                          ],
                          0,
                        )
                      }
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Expandable Duplicate Group Conflict Resolution Panel */}
      {q.duplicateMeta?.groupId && (
        <DuplicateGroupDrawer
          locale={locale}
          currentTempId={q.tempId}
          duplicateMeta={q.duplicateMeta}
          group={duplicateGroup}
          questionsByTempId={questionsByTempId}
          allowEdit={allowInlineEdit}
          defaultExpanded={autoExpandDuplicates}
          onKeepOnlyThis={onKeepOnlyThis}
          onKeepAll={onKeepAll}
          onToggleExcluded={onToggleExcluded}
          onMergeInto={onMergeInto}
          onUndoDecision={onUndoDecision}
        />
      )}
    </div>
  );
});

function PreviewOptionThumbnail({
  media,
  onZoom,
}: {
  media: ParsedMediaAttachment;
  onZoom?: (src: string) => void;
}) {
  const src = getPreviewThumbSrc(media);
  const [failedSrc, setFailedSrc] = React.useState<string | null>(null);
  const canShowImg = Boolean(src && failedSrc !== src);

  if (canShowImg && src) {
    return (
      <span
        role={onZoom ? "button" : undefined}
        tabIndex={onZoom ? 0 : undefined}
        onClick={(e) => {
          if (!onZoom) return;
          e.stopPropagation();
          onZoom(src);
        }}
        onKeyDown={(e) => {
          if (!onZoom) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            e.stopPropagation();
            onZoom(src);
          }
        }}
        className="group relative inline-flex rounded border border-border bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={src}
          alt={media.alt ?? media.fileName}
          loading="lazy"
          decoding="async"
          onError={() => setFailedSrc(src)}
          className="h-14 max-w-[120px] rounded object-contain bg-background"
        />
        {onZoom && (
          <span
            aria-hidden="true"
            className="absolute right-0.5 bottom-0.5 rounded bg-background/85 p-0.5 text-foreground opacity-0 transition-opacity group-hover:opacity-100"
          >
            <ZoomIn className="size-3" />
          </span>
        )}
      </span>
    );
  }
  return (
    <Badge variant="outline" className="text-[10px]">
      <ImageIcon className="mr-1 size-3" aria-hidden="true" />
      {media.fileName}
    </Badge>
  );
}

function MediaPreviewChip({
  locale,
  media,
  canEdit,
  canMoveLeft,
  canMoveRight,
  onZoom,
  onReorder,
  onRemove,
  onConfirmPlacement,
}: {
  locale: Locale;
  media: ParsedMediaAttachment;
  canEdit: boolean;
  canMoveLeft: boolean;
  canMoveRight: boolean;
  onZoom?: () => void;
  onReorder: (delta: -1 | 1) => void;
  onRemove: () => void;
  onConfirmPlacement?: () => void;
}) {
  const vi = locale !== "en";
  const thumbSrc = getPreviewThumbSrc(media);
  const [failedSrc, setFailedSrc] = React.useState<string | null>(null);
  const canRenderImg = Boolean(thumbSrc && failedSrc !== thumbSrc);

  return (
    <div
      className={cn(
        "group relative flex flex-col gap-1 rounded-lg border p-1.5 text-xs",
        media.status === "broken"
          ? "border-destructive/50 bg-destructive-subtle/40"
          : media.ambiguous
            ? "border-warning/60 bg-warning-subtle/40"
            : "border-border bg-muted/30",
      )}
    >
      {canRenderImg && thumbSrc ? (
        onZoom ? (
          <button
            type="button"
            onClick={onZoom}
            aria-label={
              vi ? `Phóng to ảnh ${media.fileName}` : `Zoom image ${media.fileName}`
            }
            className="relative overflow-hidden rounded bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={thumbSrc}
              alt={media.alt ?? media.fileName}
              loading="lazy"
              decoding="async"
              onError={() => setFailedSrc(thumbSrc)}
              className="h-20 max-w-[160px] rounded object-contain bg-background"
            />
            <span
              aria-hidden="true"
              className="absolute right-1 bottom-1 rounded bg-background/90 p-0.5 text-foreground shadow-xs"
            >
              <ZoomIn className="size-3" />
            </span>
          </button>
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={thumbSrc}
            alt={media.alt ?? media.fileName}
            loading="lazy"
            decoding="async"
            onError={() => setFailedSrc(thumbSrc)}
            className="h-20 max-w-[160px] rounded object-contain bg-background"
          />
        )
      ) : (
        <div className="flex h-16 w-28 items-center justify-center rounded bg-muted text-muted-foreground">
          {media.status === "broken" ? (
            <ImageOff className="size-5 text-destructive" aria-hidden="true" />
          ) : (
            <ImageIcon className="size-5" aria-hidden="true" />
          )}
        </div>
      )}
      <div className="flex items-center justify-between gap-1">
        <span
          className="max-w-[110px] truncate text-[11px] text-muted-foreground"
          title={media.fileName}
        >
          {media.fileName}
        </span>
        {canEdit && (
          <div className="flex items-center gap-0.5">
            {canMoveLeft && (
              <button
                type="button"
                title={vi ? "Sang trái" : "Move left"}
                aria-label={vi ? "Sang trái" : "Move left"}
                onClick={() => onReorder(-1)}
                className="flex min-h-8 min-w-8 items-center justify-center rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <ChevronLeft className="size-3.5" />
              </button>
            )}
            {canMoveRight && (
              <button
                type="button"
                title={vi ? "Sang phải" : "Move right"}
                aria-label={vi ? "Sang phải" : "Move right"}
                onClick={() => onReorder(1)}
                className="flex min-h-8 min-w-8 items-center justify-center rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <ChevronRight className="size-3.5" />
              </button>
            )}
            <button
              type="button"
              title={vi ? "Gỡ ảnh" : "Remove image"}
              aria-label={vi ? "Gỡ ảnh" : "Remove image"}
              onClick={onRemove}
              className="flex min-h-8 min-w-8 items-center justify-center rounded p-1 text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
            >
              <X className="size-3.5" />
            </button>
          </div>
        )}
      </div>
      {canEdit && onConfirmPlacement && (
        <button
          type="button"
          onClick={onConfirmPlacement}
          className="min-h-8 rounded bg-warning/20 px-1.5 py-0.5 text-[10px] font-medium text-warning-subtle-foreground hover:bg-warning/30"
        >
          {vi ? "Xác nhận vị trí" : "Confirm placement"}
        </button>
      )}
    </div>
  );
}

interface InlineDraft {
  prompt: string;
  chapter: string;
  explanation: string;
  backText: string;
  optionContents: Record<string, string>;
}

const INLINE_EDIT_DEBOUNCE_MS = 220;

function InlineQuestionEditor({
  locale,
  question,
  totalQuestions,
  onUpdateQuestion,
  onToggleOptionCorrect,
  onMoveMediaToQuestion,
}: {
  locale: Locale;
  question: ParsedQuestion;
  totalQuestions: number;
  onUpdateQuestion: (
    tempId: string,
    updater: (q: ParsedQuestion) => ParsedQuestion,
  ) => void;
  onToggleOptionCorrect: (optionId: string) => void;
  onMoveMediaToQuestion?: (
    sourceTempId: string,
    mediaId: string,
    sourceSlot: "prompt" | string,
    targetQuestionIndex: number,
  ) => void;
}) {
  const vi = locale !== "en";
  const [draft, setDraft] = React.useState<InlineDraft>(() => ({
    prompt: question.prompt,
    chapter: question.chapter ?? "",
    explanation: question.explanation ?? "",
    backText: question.backText ?? "",
    optionContents: Object.fromEntries(
      question.options.map((o) => [o.id, o.content]),
    ),
  }));

  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDraftRef = React.useRef<InlineDraft | null>(null);
  const onUpdateRef = React.useRef(onUpdateQuestion);
  const tempIdRef = React.useRef(question.tempId);

  React.useEffect(() => {
    onUpdateRef.current = onUpdateQuestion;
    tempIdRef.current = question.tempId;
  }, [onUpdateQuestion, question.tempId]);

  React.useEffect(() => {
    if (pendingDraftRef.current) return;
    setDraft({
      prompt: question.prompt,
      chapter: question.chapter ?? "",
      explanation: question.explanation ?? "",
      backText: question.backText ?? "",
      optionContents: Object.fromEntries(
        question.options.map((o) => [o.id, o.content]),
      ),
    });
  }, [
    question.tempId,
    question.prompt,
    question.chapter,
    question.explanation,
    question.backText,
    question.options,
  ]);

  const commitDraft = React.useCallback((next: InlineDraft) => {
    pendingDraftRef.current = null;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    onUpdateRef.current(tempIdRef.current, (prev) => ({
      ...prev,
      prompt: next.prompt,
      chapter: next.chapter || null,
      explanation: next.explanation || null,
      backText: prev.questionType === "flashcard" ? next.backText : prev.backText,
      acceptedAnswers:
        prev.questionType === "flashcard"
          ? next.backText.trim()
            ? [{ answerText: next.backText.trim(), matchMode: "case_insensitive" }]
            : []
          : prev.acceptedAnswers,
      options: prev.options.map((o) =>
        Object.prototype.hasOwnProperty.call(next.optionContents, o.id)
          ? { ...o, content: next.optionContents[o.id] }
          : o,
      ),
    }));
  }, []);

  const scheduleCommit = React.useCallback(
    (next: InlineDraft) => {
      pendingDraftRef.current = next;
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
      timerRef.current = setTimeout(() => {
        if (pendingDraftRef.current) {
          commitDraft(pendingDraftRef.current);
        }
      }, INLINE_EDIT_DEBOUNCE_MS);
    },
    [commitDraft],
  );

  const flushPending = React.useCallback(() => {
    if (pendingDraftRef.current) {
      commitDraft(pendingDraftRef.current);
    }
  }, [commitDraft]);

  React.useEffect(() => {
    return () => {
      if (pendingDraftRef.current) {
        commitDraft(pendingDraftRef.current);
      } else if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
    };
  }, [commitDraft]);

  const updateDraft = (updater: (prev: InlineDraft) => InlineDraft) => {
    setDraft((prev) => {
      const next = updater(prev);
      scheduleCommit(next);
      return next;
    });
  };

  const addOption = () => {
    flushPending();
    const newId = crypto.randomUUID();
    setDraft((prev) => ({
      ...prev,
      optionContents: { ...prev.optionContents, [newId]: "" },
    }));
    onUpdateQuestion(question.tempId, (prev) => {
      const nextLabel = String.fromCharCode(65 + prev.options.length);
      const newOpt: ParsedOption = {
        id: newId,
        label: nextLabel,
        content: "",
        isCorrect: false,
        detectedBy: [],
      };
      return { ...prev, options: [...prev.options, newOpt] };
    });
  };

  const removeOption = (optId: string) => {
    flushPending();
    setDraft((prev) => {
      const nextMap = { ...prev.optionContents };
      delete nextMap[optId];
      return { ...prev, optionContents: nextMap };
    });
    onUpdateQuestion(question.tempId, (prev) =>
      recomputeMediaFlags({
        ...prev,
        options: prev.options
          .filter((o) => o.id !== optId)
          .map((o, idx) => ({ ...o, label: String.fromCharCode(65 + idx) })),
      }),
    );
  };

  const attachedSlots = [
    ...(question.promptMedia ?? []).map((m) => ({
      media: m,
      slot: "prompt" as const,
      slotLabel: vi ? "Câu hỏi" : "Prompt",
    })),
    ...question.options.flatMap((opt) =>
      (opt.media ?? []).map((m) => ({
        media: m,
        slot: opt.id,
        slotLabel: `${vi ? "Đáp án" : "Option"} ${opt.label}`,
      })),
    ),
    ...(question.explanationMedia ?? []).map((m) => ({
      media: m,
      slot: "explanation" as const,
      slotLabel: vi ? "Giải thích" : "Explanation",
    })),
  ];

  return (
    <div className="space-y-3 rounded-lg border border-border bg-muted/20 p-3">
      {/* Broken media notice inside editor */}
      {question.brokenMedia && question.brokenMedia.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive-subtle/40 p-2.5 text-xs text-destructive">
          <div className="min-w-0 flex-1 space-y-1">
            <p className="font-medium">
              {vi
                ? `Phát hiện ${question.brokenMedia.length} ảnh lỗi khi đọc tệp — hãy tải lại ảnh thay thế bên dưới.`
                : `${question.brokenMedia.length} broken image(s) detected in source file — upload replacements below.`}
            </p>
            <ul className="space-y-0.5 text-[11px]">
              {question.brokenMedia.map((bm) => (
                <li key={bm.id} className="truncate">
                  · {bm.fileName}
                  {bm.errorReason ? ` (${bm.errorReason})` : ""}
                </li>
              ))}
            </ul>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              onUpdateQuestion(question.tempId, (prev) =>
                recomputeMediaFlags({ ...prev, brokenMedia: undefined }),
              )
            }
            className="min-h-[44px] bg-background/80 px-2.5 text-xs sm:min-h-8"
          >
            {vi ? "Bỏ thông báo ảnh lỗi" : "Clear broken notice"}
          </Button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1.5 sm:col-span-2">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor={`edit-prompt-${question.tempId}`} className="text-xs">
              {vi ? "Nội dung câu hỏi / Mặt trước" : "Question Prompt / Front"}
            </Label>
            {draft.prompt.length > 9000 && (
              <span
                className={cn(
                  "text-[11px] tabular-nums",
                  draft.prompt.length > 10_000
                    ? "font-semibold text-destructive"
                    : "text-warning-subtle-foreground",
                )}
              >
                {draft.prompt.length.toLocaleString()} / 10,000
              </span>
            )}
          </div>
          <Textarea
            id={`edit-prompt-${question.tempId}`}
            rows={2}
            value={draft.prompt}
            onBlur={flushPending}
            onChange={(e) => {
              const value = e.target.value;
              updateDraft((prev) => ({ ...prev, prompt: value }));
            }}
          />
          <ImportImageEditor
            locale={locale}
            items={question.promptMedia ?? []}
            maxItems={10}
            slotLabel={vi ? "câu hỏi" : "question"}
            addLabel={vi ? "Thêm ảnh câu hỏi" : "Add question image"}
            onChange={(nextMedia) =>
              onUpdateQuestion(question.tempId, (prev) =>
                recomputeMediaFlags({
                  ...prev,
                  promptMedia: nextMedia.length > 0 ? nextMedia : undefined,
                }),
              )
            }
          />
        </div>

        <div className="space-y-1">
          <Label htmlFor={`edit-chapter-${question.tempId}`} className="text-xs">
            {vi ? "Chương / Chủ đề" : "Chapter"}
          </Label>
          <Input
            id={`edit-chapter-${question.tempId}`}
            value={draft.chapter}
            onBlur={flushPending}
            onChange={(e) => {
              const value = e.target.value;
              updateDraft((prev) => ({ ...prev, chapter: value }));
            }}
          />
        </div>

        <div className="space-y-1.5">
          <Label
            htmlFor={`edit-explanation-${question.tempId}`}
            className="text-xs"
          >
            {vi ? "Giải thích" : "Explanation"}
          </Label>
          <Input
            id={`edit-explanation-${question.tempId}`}
            value={draft.explanation}
            onBlur={flushPending}
            onChange={(e) => {
              const value = e.target.value;
              updateDraft((prev) => ({ ...prev, explanation: value }));
            }}
          />
          <ImportImageEditor
            locale={locale}
            compact
            items={question.explanationMedia ?? []}
            maxItems={6}
            slotLabel={vi ? "giải thích" : "explanation"}
            addLabel={vi ? "Thêm ảnh giải thích" : "Add explanation image"}
            onChange={(nextMedia) =>
              onUpdateQuestion(question.tempId, (prev) =>
                recomputeMediaFlags({
                  ...prev,
                  explanationMedia: nextMedia.length > 0 ? nextMedia : undefined,
                }),
              )
            }
          />
        </div>
      </div>

      {/* Embedded Media Slot Reassignment & Cross-Question Move */}
      {attachedSlots.length > 0 && (
        <div className="space-y-2 rounded-lg border border-border bg-background p-2.5">
          <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
            <ArrowLeftRight className="size-3.5 text-primary" aria-hidden="true" />
            {vi
              ? "Hình ảnh đính kèm (Gán lại vị trí hoặc Chuyển câu)"
              : "Attached Images (Reassign Slot or Move Question)"}
          </div>
          <div className="space-y-1.5">
            {attachedSlots.map(({ media, slot, slotLabel }) => {
              const inlineThumbSrc = getPreviewThumbSrc(media);
              return (
                <div
                  key={media.id}
                  className="flex flex-wrap items-center gap-2 rounded-md border border-border/70 bg-muted/20 p-1.5 text-xs"
                >
                  {inlineThumbSrc ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={inlineThumbSrc}
                      alt={media.alt ?? media.fileName}
                      loading="lazy"
                      decoding="async"
                      className="h-10 w-14 rounded border border-border object-contain bg-background"
                    />
                  ) : (
                    <ImageIcon className="size-4 text-muted-foreground" />
                  )}
                  <span className="max-w-[130px] truncate font-medium">
                    {media.fileName}
                  </span>
                  <Badge variant="outline" className="text-[10px]">
                    {slotLabel}
                  </Badge>
                  <select
                    aria-label={vi ? "Gán vị trí ảnh" : "Assign image slot"}
                    value={slot}
                    onChange={(e) => {
                      const targetSlot = e.target.value;
                      if (targetSlot === slot) return;
                      onUpdateQuestion(question.tempId, (prev) => {
                        const cleanMedia: ParsedMediaAttachment = {
                          ...media,
                          ambiguous: false,
                        };
                        const nextPromptMedia = (prev.promptMedia ?? []).filter(
                          (m) => m.id !== media.id,
                        );
                        const nextExplanationMedia = (
                          prev.explanationMedia ?? []
                        ).filter((m) => m.id !== media.id);
                        const nextOptions = prev.options.map((o) => ({
                          ...o,
                          media: (o.media ?? []).filter((m) => m.id !== media.id),
                        }));
                        if (targetSlot === "prompt") {
                          nextPromptMedia.push(cleanMedia);
                        } else if (targetSlot === "explanation") {
                          nextExplanationMedia.push(cleanMedia);
                        } else {
                          const targetOpt = nextOptions.find(
                            (o) => o.id === targetSlot,
                          );
                          if (targetOpt) {
                            targetOpt.media = [
                              ...(targetOpt.media ?? []),
                              cleanMedia,
                            ];
                          }
                        }
                        return recomputeMediaFlags({
                          ...prev,
                          promptMedia:
                            nextPromptMedia.length > 0
                              ? nextPromptMedia
                              : undefined,
                          explanationMedia:
                            nextExplanationMedia.length > 0
                              ? nextExplanationMedia
                              : undefined,
                          options: nextOptions.map((o) => ({
                            ...o,
                            media:
                              o.media && o.media.length > 0 ? o.media : undefined,
                          })),
                        });
                      });
                    }}
                    className="h-8 rounded border border-input bg-background px-1.5 text-xs"
                  >
                    <option value="prompt">{vi ? "Câu hỏi" : "Prompt"}</option>
                    {question.options.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {vi ? `Đáp án ${opt.label}` : `Option ${opt.label}`}
                      </option>
                    ))}
                    <option value="explanation">
                      {vi ? "Giải thích" : "Explanation"}
                    </option>
                  </select>
                  {onMoveMediaToQuestion && totalQuestions > 1 && (
                    <MoveMediaToQuestionControl
                      locale={locale}
                      currentQuestionIndex={question.index}
                      totalQuestions={totalQuestions}
                      onMove={(targetIdx) =>
                        onMoveMediaToQuestion(
                          question.tempId,
                          media.id,
                          slot,
                          targetIdx,
                        )
                      }
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {question.questionType === "flashcard" ? (
        <div className="space-y-1">
          <Label htmlFor={`edit-back-${question.tempId}`} className="text-xs">
            {vi ? "Mặt sau / Định nghĩa" : "Back / Definition"}
          </Label>
          <Textarea
            id={`edit-back-${question.tempId}`}
            rows={2}
            value={draft.backText}
            onBlur={flushPending}
            onChange={(e) => {
              const value = e.target.value;
              updateDraft((prev) => ({ ...prev, backText: value }));
            }}
          />
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground">
              {vi
                ? "Các phương án (tích đáp án đúng, có thể thêm/dán ảnh cho từng phương án)"
                : "Options (check correct answer(s), drop or paste images)"}
            </span>
            {question.options.length < 6 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={addOption}
                className="min-h-[44px] sm:min-h-8"
              >
                <Plus className="mr-1 size-3.5" aria-hidden="true" />
                {vi ? "Thêm đáp án" : "Add Option"}
              </Button>
            )}
          </div>
          {question.options.map((opt) => (
            <div
              key={opt.id}
              className="space-y-1.5 rounded-md border border-border/70 bg-background/60 p-2"
            >
              <div className="flex items-center gap-2">
                <Checkbox
                  id={`opt-check-${opt.id}`}
                  checked={opt.isCorrect}
                  onCheckedChange={() => {
                    flushPending();
                    onToggleOptionCorrect(opt.id);
                  }}
                  aria-label={`${vi ? "Đánh dấu đúng" : "Mark correct"} ${opt.label}`}
                />
                <span className="w-5 text-xs font-semibold text-muted-foreground">
                  {opt.label}.
                </span>
                <Input
                  value={draft.optionContents[opt.id] ?? opt.content}
                  onBlur={flushPending}
                  onChange={(e) => {
                    const value = e.target.value;
                    updateDraft((prev) => ({
                      ...prev,
                      optionContents: {
                        ...prev.optionContents,
                        [opt.id]: value,
                      },
                    }));
                  }}
                  placeholder={
                    vi
                      ? `Phương án ${opt.label} (có thể để trống nếu đã có ảnh)`
                      : `Option ${opt.label} (text optional if image attached)`
                  }
                  className="flex-1"
                />
                {question.options.length > 2 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={vi ? "Xóa lựa chọn" : "Delete option"}
                    onClick={() => removeOption(opt.id)}
                    className="min-h-[44px] min-w-[44px] sm:size-8 sm:min-h-8 sm:min-w-8"
                  >
                    <Trash2
                      className="size-4 text-muted-foreground"
                      aria-hidden="true"
                    />
                  </Button>
                )}
              </div>
              <div className="pl-0 sm:pl-7">
                <ImportImageEditor
                  locale={locale}
                  compact
                  items={opt.media ?? []}
                  maxItems={6}
                  slotLabel={opt.label}
                  addLabel={vi ? `Thêm ảnh ${opt.label}` : `Add image ${opt.label}`}
                  onChange={(nextMedia) =>
                    onUpdateQuestion(question.tempId, (prev) =>
                      recomputeMediaFlags({
                        ...prev,
                        options: prev.options.map((o) =>
                          o.id === opt.id
                            ? {
                                ...o,
                                media:
                                  nextMedia.length > 0 ? nextMedia : undefined,
                              }
                            : o,
                        ),
                      }),
                    )
                  }
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function MoveMediaToQuestionControl({
  locale,
  currentQuestionIndex,
  totalQuestions,
  onMove,
}: {
  locale: Locale;
  currentQuestionIndex: number;
  totalQuestions: number;
  onMove: (targetQuestionIndex: number) => void;
}) {
  const [targetInput, setTargetInput] = React.useState("");

  if (totalQuestions <= 200) {
    return (
      <select
        aria-label={
          locale === "en" ? "Move image to question" : "Chuyển ảnh sang câu khác"
        }
        defaultValue=""
        onChange={(e) => {
          const idxVal = Number.parseInt(e.target.value, 10);
          if (!Number.isNaN(idxVal) && idxVal !== currentQuestionIndex) {
            onMove(idxVal);
          }
        }}
        className="h-8 rounded border border-input bg-background px-1.5 text-xs"
      >
        <option value="">
          {locale === "en" ? "Move to Q#…" : "Chuyển sang câu…"}
        </option>
        {Array.from({ length: totalQuestions }, (_, i) => i)
          .filter((i) => i !== currentQuestionIndex)
          .map((i) => (
            <option key={i} value={i}>
              #{i + 1}
            </option>
          ))}
      </select>
    );
  }

  const parsedNum = Number.parseInt(targetInput, 10);
  const canMove =
    Number.isFinite(parsedNum) &&
    parsedNum >= 1 &&
    parsedNum <= totalQuestions &&
    parsedNum - 1 !== currentQuestionIndex;

  const commitMove = () => {
    if (!canMove) return;
    onMove(parsedNum - 1);
    setTargetInput("");
  };

  return (
    <div className="inline-flex items-center gap-1">
      <input
        type="number"
        inputMode="numeric"
        min={1}
        max={totalQuestions}
        value={targetInput}
        onChange={(e) => setTargetInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commitMove();
          }
        }}
        placeholder={
          locale === "en"
            ? `Q# (1-${totalQuestions})`
            : `Câu # (1-${totalQuestions})`
        }
        aria-label={
          locale === "en"
            ? "Move image to question number"
            : "Chuyển ảnh sang số câu"
        }
        className="h-8 w-28 rounded border border-input bg-background px-1.5 text-xs tabular-nums"
      />
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={!canMove}
        onClick={commitMove}
        className="h-8 px-2 text-xs"
      >
        {locale === "en" ? "Move" : "Chuyển"}
      </Button>
    </div>
  );
}

export { CheckCircle2 };
