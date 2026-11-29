"use client";

import * as React from "react";
import {
  AlertCircle,
  AlertTriangle,
  Braces,
  CheckCircle2,
  FileSpreadsheet,
  FileText,
  FileType,
  Loader2,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import type { Locale } from "@/types/domain";
import type {
  BatchFileItem,
  BatchFileStatus,
  ImportFormatGroup,
} from "@/types/import";
import {
  formatFileSize,
  getBatchFileStatusLabel,
  getFormatGroupLabel,
  localizeBatchFileError,
} from "./import-copy";

export type BatchParseStage =
  | "idle"
  | "parsing"
  | "checking_duplicates"
  | "analyzing"
  | "complete"
  | "cancelled";

export interface BatchFileQueueProps {
  locale: Locale;
  files: BatchFileItem[];
  isParsing: boolean;
  parseStage?: BatchParseStage;
  activeGroup: ImportFormatGroup | null;
  onRemoveFile: (fileId: string) => void;
  onRetryFile: (fileId: string) => void;
  onRetryAllFailed: () => void;
  onAddMoreFiles: () => void;
  onCancelBatch: () => void;
  onClearAll?: () => void;
}

const PERMANENT_VALIDATION_ERROR_CODES = new Set([
  "LEGACY_DOC_UNSUPPORTED",
  "MACRO_FILE_REJECTED",
  "UNSUPPORTED_EXTENSION",
  "EMPTY_FILE",
  "FILE_TOO_LARGE",
  "INCOMPATIBLE_FORMAT_GROUP",
]);

function isRetryableFileError(item: BatchFileItem): boolean {
  if (item.status !== "error") return false;
  return !PERMANENT_VALIDATION_ERROR_CODES.has(item.errorCode ?? "");
}

function getStatusBadgeVariant(
  status: BatchFileStatus,
): "default" | "secondary" | "success" | "warning" | "destructive" | "outline" {
  switch (status) {
    case "done":
      return "success";
    case "error":
      return "destructive";
    case "duplicate_file":
    case "cancelled":
      return "warning";
    case "validating":
    case "uploading":
    case "parsing":
      return "default";
    case "queued":
    default:
      return "secondary";
  }
}

function renderFileIcon(group: ImportFormatGroup | null, name: string) {
  const lower = name.toLowerCase();
  if (group === "excel" || group === "csv" || lower.endsWith(".xlsx") || lower.endsWith(".csv")) {
    return (
      <FileSpreadsheet
        className="size-5 shrink-0 text-success"
        aria-hidden="true"
      />
    );
  }
  if (group === "json" || lower.endsWith(".json")) {
    return <Braces className="size-5 shrink-0 text-primary" aria-hidden="true" />;
  }
  if (group === "pdf" || lower.endsWith(".pdf")) {
    return <FileText className="size-5 shrink-0 text-destructive" aria-hidden="true" />;
  }
  return <FileType className="size-5 shrink-0 text-primary" aria-hidden="true" />;
}

export function BatchFileQueue({
  locale,
  files,
  isParsing,
  parseStage = "idle",
  activeGroup,
  onRemoveFile,
  onRetryFile,
  onRetryAllFailed,
  onAddMoreFiles,
  onCancelBatch,
  onClearAll,
}: BatchFileQueueProps) {
  const vi = locale !== "en";

  if (files.length === 0) {
    return null;
  }

  const processableFiles = files.filter(
    (f) => f.status !== "duplicate_file" && !PERMANENT_VALIDATION_ERROR_CODES.has(f.errorCode ?? ""),
  );
  const doneFiles = files.filter((f) => f.status === "done");
  const retryableErrors = files.filter(isRetryableFileError);
  const totalQuestions = doneFiles.reduce((sum, f) => sum + f.questionCount, 0);
  const totalImages = doneFiles.reduce((sum, f) => sum + f.imageCount, 0);

  const overallPercent = (() => {
    if (processableFiles.length === 0) return 0;
    const sum = processableFiles.reduce((acc, item) => {
      if (item.status === "done") return acc + 100;
      if (item.status === "error" || item.status === "cancelled") return acc + 100;
      return acc + Math.max(0, Math.min(100, item.progress));
    }, 0);
    return Math.round(sum / processableFiles.length);
  })();

  const stageDescription = (() => {
    if (parseStage === "checking_duplicates") {
      return vi
        ? "Đang đối chiếu trùng lặp với ngân hàng hiện có…"
        : "Checking duplicates against existing bank…";
    }
    if (parseStage === "analyzing") {
      return vi
        ? "Đang phân tích trùng lặp & phân loại thông minh…"
        : "Running cross-file duplicate & Smart Review analysis…";
    }
    return vi
      ? `Đang xử lý ${doneFiles.length}/${processableFiles.length} tệp…`
      : `Processing ${doneFiles.length} of ${processableFiles.length} file(s)…`;
  })();

  return (
    <div className="min-w-0 space-y-3 rounded-xl border border-border bg-card p-3 sm:p-4">
      {/* Batch Queue Header & Controls */}
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-foreground">
              {vi
                ? `Hàng đợi nhập tệp (${files.length})`
                : `Import Queue (${files.length})`}
            </h3>
            {activeGroup && (
              <Badge variant="outline" className="text-[11px] font-normal">
                {getFormatGroupLabel(activeGroup, locale)}
              </Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground tabular-nums">
            {doneFiles.length > 0
              ? vi
                ? `${doneFiles.length} tệp hoàn tất · ${totalQuestions.toLocaleString()} câu hỏi · ${totalImages.toLocaleString()} ảnh`
                : `${doneFiles.length} file(s) parsed · ${totalQuestions.toLocaleString()} question(s) · ${totalImages.toLocaleString()} image(s)`
              : vi
                ? "Kiểm tra danh sách tệp bên dưới rồi bấm Phân tích để xem trước."
                : "Review queued files below, then click Analyze to preview."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isParsing ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onCancelBatch}
              className="min-h-[44px] w-full border-destructive/40 text-destructive hover:bg-destructive-subtle sm:min-h-[38px] sm:w-auto"
            >
              <X className="mr-1.5 size-4 shrink-0" aria-hidden="true" />
              <span>
                {vi ? "Hủy & chọn tệp khác" : "Cancel & choose another"}
              </span>
            </Button>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onAddMoreFiles}
                className="min-h-[44px] sm:min-h-[38px]"
              >
                <Plus className="mr-1.5 size-4 shrink-0" aria-hidden="true" />
                <span>{vi ? "Thêm tệp" : "Add files"}</span>
              </Button>
              {retryableErrors.length > 0 && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={onRetryAllFailed}
                  className="min-h-[44px] sm:min-h-[38px]"
                >
                  <RotateCcw className="mr-1.5 size-4 shrink-0" aria-hidden="true" />
                  <span>
                    {vi
                      ? `Thử lại các tệp lỗi (${retryableErrors.length})`
                      : `Retry failed files (${retryableErrors.length})`}
                  </span>
                </Button>
              )}
              {onClearAll && files.length > 1 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={onClearAll}
                  className="min-h-[44px] text-muted-foreground hover:text-destructive sm:min-h-[38px]"
                >
                  <Trash2 className="mr-1.5 size-4 shrink-0" aria-hidden="true" />
                  <span>{vi ? "Xóa tất cả" : "Clear all"}</span>
                </Button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Overall Batch Progress Bar while parsing */}
      {isParsing && (
        <div
          aria-live="polite"
          className="space-y-1.5 rounded-lg border border-primary/25 bg-primary-subtle/50 p-3"
        >
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="inline-flex min-w-0 items-center gap-2 font-medium text-foreground">
              <Loader2 className="size-4 shrink-0 animate-spin text-primary" aria-hidden="true" />
              <span className="truncate">{stageDescription}</span>
            </span>
            <span className="shrink-0 font-semibold text-primary tabular-nums">
              {overallPercent}%
            </span>
          </div>
          <Progress value={overallPercent} />
        </div>
      )}

      {/* Individual File Rows */}
      <ul className="space-y-2" aria-label={vi ? "Danh sách tệp trong hàng đợi" : "Queued import files"}>
        {files.map((item) => {
          const isActive =
            item.status === "validating" ||
            item.status === "uploading" ||
            item.status === "parsing";
          const isError = item.status === "error";
          const isDup = item.status === "duplicate_file";
          const isCancelled = item.status === "cancelled";
          const canRetry = !isParsing && isRetryableFileError(item);
          const errorText =
            isError || isDup
              ? localizeBatchFileError(
                  item.errorCode,
                  item.errorMessage,
                  item.name,
                  locale,
                )
              : null;

          return (
            <li
              key={item.id}
              className={cn(
                "min-w-0 rounded-lg border p-3 transition-colors",
                isError
                  ? "border-destructive/40 bg-destructive-subtle/40"
                  : isDup || isCancelled
                    ? "border-warning/40 bg-warning-subtle/40"
                    : item.status === "done"
                      ? "border-success/35 bg-success-subtle/30"
                      : "border-border bg-background",
              )}
            >
              <div className="flex min-w-0 flex-wrap items-start justify-between gap-2.5 sm:flex-nowrap sm:items-center">
                <div className="flex min-w-0 flex-1 items-start gap-2.5 sm:items-center">
                  <div className="mt-0.5 shrink-0 sm:mt-0">
                    {renderFileIcon(item.formatGroup, item.name)}
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <p
                        className="min-w-0 max-w-full truncate text-sm font-medium text-foreground"
                        title={item.name}
                      >
                        {item.name}
                      </p>
                      <Badge
                        variant={getStatusBadgeVariant(item.status)}
                        className="text-[11px]"
                      >
                        {isActive && (
                          <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                        )}
                        {item.status === "done" && (
                          <CheckCircle2 className="size-3" aria-hidden="true" />
                        )}
                        {isError && (
                          <AlertCircle className="size-3" aria-hidden="true" />
                        )}
                        {(isDup || isCancelled) && (
                          <AlertTriangle className="size-3" aria-hidden="true" />
                        )}
                        <span>{getBatchFileStatusLabel(item.status, locale)}</span>
                      </Badge>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
                      <span>{formatFileSize(item.sizeBytes)}</span>
                      {item.formatGroup && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{getFormatGroupLabel(item.formatGroup, locale)}</span>
                        </>
                      )}
                      {item.status === "done" && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-medium text-foreground">
                            {vi
                              ? `${item.questionCount.toLocaleString()} câu hỏi`
                              : `${item.questionCount.toLocaleString()} Qs`}
                          </span>
                          {item.imageCount > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-medium text-primary">
                                {vi
                                  ? `${item.imageCount.toLocaleString()} ảnh`
                                  : `${item.imageCount.toLocaleString()} img(s)`}
                              </span>
                            </>
                          )}
                          {item.warningCount > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-warning-subtle-foreground">
                                {vi
                                  ? `${item.warningCount} cảnh báo`
                                  : `${item.warningCount} warning(s)`}
                              </span>
                            </>
                          )}
                          {item.errorCount > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-destructive">
                                {vi
                                  ? `${item.errorCount} câu cần sửa`
                                  : `${item.errorCount} error(s)`}
                              </span>
                            </>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                </div>

                {/* Per-file action buttons */}
                <div className="flex shrink-0 items-center gap-1.5 self-end sm:self-center">
                  {canRetry && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => onRetryFile(item.id)}
                      aria-label={
                        vi ? `Thử lại tệp ${item.name}` : `Retry file ${item.name}`
                      }
                      className="min-h-[44px] px-3 text-xs sm:min-h-9"
                    >
                      <RotateCcw className="mr-1.5 size-3.5" aria-hidden="true" />
                      <span>{vi ? "Thử lại" : "Retry"}</span>
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    disabled={isActive}
                    onClick={() => onRemoveFile(item.id)}
                    aria-label={
                      vi ? `Xóa tệp ${item.name}` : `Remove file ${item.name}`
                    }
                    title={vi ? "Xóa tệp khỏi hàng đợi" : "Remove file"}
                    className="min-h-[44px] min-w-[44px] text-muted-foreground hover:bg-destructive-subtle hover:text-destructive sm:size-9 sm:min-h-9 sm:min-w-9"
                  >
                    <X className="size-4" aria-hidden="true" />
                  </Button>
                </div>
              </div>

              {/* Per-file progress bar */}
              {isActive && (
                <div className="mt-2.5 space-y-1">
                  <Progress value={item.progress} className="h-1.5" />
                </div>
              )}

              {/* Inline error or legacy .doc / duplicate guidance */}
              {errorText && (
                <p
                  role="alert"
                  className={cn(
                    "mt-2 break-words rounded-md px-2.5 py-1.5 text-xs leading-relaxed",
                    isError
                      ? "bg-destructive/10 text-destructive"
                      : "bg-warning/15 text-warning-subtle-foreground",
                  )}
                >
                  {errorText}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
