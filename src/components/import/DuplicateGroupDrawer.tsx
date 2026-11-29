"use client";

import * as React from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  EyeOff,
  Image as ImageIcon,
  ImageOff,
  RotateCcw,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { DuplicateGroup, DuplicateGroupItem } from "@/lib/import/duplicate-detector";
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
  onKeepOnlyThis?: (group: DuplicateGroup, keepTempId: string) => void;
  onKeepAll?: (group: DuplicateGroup) => void;
  onToggleExcluded?: (tempId: string, nextExcluded: boolean) => void;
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
  onKeepOnlyThis,
  onKeepAll,
  onToggleExcluded,
}: DuplicateGroupDrawerProps) {
  const vi = locale !== "en";
  const [expanded, setExpanded] = React.useState(false);

  if (!duplicateMeta?.groupId && !group) {
    return null;
  }

  const itemCount = group?.items.length ?? 2;
  const matchBadgeText = getDuplicateMatchLabel(
    group?.kind ?? duplicateMeta?.kind ?? "exact_duplicate",
    group?.scope ?? duplicateMeta?.scope,
    group?.similarity ?? duplicateMeta?.similarity,
    locale,
  );

  const allMediaSigs = (group?.items ?? []).map((it) => it.mediaSignature);
  const hasAnyExcludedBatch = (group?.items ?? []).some((it) => {
    if (it.kind !== "batch" || !it.tempId) return false;
    return questionsByTempId?.get(it.tempId)?.excluded ?? it.isExcluded ?? false;
  });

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
          onClick={() => setExpanded((prev) => !prev)}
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
            {allowEdit && group && onKeepAll && hasAnyExcludedBatch && (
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
                const liveExcluded =
                  item.kind === "batch" && item.tempId
                    ? (questionsByTempId?.get(item.tempId)?.excluded ??
                      item.isExcluded ??
                      false)
                    : false;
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
                        );

                return (
                  <li
                    key={`${item.kind}-${item.tempId ?? item.existingQuestionId ?? idx}`}
                    className={cn(
                      "min-w-0 rounded-lg border bg-card p-2.5 text-xs",
                      isCurrent && "border-primary/50 ring-1 ring-primary/30",
                      liveExcluded && "opacity-65",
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
                              <span>{vi ? "Đã bỏ qua" : "Excluded"}</span>
                            </Badge>
                          )}
                        </div>
                        <p className="break-words text-foreground">
                          {item.promptPreview}
                        </p>
                      </div>

                      {allowEdit && item.kind === "batch" && item.tempId && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {onKeepOnlyThis && group.items.filter((x) => x.kind === "batch").length > 1 && (
                            <Button
                              type="button"
                              variant={isCurrent ? "secondary" : "outline"}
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
                          {onToggleExcluded && (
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
                                  ? "Bỏ qua"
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
