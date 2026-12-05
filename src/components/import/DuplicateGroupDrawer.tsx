"use client";

import * as React from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  EyeOff,
  GitMerge,
  Image as ImageIcon,
  ImageOff,
  RotateCcw,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { DuplicateGroup, DuplicateGroupItem } from "@/lib/import/duplicate-detector";
import { getOccurrenceId, getUserDecision } from "@/lib/import/occurrence-utils";
import { cn } from "@/lib/utils";
import type { Locale } from "@/types/domain";
import type { ParsedQuestion, QuestionDuplicateMeta } from "@/types/import";
import { getDuplicateMatchLabel } from "./import-copy";

export interface DuplicateGroupDrawerProps {
  locale: Locale;
  currentTempId: string;
  duplicateMeta?: QuestionDuplicateMeta;
  group?: DuplicateGroup;
  questionsByTempId?: ReadonlyMap<string, ParsedQuestion>;
  allowEdit: boolean;
  defaultExpanded?: boolean;
  onKeepOnlyThis?: (group: DuplicateGroup, keepTempId: string) => void;
  onKeepAll?: (group: DuplicateGroup) => void;
  onToggleExcluded?: (tempId: string, nextExcluded: boolean) => void;
  onMergeInto?: (
    sourceOccurrenceId: string,
    target: { targetOccurrenceId?: string; targetQuestionId?: string },
  ) => void;
  onUndoDecision?: (occurrenceId: string) => void;
}

function formatGroupItemSource(
  item: DuplicateGroupItem,
  locale: Locale,
): string {
  const vi = locale !== "en";
  if (item.kind === "existing") {
    const num = item.questionNumber ? ` · ${vi ? "Câu" : "Q"} #${item.questionNumber}` : "";
    return `${vi ? "Ngân hàng hiện có" : "Existing Bank"}${num}`;
  }
  const parts: string[] = [item.fileName || (vi ? "Đợt hiện tại" : "Current batch")];
  if (typeof item.questionNumber === "number") {
    parts.push(vi ? `Câu #${item.questionNumber}` : `Q#${item.questionNumber}`);
  }
  if (item.sheetName) {
    parts.push(item.sheetName);
  }
  if (typeof item.rowNumber === "number") {
    parts.push(vi ? `Dòng ${item.rowNumber}` : `Row ${item.rowNumber}`);
  } else if (typeof item.pageNumber === "number") {
    parts.push(vi ? `Trang ${item.pageNumber}` : `Page ${item.pageNumber}`);
  }
  return parts.join(" · ");
}

function resolveItemMediaLabel(
  item: DuplicateGroupItem,
  allMediaSigs: readonly string[],
  locale: Locale,
): { hasMedia: boolean; label: string } {
  const vi = locale !== "en";
  if (!item.mediaSignature) {
    return {
      hasMedia: false,
      label: vi ? "Không có ảnh" : "No image",
    };
  }
  const nonEmptySigs = allMediaSigs.filter(Boolean);
  const allMatch =
    nonEmptySigs.length > 1 && nonEmptySigs.every((sig) => sig === item.mediaSignature);
  if (allMatch) {
    return {
      hasMedia: true,
      label: vi ? "Có ảnh (giống nhau)" : "Has image (matching)",
    };
  }
  return {
    hasMedia: true,
    label: vi ? "Có ảnh (khác nhau)" : "Has image (different)",
  };
}

export function DuplicateGroupDrawer({
  locale,
  currentTempId,
  duplicateMeta,
  group,
  questionsByTempId,
  allowEdit,
  defaultExpanded = false,
  onKeepOnlyThis,
  onKeepAll,
  onToggleExcluded,
  onMergeInto,
  onUndoDecision,
}: DuplicateGroupDrawerProps) {
  const vi = locale !== "en";
  const [manualExpanded, setManualExpanded] = React.useState<boolean | null>(
    null,
  );
  const expanded = manualExpanded ?? defaultExpanded;

  if (!duplicateMeta?.groupId && !group) {
    return null;
  }

  const itemCount = group?.items.length ?? 2;
  const matchBadgeText = getDuplicateMatchLabel(
    group?.kind ?? duplicateMeta?.kind ?? "exact_duplicate",
    group?.scope ?? duplicateMeta?.scope,
    group?.similarity ?? duplicateMeta?.similarity,
    locale,
    duplicateMeta?.subReason,
  );

  const allMediaSigs = (group?.items ?? []).map((it) => it.mediaSignature);
  const hasAnyNonKeepBatch = (group?.items ?? []).some((it) => {
    if (it.kind !== "batch" || !it.tempId) return false;
    const liveQ = questionsByTempId?.get(it.tempId);
    if (liveQ) {
      return getUserDecision(liveQ).action !== "keep";
    }
    return it.isExcluded ?? false;
  });

  const existingTarget = group?.items.find(
    (it) => it.kind === "existing" && Boolean(it.existingQuestionId),
  );
  const batchItems = (group?.items ?? []).filter(
    (it) => it.kind === "batch" && Boolean(it.tempId),
  );
  const primaryBatchTarget = batchItems[0];

  return (
    <div className="mt-2.5 min-w-0 rounded-lg border border-warning/40 bg-warning-subtle/30">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
          <Copy className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
          <span className="font-medium text-foreground">{matchBadgeText}</span>
          {duplicateMeta?.matchedFileName && !expanded && (
            <span className="truncate text-muted-foreground">
              · {duplicateMeta.matchedFileName}
              {duplicateMeta.matchedQuestionNumber
                ? ` #${duplicateMeta.matchedQuestionNumber}`
                : ""}
            </span>
          )}
        </div>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-expanded={expanded}
          onClick={() => setManualExpanded(!expanded)}
          className="min-h-[44px] px-2.5 text-xs sm:min-h-8"
        >
          <span>
            {expanded
              ? vi
                ? "Thu gọn so sánh"
                : "Hide comparison"
              : vi
                ? `So sánh nhóm (${itemCount})`
                : `Compare group (${itemCount})`}
          </span>
          {expanded ? (
            <ChevronUp className="ml-1 size-3.5" aria-hidden="true" />
          ) : (
            <ChevronDown className="ml-1 size-3.5" aria-hidden="true" />
          )}
        </Button>
      </div>

      {expanded && (
        <div className="space-y-2.5 border-t border-warning/30 px-3 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">
              {group?.reason ?? duplicateMeta?.reason ?? matchBadgeText}
            </p>
            {allowEdit && group && onKeepAll && hasAnyNonKeepBatch && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onKeepAll(group)}
                className="min-h-[44px] px-2.5 text-xs sm:min-h-8"
              >
                <RotateCcw className="mr-1.5 size-3.5" aria-hidden="true" />
                <span>{vi ? "Giữ tất cả" : "Keep all"}</span>
              </Button>
            )}
          </div>

          {group ? (
            <ul className="space-y-2">
              {group.items.map((item, idx) => {
                const isCurrent = item.kind === "batch" && item.tempId === currentTempId;
                const liveQuestion =
                  item.kind === "batch" && item.tempId
                    ? questionsByTempId?.get(item.tempId)
                    : undefined;
                const liveDecision = liveQuestion
                  ? getUserDecision(liveQuestion)
                  : item.isExcluded
                    ? ({ action: "exclude", reason: "manual" } as const)
                    : ({ action: "keep" } as const);
                const liveExcluded = liveDecision.action === "exclude";
                const liveMerged = liveDecision.action === "merge_into";
                const itemOccurrenceId = liveQuestion
                  ? getOccurrenceId(liveQuestion)
                  : item.tempId;
                const mediaInfo = resolveItemMediaLabel(item, allMediaSigs, locale);
                const itemMatchLabel =
                  item.kind === "existing"
                    ? vi
                      ? "Trùng ngân hàng hiện có"
                      : "Existing bank"
                    : item.matchKind === "none"
                      ? vi
                        ? "Bản đầu tiên"
                        : "First copy"
                      : getDuplicateMatchLabel(
                          item.matchKind,
                          group.scope,
                          item.similarity,
                          locale,
                          liveQuestion?.duplicateMeta?.subReason,
                        );

                const mergeTargetCandidate =
                  existingTarget?.existingQuestionId
                    ? {
                        targetQuestionId: existingTarget.existingQuestionId,
                        label: vi ? "Gộp vào câu cũ" : "Merge into existing",
                      }
                    : primaryBatchTarget?.tempId &&
                        item.tempId &&
                        primaryBatchTarget.tempId !== item.tempId
                      ? {
                          targetOccurrenceId: primaryBatchTarget.tempId,
                          label: vi
                            ? `Gộp vào #${primaryBatchTarget.questionNumber ?? 1}`
                            : `Merge into #${primaryBatchTarget.questionNumber ?? 1}`,
                        }
                      : null;

                return (
                  <li
                    key={`${item.kind}-${itemOccurrenceId ?? item.existingQuestionId ?? idx}`}
                    className={cn(
                      "min-w-0 rounded-lg border bg-card p-2.5 text-xs",
                      isCurrent && "border-primary/50 ring-1 ring-primary/30",
                      (liveExcluded || liveMerged) && "opacity-70",
                    )}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge
                            variant={isCurrent ? "default" : "outline"}
                            className="max-w-full truncate text-[11px]"
                          >
                            {formatGroupItemSource(item, locale)}
                          </Badge>
                          <Badge
                            variant={
                              item.matchKind === "same_text_different_image"
                                ? "accent"
                                : item.kind === "existing"
                                  ? "secondary"
                                  : "warning"
                            }
                            className="text-[11px]"
                          >
                            {itemMatchLabel}
                          </Badge>
                          <Badge variant="outline" className="gap-1 text-[11px] font-normal">
                            {mediaInfo.hasMedia ? (
                              <ImageIcon className="size-3 text-primary" aria-hidden="true" />
                            ) : (
                              <ImageOff
                                className="size-3 text-muted-foreground"
                                aria-hidden="true"
                              />
                            )}
                            <span>{mediaInfo.label}</span>
                          </Badge>
                          {liveExcluded && (
                            <Badge variant="secondary" className="gap-1 text-[11px]">
                              <EyeOff className="size-3" aria-hidden="true" />
                              <span>{vi ? "Đã loại trừ" : "Excluded"}</span>
                            </Badge>
                          )}
                          {liveMerged && (
                            <Badge variant="secondary" className="gap-1 text-[11px]">
                              <GitMerge className="size-3 text-primary" aria-hidden="true" />
                              <span>{vi ? "Đã gộp" : "Merged"}</span>
                            </Badge>
                          )}
                        </div>
                        <p className="break-words text-foreground">
                          {item.promptPreview}
                        </p>
                      </div>

                      {allowEdit && item.kind === "batch" && itemOccurrenceId && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {onKeepOnlyThis && group.items.filter((x) => x.kind === "batch").length > 1 && (
                            <Button
                              type="button"
                              variant={isCurrent && liveDecision.action === "keep" ? "secondary" : "outline"}
                              size="sm"
                              onClick={() => onKeepOnlyThis(group, item.tempId!)}
                              className="min-h-[44px] px-2.5 text-xs sm:min-h-8"
                            >
                              <Check className="mr-1 size-3.5" aria-hidden="true" />
                              <span>
                                {vi
                                  ? "Giữ bản này, bỏ bản khác"
                                  : "Keep this, skip others"}
                              </span>
                            </Button>
                          )}
                          {onMergeInto && mergeTargetCandidate && !liveMerged && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                onMergeInto(itemOccurrenceId, {
                                  targetQuestionId: mergeTargetCandidate.targetQuestionId,
                                  targetOccurrenceId: mergeTargetCandidate.targetOccurrenceId,
                                })
                              }
                              className="min-h-[44px] px-2.5 text-xs sm:min-h-8"
                            >
                              <GitMerge className="mr-1 size-3.5" aria-hidden="true" />
                              <span>{mergeTargetCandidate.label}</span>
                            </Button>
                          )}
                          {liveMerged && (onUndoDecision || onToggleExcluded) && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() =>
                                onUndoDecision
                                  ? onUndoDecision(itemOccurrenceId)
                                  : onToggleExcluded?.(item.tempId!, false)
                              }
                              className="min-h-[44px] px-2.5 text-xs sm:min-h-8"
                            >
                              <RotateCcw className="mr-1 size-3.5" aria-hidden="true" />
                              <span>{vi ? "Hoàn tác gộp" : "Undo merge"}</span>
                            </Button>
                          )}
                          {onToggleExcluded && !liveMerged && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() =>
                                onToggleExcluded(item.tempId!, !liveExcluded)
                              }
                              className="min-h-[44px] px-2.5 text-xs sm:min-h-8"
                            >
                              {liveExcluded
                                ? vi
                                  ? "Giữ lại"
                                  : "Include"
                                : vi
                                  ? "Loại trừ"
                                  : "Exclude"}
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">
              {duplicateMeta?.reason}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
