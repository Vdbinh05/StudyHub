"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Edit3,
  Eye,
  Layers,
  Loader2,
  Play,
  PlusCircle,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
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
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import {
  getImportErrorCodeLabel,
  getUnimportedReasonLabel,
} from "@/components/import/import-copy";
import { cn } from "@/lib/utils";
import type { Locale } from "@/types/domain";
import type {
  DuplicatePolicy,
  ImportDbReconciliation,
  ImportPreviewSummary,
  ImportSessionAccounting,
  UnimportedReasonKind,
} from "@/types/import";

export type { DuplicatePolicy };

export type DuplicateChoiceMode =
  | "keep_all"
  | "skip_exact"
  | "review_each"
  | "replace_existing";

export interface Step2DuplicateChoicePanelProps {
  locale: Locale;
  choiceMode: DuplicateChoiceMode;
  onChoiceModeChange: (choice: DuplicateChoiceMode) => void;
  exactDuplicatesCount: number;
  similarContentCount: number;
  autoSkippedExactCount: number;
  manuallyExcludedCount: number;
  willImportCount: number;
  totalSourceCount: number;
  existingQuestionCount: number;
  saveMode: "append" | "replace";
  onRestoreManuallyExcluded?: () => void;
}

export function Step2DuplicateChoicePanel({
  locale,
  choiceMode,
  onChoiceModeChange,
  exactDuplicatesCount,
  similarContentCount,
  autoSkippedExactCount,
  manuallyExcludedCount,
  willImportCount,
  totalSourceCount,
  existingQuestionCount,
  saveMode,
  onRestoreManuallyExcluded,
}: Step2DuplicateChoicePanelProps) {
  const vi = locale !== "en";
  const showReplaceOption = existingQuestionCount > 0 && saveMode !== "replace";

  const choices: Array<{
    id: DuplicateChoiceMode;
    title: string;
    description: string;
  }> = [
    {
      id: "keep_all",
      title: vi
        ? "Giữ tất cả câu hỏi — mặc định"
        : "Keep all questions — default",
      description: vi
        ? "Nhập đầy đủ mọi câu hợp lệ, không tự động bỏ qua bất kỳ câu nào."
        : "Imports every valid question without automatically skipping any item.",
    },
    {
      id: "skip_exact",
      title: vi ? "Bỏ qua câu trùng lặp" : "Skip duplicate questions",
      description:
        autoSkippedExactCount > 0
          ? vi
            ? `Chỉ bỏ qua ${autoSkippedExactCount.toLocaleString()} câu trùng hoàn toàn. Câu có nội dung tương tự hoặc đảo thứ tự đáp án vẫn được giữ nguyên.`
            : `Skips ${autoSkippedExactCount.toLocaleString()} exact duplicate(s) only. Similar or reordered-option questions are still kept.`
          : vi
            ? "0 câu trùng hoàn toàn bị bỏ — các câu có nội dung tương tự hoặc đảo thứ tự đáp án luôn được giữ nguyên."
            : "0 exact duplicates skipped — similar or reordered-option questions are always kept.",
    },
    {
      id: "review_each",
      title: vi
        ? "Xem xét và quyết định từng câu"
        : "Review and decide per question",
      description: vi
        ? "Chuyển bộ lọc danh sách sang nhóm câu trùng và mở bảng đối chiếu từng cặp; mọi câu chưa chủ động bỏ đều mặc định được giữ."
        : "Filters the preview list to duplicate groups and expands comparisons so you decide per item; unskipped items stay kept by default.",
    },
    ...(showReplaceOption
      ? [
          {
            id: "replace_existing" as const,
            title: vi
              ? "Ghi đè câu đã có trong học phần"
              : "Overwrite matching questions in study set",
            description: vi
              ? "Cập nhật ghi đè câu trùng hoàn toàn đã có trong học phần và giữ các câu còn lại."
              : "Overwrites matching questions already in this study set while keeping batch questions.",
          },
        ]
      : []),
  ];

  const totalSkippedPreview = Math.max(0, totalSourceCount - willImportCount);

  return (
    <Card
      data-testid="step2-duplicate-choice-panel"
      className="border-warning/45 bg-warning-subtle/20 py-0"
    >
      <CardContent className="space-y-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 items-start gap-2.5">
            <Copy
              className="mt-0.5 size-4 shrink-0 text-warning"
              aria-hidden="true"
            />
            <div className="min-w-0 space-y-0.5">
              <h3 className="text-sm font-semibold text-foreground sm:text-base">
                {vi
                  ? "Cảnh báo trùng lặp & Lựa chọn xử lý trước khi nhập"
                  : "Duplicate Warning & Handling Choice"}
              </h3>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {vi
                  ? "Mặc định StudyHub luôn giữ tất cả câu hỏi hợp lệ. Bạn chỉ bỏ qua câu trùng khi chủ động chọn bên dưới."
                  : "By default, StudyHub keeps every valid question. Questions are only skipped when you explicitly opt in below."}
              </p>
            </div>
          </div>
        </div>

        {/* Distinct Exact vs Similar Breakdown */}
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <div className="rounded-xl border border-border bg-card p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-foreground sm:text-sm">
                {vi ? "Câu trùng hoàn toàn" : "Exact duplicates"}
              </span>
              <Badge
                variant={exactDuplicatesCount > 0 ? "warning" : "secondary"}
                className="tabular-nums"
              >
                {vi
                  ? `${exactDuplicatesCount.toLocaleString()} câu`
                  : exactDuplicatesCount.toLocaleString()}
              </Badge>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              {vi
                ? "Giống hệt 100% nội dung câu hỏi, thứ tự đáp án, đáp án đúng và hình ảnh."
                : "100% identical prompt, option order, correct answer, and attached images."}
            </p>
          </div>

          <div className="rounded-xl border border-border bg-card p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-foreground sm:text-sm">
                {vi ? "Câu có nội dung tương tự" : "Similar content questions"}
              </span>
              <Badge variant="outline" className="tabular-nums">
                {vi
                  ? `${similarContentCount.toLocaleString()} câu`
                  : similarContentCount.toLocaleString()}
              </Badge>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              {vi
                ? "Nội dung gần giống, đảo thứ tự đáp án, khác đáp án đúng hoặc khác hình ảnh (chỉ cảnh báo, luôn giữ nguyên trừ khi tự chọn bỏ từng câu)."
                : "Similar phrasing, shuffled option order, different correct answer, or different image (advisory warning only — always kept unless manually skipped)."}
            </p>
          </div>
        </div>

        {/* User Handling Radio Choices */}
        <div
          role="radiogroup"
          aria-label={
            vi ? "Lựa chọn xử lý câu trùng lặp" : "Duplicate handling choice"
          }
          className={cn(
            "grid grid-cols-1 gap-2.5",
            showReplaceOption ? "lg:grid-cols-2" : "lg:grid-cols-3",
          )}
        >
          {choices.map((opt) => {
            const checked = choiceMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={checked}
                onClick={() => onChoiceModeChange(opt.id)}
                className={cn(
                  "flex min-h-[44px] flex-col items-start justify-between gap-1.5 rounded-xl border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  checked
                    ? "border-primary bg-primary/5 ring-1 ring-primary"
                    : "border-border bg-card hover:bg-muted/50",
                )}
              >
                <span className="flex w-full items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground sm:text-sm">
                    {opt.id === "review_each" && (
                      <Eye
                        className="size-3.5 shrink-0 text-primary"
                        aria-hidden="true"
                      />
                    )}
                    <span>{opt.title}</span>
                  </span>
                  <span
                    aria-hidden="true"
                    className={cn(
                      "flex size-4 shrink-0 items-center justify-center rounded-full border",
                      checked
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-muted-foreground/40 bg-background",
                    )}
                  >
                    {checked && <Check className="size-2.5" />}
                  </span>
                </span>
                <span className="text-xs leading-relaxed text-muted-foreground">
                  {opt.description}
                </span>
              </button>
            );
          })}
        </div>

        {/* Exact Dynamic Count Confirmation Summary */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs">
          <span className="font-medium text-foreground tabular-nums">
            {vi
              ? `Số câu sẽ nhập theo lựa chọn hiện tại: ${willImportCount.toLocaleString()} / ${totalSourceCount.toLocaleString()} câu hỏi`
              : `Questions to be imported with current choice: ${willImportCount.toLocaleString()} of ${totalSourceCount.toLocaleString()}`}
            {totalSkippedPreview > 0 && (
              <span className="text-muted-foreground">
                {vi
                  ? ` (${totalSkippedPreview.toLocaleString()} câu bỏ qua)`
                  : ` (${totalSkippedPreview.toLocaleString()} skipped)`}
              </span>
            )}
          </span>

          {manuallyExcludedCount > 0 && onRestoreManuallyExcluded && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onRestoreManuallyExcluded}
              className="min-h-[44px] px-2.5 text-xs sm:min-h-8"
            >
              <RotateCcw className="mr-1.5 size-3.5" aria-hidden="true" />
              <span>
                {vi
                  ? `Khôi phục ${manuallyExcludedCount.toLocaleString()} câu đã bỏ thủ công`
                  : `Restore ${manuallyExcludedCount.toLocaleString()} manually skipped`}
              </span>
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

export interface ImportOptionsPanelProps {
  locale: Locale;
  mode: "append" | "replace";
  onModeChange: (mode: "append" | "replace") => void;
  duplicatePolicy: DuplicatePolicy;
  onDuplicatePolicyChange: (policy: DuplicatePolicy) => void;
  skipInvalidRows: boolean;
  onSkipInvalidRowsChange: (val: boolean) => void;
  defaultChapter: string;
  onDefaultChapterChange: (val: string) => void;
  defaultTagsText: string;
  onDefaultTagsTextChange: (val: string) => void;
  summary: ImportPreviewSummary;
  existingQuestionCount?: number;
  hideDuplicateSection?: boolean;
  embedded?: boolean;
}

export function ImportOptionsPanel({
  locale,
  mode,
  onModeChange,
  duplicatePolicy,
  onDuplicatePolicyChange,
  skipInvalidRows,
  onSkipInvalidRowsChange,
  defaultChapter,
  onDefaultChapterChange,
  defaultTagsText,
  onDefaultTagsTextChange,
  summary,
  existingQuestionCount = 0,
  hideDuplicateSection = false,
  embedded = false,
}: ImportOptionsPanelProps) {
  const showReplacePolicy = existingQuestionCount > 0 && mode !== "replace";

  const inner = (
    <div className="space-y-4">
      {embedded && (
        <div>
          <h3 className="text-sm font-semibold text-foreground">
            {locale === "en"
              ? "Save & Metadata Options"
              : "Tùy chọn lưu & Gắn nhãn"}
          </h3>
          <p className="text-xs text-muted-foreground">
            {locale === "en"
              ? "Choose how imported questions are saved into this study set."
              : "Chọn chế độ ghi dữ liệu, chương và nhãn mặc định cho đợt nhập."}
          </p>
        </div>
      )}

      <div
        className={cn(
          "grid grid-cols-1 gap-4",
          !hideDuplicateSection && "md:grid-cols-2",
        )}
      >
        {/* Append vs Replace */}
        <div className="min-w-0 space-y-2">
          <Label className="text-xs font-semibold text-muted-foreground">
            {locale === "en" ? "Save Mode" : "Chế độ ghi dữ liệu"}
          </Label>
          <div
            role="radiogroup"
            aria-label={locale === "en" ? "Save Mode" : "Chế độ ghi dữ liệu"}
            className="grid grid-cols-2 gap-2"
          >
            <button
              type="button"
              role="radio"
              aria-checked={mode === "append"}
              onClick={() => onModeChange("append")}
              className={cn(
                "min-h-[44px] rounded-lg border px-3 py-2 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:text-sm",
                mode === "append"
                  ? "border-primary bg-primary/5 font-medium text-foreground ring-1 ring-primary"
                  : "border-border bg-background text-muted-foreground hover:bg-muted/40",
              )}
            >
              {locale === "en" ? "Append to Set" : "Thêm nối tiếp"}
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={mode === "replace"}
              onClick={() => onModeChange("replace")}
              className={cn(
                "min-h-[44px] rounded-lg border px-3 py-2 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:text-sm",
                mode === "replace"
                  ? "border-destructive bg-destructive-subtle font-medium text-destructive-subtle-foreground ring-1 ring-destructive"
                  : "border-border bg-background text-muted-foreground hover:bg-muted/40",
              )}
            >
              {locale === "en" ? "Replace Entire Set" : "Thay thế toàn bộ"}
            </button>
          </div>
          {mode === "replace" && (
            <p className="flex items-start gap-1.5 text-xs text-destructive">
              <AlertTriangle
                className="mt-0.5 size-3.5 shrink-0"
                aria-hidden="true"
              />
              <span>
                {locale === "en"
                  ? "Existing questions in this study set will be deleted before importing (confirmation required)."
                  : "Toàn bộ câu hỏi hiện có trong học phần sẽ bị xóa trước khi nhập (cần xác nhận trước khi chạy)."}
              </span>
            </p>
          )}
        </div>

        {/* Duplicate Policy (when Step2DuplicateChoicePanel is not actively rendered) */}
        {!hideDuplicateSection && (
          <div className="min-w-0 space-y-2">
            <Label className="text-xs font-semibold text-muted-foreground">
              {locale === "en" ? "Duplicate Handling" : "Xử lý câu trùng lặp"}
            </Label>
            <div
              role="radiogroup"
              aria-label={
                locale === "en" ? "Duplicate Handling" : "Xử lý câu trùng lặp"
              }
              className={cn(
                "grid gap-2",
                showReplacePolicy ? "grid-cols-3" : "grid-cols-2",
              )}
            >
              {(
                [
                  {
                    id: "keep_both" as const,
                    vi: "Giữ tất cả (Mặc định)",
                    en: "Keep All (Default)",
                  },
                  {
                    id: "skip" as const,
                    vi: "Bỏ qua câu trùng lặp",
                    en: "Skip Exact",
                  },
                  ...(showReplacePolicy
                    ? [
                        {
                          id: "replace" as const,
                          vi: "Ghi đè câu cũ",
                          en: "Overwrite Set",
                        },
                      ]
                    : []),
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={duplicatePolicy === opt.id}
                  onClick={() => onDuplicatePolicyChange(opt.id)}
                  className={cn(
                    "min-h-[44px] rounded-lg border px-2 py-2 text-center text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    duplicatePolicy === opt.id
                      ? "border-primary bg-primary/5 text-foreground ring-1 ring-primary"
                      : "border-border bg-background text-muted-foreground hover:bg-muted/40",
                  )}
                >
                  {locale === "en" ? opt.en : opt.vi}
                </button>
              ))}
            </div>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {duplicatePolicy === "keep_both"
                ? locale === "en"
                  ? "Default: every valid question is imported without automatic skipping."
                  : "Mặc định bảo toàn dữ liệu: nhập đầy đủ mọi câu hợp lệ, không tự động bỏ câu nào."
                : duplicatePolicy === "skip"
                  ? locale === "en"
                    ? `Skips exact 100% duplicates only (${(summary.exactDuplicateCount ?? 0).toLocaleString()} exact duplicate(s) detected).`
                    : `Chỉ bỏ qua các câu trùng hoàn toàn (${(summary.exactDuplicateCount ?? 0).toLocaleString()} câu trùng hoàn toàn).`
                  : locale === "en"
                    ? "Overwrites matching questions already in this study set."
                    : "Ghi đè câu trùng hoàn toàn đã có trong học phần."}
            </p>
          </div>
        )}
      </div>

      {/* Default Chapter & Tags */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor="import-default-chapter" className="text-xs">
            {locale === "en"
              ? "Default Chapter (optional)"
              : "Chương mặc định (tùy chọn)"}
          </Label>
          <Input
            id="import-default-chapter"
            value={defaultChapter}
            onChange={(e) => onDefaultChapterChange(e.target.value)}
            placeholder={locale === "en" ? "e.g. Chapter 1" : "VD: Chương 1"}
          />
        </div>
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor="import-default-tags" className="text-xs">
            {locale === "en"
              ? "Default Tags (comma separated)"
              : "Nhãn mặc định (cách nhau bằng dấu phẩy)"}
          </Label>
          <Input
            id="import-default-tags"
            value={defaultTagsText}
            onChange={(e) => onDefaultTagsTextChange(e.target.value)}
            placeholder={
              locale === "en" ? "midterm, week-1" : "giua-ky, chuong-1"
            }
          />
        </div>
      </div>

      {/* Skip Invalid Rows Toggle */}
      <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-muted/30 p-3">
        <div className="min-w-0">
          <Label
            htmlFor="import-skip-invalid"
            className="text-xs font-medium sm:text-sm"
          >
            {locale === "en"
              ? "Skip invalid rows during import"
              : "Tự động bỏ qua các câu còn lỗi khi lưu"}
          </Label>
          <p className="text-xs text-muted-foreground">
            {summary.errorCount > 0
              ? locale === "en"
                ? `${summary.errorCount} question(s) currently have errors. Fix them directly or enable this to mark them as skipped pending fix while importing valid rows.`
                : `Hiện có ${summary.errorCount} câu bị lỗi. Sửa trực tiếp bên dưới hoặc bật tùy chọn này để lưu trước các câu hợp lệ.`
              : locale === "en"
                ? "All included questions are valid and ready to import."
                : "Tất cả câu hỏi đang giữ đều hợp lệ và sẵn sàng lưu."}
          </p>
        </div>
        <Switch
          id="import-skip-invalid"
          checked={skipInvalidRows}
          onCheckedChange={onSkipInvalidRowsChange}
        />
      </div>
    </div>
  );

  if (embedded) {
    return inner;
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">
          {hideDuplicateSection
            ? locale === "en"
              ? "Save Mode & Metadata Options"
              : "Tùy chọn lưu & Gắn nhãn mặc định"
            : locale === "en"
              ? "Import & Duplicate Options"
              : "Tùy chọn nhập & Xử lý trùng lặp"}
        </CardTitle>
        <CardDescription>
          {locale === "en"
            ? "Choose how imported questions are saved into your study set."
            : "Chọn cách ghi câu hỏi vào học phần và thiết lập chương / nhãn."}
        </CardDescription>
      </CardHeader>
      <CardContent>{inner}</CardContent>
    </Card>
  );
}

export interface ReplaceConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  locale: Locale;
  studySetTitle: string;
  existingQuestionCount: number;
  readyCount: number;
  onConfirm: () => void;
}

export function ReplaceConfirmDialog({
  open,
  onOpenChange,
  locale,
  studySetTitle,
  existingQuestionCount,
  readyCount,
  onConfirm,
}: ReplaceConfirmDialogProps) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2 text-destructive">
            <AlertTriangle className="size-5 shrink-0" aria-hidden="true" />
            {locale === "en"
              ? "Confirm Replace Entire Study Set"
              : "Xác nhận thay thế toàn bộ học phần"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {locale === "en"
              ? `This action will permanently delete ${
                  existingQuestionCount > 0
                    ? `all ${existingQuestionCount.toLocaleString()} existing question(s)`
                    : "all existing questions"
                } in "${studySetTitle}" and replace them with ${readyCount.toLocaleString()} imported question(s). Past exam snapshots remain untouched, but removed questions cannot be undone.`
              : `Thao tác này sẽ xóa vĩnh viễn ${
                  existingQuestionCount > 0
                    ? `toàn bộ ${existingQuestionCount.toLocaleString()} câu hỏi hiện có`
                    : "toàn bộ câu hỏi hiện có"
                } trong học phần "${studySetTitle}" và thay bằng ${readyCount.toLocaleString()} câu hỏi mới. Lịch sử bài thi cũ được giữ nguyên, nhưng câu hỏi bị xóa không thể hoàn tác.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel autoFocus>
            {locale === "en" ? "Cancel" : "Hủy bỏ"}
          </AlertDialogCancel>
          <AlertDialogAction
            className={buttonVariants({ variant: "destructive" })}
            onClick={() => {
              onOpenChange(false);
              onConfirm();
            }}
          >
            {locale === "en"
              ? "Delete Existing & Import"
              : "Xóa câu cũ & Nhập mới"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export interface CommitFailedOccurrence {
  occurrenceId: string;
  occurrenceIndex?: number;
  code: string;
  message: string;
}

export interface UnimportedOccurrenceItem {
  occurrenceId: string;
  tempId: string;
  /** 1-based index in the source file */
  sourceIndex: number;
  sourceFileName?: string | null;
  prompt: string;
  category: "user_skipped" | "failed";
  reasonKind?: UnimportedReasonKind | null;
  errorCode?: string | null;
  reasonDetail?: string | null;
  isDuplicateSkipManual?: boolean;
  duplicateOfSourceIndex?: number | null;
  duplicateOfFileName?: string | null;
  duplicateOfQuestionId?: string | null;
  duplicateOfPromptSnippet?: string | null;
  hasBlockingValidationError?: boolean;
}

export interface CommitProgressState {
  status: "idle" | "committing" | "completed" | "partial_failure" | "error";
  importSessionId?: string | null;
  mode?: "append" | "replace";
  completedChunks: number;
  totalChunks: number;
  totalSourceCount?: number;
  confirmedImportCount?: number;
  submittedCount?: number;
  importedCount: number;
  skippedCount: number;
  replacedCount: number;
  failedCount?: number;
  pendingCorrectionCount?: number;
  totalSetQuestions: number;
  accounting?: ImportSessionAccounting | null;
  reconciliation?: ImportDbReconciliation | null;
  failedOccurrences?: CommitFailedOccurrence[];
  unimportedItems?: UnimportedOccurrenceItem[];
  errorMessage: string | null;
}

export interface StepCommitProps {
  locale: Locale;
  studySetId: string;
  studySetTitle: string;
  progress: CommitProgressState;
  onBack: () => void;
  onBackToFixRemaining?: () => void;
  onRetryCommit: () => void;
  onEditOccurrence?: (occurrenceId: string) => void;
  onRetryOccurrence?: (occurrenceId: string) => void;
  onImportAnother: () => void;
  headingRef?: React.Ref<HTMLHeadingElement>;
}

interface FourBucketSummary {
  totalSource: number;
  addedCount: number;
  overwrittenCount: number;
  mergedSubCount: number;
  userSkippedCount: number;
  failedCount: number;
  isSumBalanced: boolean;
}

function computeFourBucketSummary(progress: CommitProgressState): FourBucketSummary {
  const acc = progress.accounting ?? null;
  const totalSource = acc
    ? acc.detected
    : (progress.totalSourceCount ??
        progress.importedCount +
          progress.skippedCount +
          (progress.failedCount ?? 0));

  const rawPersisted = acc ? acc.persisted : progress.importedCount;
  const rawConsolidated = acc ? acc.consolidated : 0;
  const overwrittenFromReplace =
    progress.mode === "replace"
      ? 0
      : Math.min(rawPersisted, Math.max(0, progress.replacedCount));

  const addedCount = Math.max(0, rawPersisted - overwrittenFromReplace);
  const overwrittenCount = overwrittenFromReplace + rawConsolidated;

  const explicitItems = progress.unimportedItems;
  let userSkippedCount: number;
  let failedCount: number;

  if (explicitItems) {
    userSkippedCount = explicitItems.filter(
      (it) => it.category === "user_skipped",
    ).length;
    const explicitFailed = explicitItems.filter(
      (it) => it.category === "failed",
    ).length;
    const unaccounted = Math.max(
      0,
      totalSource - (addedCount + overwrittenCount + userSkippedCount),
    );
    failedCount = Math.max(explicitFailed, unaccounted);
  } else {
    const rawSkipped = acc
      ? acc.excluded + acc.pendingCorrection
      : progress.skippedCount;
    const consentedMax =
      typeof progress.confirmedImportCount === "number"
        ? Math.max(0, totalSource - progress.confirmedImportCount)
        : rawSkipped;
    userSkippedCount = Math.min(rawSkipped, consentedMax);
    const shortfall = Math.max(
      0,
      totalSource - (addedCount + overwrittenCount + userSkippedCount),
    );
    failedCount = Math.max(acc?.failed ?? progress.failedCount ?? 0, shortfall);
  }

  const isSumBalanced =
    totalSource ===
    addedCount + overwrittenCount + userSkippedCount + failedCount;

  return {
    totalSource,
    addedCount,
    overwrittenCount,
    mergedSubCount: rawConsolidated,
    userSkippedCount,
    failedCount,
    isSumBalanced,
  };
}

function AccountingSummaryGrid({
  locale,
  buckets,
  totalSetQuestions,
  reconciliation,
}: {
  locale: Locale;
  buckets: FourBucketSummary;
  totalSetQuestions: number;
  reconciliation: ImportDbReconciliation | null | undefined;
}) {
  const vi = locale !== "en";
  const setTotal =
    reconciliation?.finalVisibleStudySetCount ?? totalSetQuestions;

  const cells = [
    {
      testId: "bucket-total-source",
      label: vi ? "Tổng số câu nguồn" : "Source Total",
      subLabel: vi ? "100% đối chiếu" : "100% accounted",
      value: buckets.totalSource,
      tone: "text-foreground",
    },
    {
      testId: "bucket-added-success",
      label: vi ? "Số câu thêm thành công" : "Added Successfully",
      subLabel: vi ? "Đã lưu mới vào bộ" : "Inserted new",
      value: buckets.addedCount,
      tone: "text-success-subtle-foreground",
    },
    {
      testId: "bucket-overwritten",
      label: vi ? "Số câu ghi đè" : "Overwritten / Merged",
      subLabel:
        buckets.mergedSubCount > 0
          ? vi
            ? `Gồm ${buckets.mergedSubCount} câu gộp`
            : `Incl. ${buckets.mergedSubCount} merged`
          : vi
            ? "Cập nhật câu cũ"
            : "Updated existing",
      value: buckets.overwrittenCount,
      tone: buckets.overwrittenCount > 0 ? "text-primary" : "text-muted-foreground",
    },
    {
      testId: "bucket-user-skipped",
      label: vi
        ? "Đồng ý bỏ qua"
        : "Skipped by User Choice",
      subLabel: vi
        ? "Người dùng đã chọn"
        : "Explicit user choice",
      value: buckets.userSkippedCount,
      tone:
        buckets.userSkippedCount > 0
          ? "text-warning-subtle-foreground"
          : "text-muted-foreground",
    },
    {
      testId: "bucket-failed",
      label: vi ? "Số câu thất bại" : "Failed",
      subLabel: vi ? "Chưa lưu thành công" : "Could not be saved",
      value: buckets.failedCount,
      tone:
        buckets.failedCount > 0 ? "text-destructive" : "text-muted-foreground",
    },
    {
      testId: "bucket-set-total",
      label: vi ? "Tổng trong học phần" : "Study Set Total",
      subLabel: vi ? "Sau khi đối soát" : "Verified DB count",
      value: setTotal,
      tone: "text-primary",
    },
  ];

  return (
    <div
      className="space-y-2 rounded-xl border border-border bg-muted/25 p-3"
      aria-label={
        vi
          ? "Bảng đối soát số lượng nhập"
          : "Import lossless accounting summary"
      }
    >
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {cells.map((cell) => (
          <div
            key={cell.testId}
            data-testid={cell.testId}
            className="rounded-lg border border-border/60 bg-background px-3 py-2"
          >
            <div className="text-[11px] font-medium text-muted-foreground">
              {cell.label}
            </div>
            <div
              className={cn(
                "mt-0.5 text-base font-semibold tabular-nums",
                cell.tone,
              )}
            >
              {cell.value.toLocaleString()}
            </div>
            <div className="mt-0.5 truncate text-[10px] text-muted-foreground">
              {cell.subLabel}
            </div>
          </div>
        ))}
      </div>
      <p className="text-[11px] text-muted-foreground tabular-nums">
        {vi
          ? `Đối soát 4 nhóm: ${buckets.totalSource.toLocaleString()} câu nguồn = ${buckets.addedCount.toLocaleString()} thêm thành công + ${buckets.overwrittenCount.toLocaleString()} ghi đè + ${buckets.userSkippedCount.toLocaleString()} đồng ý bỏ qua + ${buckets.failedCount.toLocaleString()} thất bại.`
          : `4-bucket check: ${buckets.totalSource.toLocaleString()} source = ${buckets.addedCount.toLocaleString()} added + ${buckets.overwrittenCount.toLocaleString()} overwritten + ${buckets.userSkippedCount.toLocaleString()} user-skipped + ${buckets.failedCount.toLocaleString()} failed.`}
      </p>
    </div>
  );
}

function formatDuplicateCollisionLine(
  item: UnimportedOccurrenceItem,
  locale: Locale,
): string | null {
  const vi = locale !== "en";
  if (typeof item.duplicateOfSourceIndex === "number") {
    const fileNote = item.duplicateOfFileName
      ? ` (${item.duplicateOfFileName})`
      : vi
        ? " trong file nguồn"
        : " in source file";
    const snippet = item.duplicateOfPromptSnippet?.trim()
      ? ` — "${item.duplicateOfPromptSnippet.trim()}"`
      : "";
    return vi
      ? `Trùng với Câu #${item.duplicateOfSourceIndex}${fileNote}${snippet}`
      : `Duplicate of Question #${item.duplicateOfSourceIndex}${fileNote}${snippet}`;
  }
  if (item.duplicateOfQuestionId || item.duplicateOfPromptSnippet) {
    const snippet = item.duplicateOfPromptSnippet?.trim()
      ? `: "${item.duplicateOfPromptSnippet.trim()}"`
      : "";
    return vi
      ? `Trùng với câu đã có trong học phần${snippet}`
      : `Matches existing question in study set${snippet}`;
  }
  return null;
}

function UnimportedQuestionsSection({
  locale,
  items,
  isCommitting,
  onEditOccurrence,
  onRetryOccurrence,
  onRetryAllFailed,
}: {
  locale: Locale;
  items: readonly UnimportedOccurrenceItem[];
  isCommitting: boolean;
  onEditOccurrence?: (occurrenceId: string) => void;
  onRetryOccurrence?: (occurrenceId: string) => void;
  onRetryAllFailed: () => void;
}) {
  const vi = locale !== "en";
  if (items.length === 0) return null;

  const failedItemsCount = items.filter((i) => i.category === "failed").length;

  return (
    <div
      data-testid="unimported-questions-list"
      className="space-y-3 rounded-xl border border-border bg-card p-3.5 sm:p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <h3 className="text-sm font-semibold text-foreground">
            {vi
              ? `Danh sách câu hỏi chưa nhập vào học phần (${items.length.toLocaleString()} câu)`
              : `Questions Not Imported Into Study Set (${items.length.toLocaleString()})`}
          </h3>
          <p className="text-xs text-muted-foreground">
            {vi
              ? "Hiển thị đầy đủ số thứ tự trong file nguồn, nội dung, nguyên nhân cụ thể và thao tác Sửa hoặc Nhập lại cho từng câu."
              : "Shows the exact source index, prompt, specific reason, and Edit or Retry Import actions for every unimported item."}
          </p>
        </div>

        {failedItemsCount > 1 && (
          <Button
            type="button"
            size="sm"
            disabled={isCommitting}
            onClick={onRetryAllFailed}
            className="min-h-[44px] sm:min-h-9"
          >
            <RefreshCw className="mr-1.5 size-3.5" aria-hidden="true" />
            <span>
              {vi
                ? `Nhập lại ${failedItemsCount.toLocaleString()} câu thất bại`
                : `Retry ${failedItemsCount.toLocaleString()} failed`}
            </span>
          </Button>
        )}
      </div>

      <ul className="max-h-[420px] space-y-2.5 overflow-y-auto pr-1">
        {items.map((item) => {
          const isFailed = item.category === "failed";
          const reasonText = getUnimportedReasonLabel(
            {
              reasonKind: item.reasonKind,
              errorCode: item.errorCode,
              reasonDetail: item.reasonDetail,
              isDuplicateSkipManual: item.isDuplicateSkipManual,
            },
            locale,
          );
          const duplicateLine = formatDuplicateCollisionLine(item, locale);

          return (
            <li
              key={item.occurrenceId}
              data-testid={`unimported-item-${item.occurrenceId}`}
              className={cn(
                "rounded-xl border p-3 text-xs transition-colors",
                isFailed
                  ? "border-destructive/35 bg-destructive-subtle/20"
                  : "border-border bg-background",
              )}
            >
              <div className="flex flex-col gap-2.5 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="secondary" className="font-semibold tabular-nums">
                      {vi ? `Câu #${item.sourceIndex}` : `Question #${item.sourceIndex}`}
                    </Badge>
                    {item.sourceFileName && (
                      <Badge
                        variant="outline"
                        className="max-w-[220px] truncate text-[11px] font-normal text-muted-foreground"
                      >
                        {item.sourceFileName}
                      </Badge>
                    )}
                    <Badge
                      variant={isFailed ? "destructive" : "warning"}
                      className="text-[11px]"
                    >
                      {isFailed
                        ? vi
                          ? "Thất bại"
                          : "Failed"
                        : vi
                          ? "Đồng ý bỏ qua"
                          : "Skipped by choice"}
                    </Badge>
                  </div>

                  <p className="break-words text-sm font-medium text-foreground">
                    {item.prompt ||
                      (vi ? "(Trống nội dung câu hỏi)" : "(Empty question prompt)")}
                  </p>

                  <p
                    className={cn(
                      "break-words text-xs",
                      isFailed ? "text-destructive" : "text-muted-foreground",
                    )}
                  >
                    <span className="font-medium text-foreground">
                      {vi ? "Nguyên nhân: " : "Reason: "}
                    </span>
                    {reasonText}
                  </p>

                  {duplicateLine && (
                    <p className="flex items-start gap-1.5 break-words text-xs text-warning-subtle-foreground">
                      <Copy
                        className="mt-0.5 size-3.5 shrink-0 text-warning"
                        aria-hidden="true"
                      />
                      <span>{duplicateLine}</span>
                    </p>
                  )}
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2 sm:self-center">
                  {onEditOccurrence && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isCommitting}
                      onClick={() => onEditOccurrence(item.occurrenceId)}
                      className="min-h-[44px] px-3 text-xs sm:min-h-9"
                    >
                      <Edit3 className="mr-1.5 size-3.5" aria-hidden="true" />
                      <span>{vi ? "Sửa" : "Edit"}</span>
                    </Button>
                  )}
                  {onRetryOccurrence && (
                    <Button
                      type="button"
                      variant={isFailed ? "default" : "secondary"}
                      size="sm"
                      disabled={
                        isCommitting || Boolean(item.hasBlockingValidationError)
                      }
                      title={
                        item.hasBlockingValidationError
                          ? vi
                            ? "Câu hỏi còn lỗi định dạng / thiếu đáp án — bấm Sửa trước khi nhập lại"
                            : "Question still has validation errors — click Edit first"
                          : undefined
                      }
                      onClick={() => onRetryOccurrence(item.occurrenceId)}
                      className="min-h-[44px] px-3 text-xs sm:min-h-9"
                    >
                      <RefreshCw className="mr-1.5 size-3.5" aria-hidden="true" />
                      <span>{vi ? "Nhập lại" : "Retry Import"}</span>
                    </Button>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function StepCommit({
  locale,
  studySetId,
  studySetTitle,
  progress,
  onBack,
  onBackToFixRemaining,
  onRetryCommit,
  onEditOccurrence,
  onRetryOccurrence,
  onImportAnother,
  headingRef,
}: StepCommitProps) {
  const vi = locale !== "en";
  const percent =
    progress.totalChunks > 0
      ? Math.round((progress.completedChunks / progress.totalChunks) * 100)
      : progress.status === "completed"
        ? 100
        : 0;

  const accounting = progress.accounting ?? null;
  const reconciliation = progress.reconciliation ?? null;
  const buckets = computeFourBucketSummary(progress);

  const fallbackUnimportedFromFailed: UnimportedOccurrenceItem[] =
    progress.unimportedItems ??
    (progress.failedOccurrences ?? []).map((item) => ({
      occurrenceId: item.occurrenceId,
      tempId: item.occurrenceId,
      sourceIndex:
        typeof item.occurrenceIndex === "number" ? item.occurrenceIndex + 1 : 1,
      prompt: getImportErrorCodeLabel(item.code, locale),
      category: "failed" as const,
      reasonKind: "db_write_error" as const,
      errorCode: item.code,
      reasonDetail: item.message,
    }));

  const pendingCorrectionCount =
    progress.pendingCorrectionCount ?? accounting?.pendingCorrection ?? 0;

  const accountingBalanced =
    buckets.isSumBalanced &&
    (accounting
      ? accounting.detected ===
        accounting.persisted +
          accounting.excluded +
          accounting.consolidated +
          accounting.pendingCorrection +
          accounting.failed
      : true);

  const hasReconciliationDiscrepancy = Boolean(
    reconciliation &&
      (!reconciliation.isReconciled ||
        reconciliation.isBalanced === false ||
        !reconciliation.countTriggerSynced ||
        reconciliation.actualCommittedNewRecords <
          reconciliation.expectedNewRecords),
  );

  const persistedOrUpdatedTotal = buckets.addedCount + buckets.overwrittenCount;
  const hasConfirmedCountMismatch =
    typeof progress.confirmedImportCount === "number" &&
    persistedOrUpdatedTotal !== progress.confirmedImportCount;

  const hasFailedOrPendingAttention =
    buckets.failedCount > 0 ||
    (progress.failedCount ?? 0) > 0 ||
    pendingCorrectionCount > 0 ||
    hasConfirmedCountMismatch;

  const isPartialOrIssueCompleted =
    progress.status === "partial_failure" ||
    (progress.status === "completed" &&
      (hasReconciliationDiscrepancy ||
        !accountingBalanced ||
        hasFailedOrPendingAttention));

  const fixAction = onBackToFixRemaining ?? onBack;
  const isCommittingNow = progress.status === "committing";

  return (
    <Card>
      <CardHeader className="p-4 pb-3 sm:p-6 sm:pb-4">
        <CardTitle>
          <h2
            ref={headingRef}
            data-import-step="3"
            tabIndex={-1}
            className="rounded-sm text-base font-semibold text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:text-lg"
          >
            {progress.status === "completed" && !isPartialOrIssueCompleted
              ? vi
                ? "Hoàn tất nhập câu hỏi"
                : "Import Complete"
              : progress.status === "partial_failure" || isPartialOrIssueCompleted
                ? vi
                  ? "Đã lưu một phần — Cần kiểm tra lại"
                  : "Import Finished With Attention Required"
                : progress.status === "error"
                  ? vi
                    ? "Quá trình lưu gặp sự cố"
                    : "Import Interrupted"
                  : vi
                    ? "Đang lưu câu hỏi vào học phần…"
                    : "Saving Questions…"}
          </h2>
        </CardTitle>
        <CardDescription className="truncate text-sm">
          {vi ? `Học phần: ${studySetTitle}` : `Study set: ${studySetTitle}`}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5 p-4 pt-0 sm:p-6 sm:pt-0">
        {(progress.status === "committing" || progress.status === "idle") && (
          <div className="space-y-4 py-3" aria-live="polite">
            <div className="flex items-center justify-between gap-2 text-sm">
              <span className="inline-flex min-w-0 items-center gap-2 font-medium text-foreground">
                <Loader2
                  className="size-4 shrink-0 animate-spin text-primary"
                  aria-hidden="true"
                />
                <span className="truncate">
                  {progress.totalChunks > 1
                    ? vi
                      ? `Đang lưu lô ${Math.min(progress.completedChunks + 1, progress.totalChunks)} / ${progress.totalChunks}…`
                      : `Saving batch ${Math.min(progress.completedChunks + 1, progress.totalChunks)} of ${progress.totalChunks}…`
                    : vi
                      ? "Đang lưu câu hỏi vào học phần của bạn…"
                      : "Saving questions to your study set…"}
                </span>
              </span>
              <span className="shrink-0 font-semibold text-primary tabular-nums">
                {percent}%
              </span>
            </div>
            <Progress value={percent} />
            <p className="text-xs text-muted-foreground tabular-nums">
              {vi
                ? `Đã thêm ${buckets.addedCount.toLocaleString()} câu${
                    buckets.overwrittenCount > 0
                      ? `, ghi đè ${buckets.overwrittenCount.toLocaleString()} câu`
                      : ""
                  }${
                    buckets.userSkippedCount > 0
                      ? `, bỏ qua theo lựa chọn ${buckets.userSkippedCount.toLocaleString()} câu`
                      : ""
                  }`
                : `${buckets.addedCount.toLocaleString()} added${
                    buckets.overwrittenCount > 0
                      ? `, ${buckets.overwrittenCount.toLocaleString()} overwritten`
                      : ""
                  }${
                    buckets.userSkippedCount > 0
                      ? `, ${buckets.userSkippedCount.toLocaleString()} skipped by choice`
                      : ""
                  }`}
            </p>
          </div>
        )}

        {(progress.status === "error" ||
          progress.status === "partial_failure") && (
          <div className="space-y-4">
            <div
              role="alert"
              className={cn(
                "flex items-start gap-2.5 rounded-lg border p-3.5 text-sm",
                progress.status === "partial_failure"
                  ? "border-warning/40 bg-warning-subtle/40 text-warning-subtle-foreground"
                  : "border-destructive/30 bg-destructive/10 text-destructive",
              )}
            >
              <AlertCircle
                className="mt-0.5 size-4 shrink-0"
                aria-hidden="true"
              />
              <div className="min-w-0 space-y-1">
                <p className="break-words font-medium">
                  {progress.errorMessage ??
                    (vi
                      ? "Một số câu hỏi chưa thể lưu hoàn tất."
                      : "Some questions could not be committed yet.")}
                </p>
                {(buckets.addedCount > 0 ||
                  buckets.overwrittenCount > 0 ||
                  progress.completedChunks > 0) && (
                  <p className="text-xs text-foreground/85 tabular-nums">
                    {vi
                      ? `Tiến trình đã giữ an toàn: xong ${progress.completedChunks}/${Math.max(1, progress.totalChunks)} lô, đã thêm ${buckets.addedCount.toLocaleString()} câu${
                          buckets.overwrittenCount > 0
                            ? `, ghi đè ${buckets.overwrittenCount.toLocaleString()} câu`
                            : ""
                        }${
                          progress.totalSetQuestions > 0
                            ? `. Học phần hiện có ${progress.totalSetQuestions.toLocaleString()} câu.`
                            : "."
                        }`
                      : `Preserved progress: ${progress.completedChunks}/${Math.max(1, progress.totalChunks)} batch(es) completed, ${buckets.addedCount.toLocaleString()} added${
                          buckets.overwrittenCount > 0
                            ? `, ${buckets.overwrittenCount.toLocaleString()} overwritten`
                            : ""
                        }${
                          progress.totalSetQuestions > 0
                            ? `. Study set currently shows ${progress.totalSetQuestions.toLocaleString()} question(s).`
                            : "."
                        }`}
                  </p>
                )}
              </div>
            </div>

            <AccountingSummaryGrid
              locale={locale}
              buckets={buckets}
              totalSetQuestions={progress.totalSetQuestions}
              reconciliation={reconciliation}
            />

            <UnimportedQuestionsSection
              locale={locale}
              items={fallbackUnimportedFromFailed}
              isCommitting={isCommittingNow}
              onEditOccurrence={onEditOccurrence}
              onRetryOccurrence={onRetryOccurrence}
              onRetryAllFailed={onRetryCommit}
            />

            <div className="flex flex-col-reverse gap-2.5 sm:flex-row sm:items-center sm:justify-between">
              <Button
                type="button"
                variant="outline"
                className="min-h-[44px] w-full sm:w-auto"
                onClick={fixAction}
              >
                <ArrowLeft className="mr-2 size-4" aria-hidden="true" />
                {vi ? "Quay lại xem trước & sửa" : "Back to Preview & Fix"}
              </Button>
              <Button
                type="button"
                className="min-h-[44px] w-full sm:w-auto"
                onClick={onRetryCommit}
              >
                <RefreshCw className="mr-2 size-4" aria-hidden="true" />
                {vi ? "Thử nhập lại" : "Retry Import"}
              </Button>
            </div>
          </div>
        )}

        {progress.status === "completed" && (
          <div className="space-y-5 py-1" aria-live="polite">
            {hasReconciliationDiscrepancy ||
            !accountingBalanced ||
            hasConfirmedCountMismatch ? (
              <div
                role="alert"
                className="flex items-start gap-3 rounded-xl border border-destructive/40 bg-destructive/10 p-4 sm:p-5"
              >
                <AlertTriangle
                  className="mt-0.5 size-6 shrink-0 text-destructive"
                  aria-hidden="true"
                />
                <div className="min-w-0 space-y-1.5">
                  <h3 className="text-base font-semibold text-destructive">
                    {vi
                      ? "Cảnh báo lệch đối soát số lượng nhập"
                      : "Import Count Reconciliation Mismatch"}
                  </h3>
                  <p className="text-sm text-foreground">
                    {hasConfirmedCountMismatch
                      ? vi
                        ? `Bạn đã xác nhận nhập ${progress.confirmedImportCount?.toLocaleString()} câu hỏi, nhưng hệ thống mới ghi nhận ${persistedOrUpdatedTotal.toLocaleString()} câu lưu thành công. Vui lòng kiểm tra danh sách bên dưới để nhập lại hoặc chỉnh sửa.`
                        : `You confirmed ${progress.confirmedImportCount?.toLocaleString()} question(s) for import, but only ${persistedOrUpdatedTotal.toLocaleString()} were saved. Inspect the unimported items below to edit or retry.`
                      : vi
                        ? `Kỳ vọng lưu ${reconciliation?.expectedNewRecords.toLocaleString() ?? buckets.addedCount.toLocaleString()} câu mới, đã ghi nhận ${reconciliation?.actualCommittedNewRecords.toLocaleString() ?? buckets.addedCount.toLocaleString()} câu, số câu hiển thị của học phần là ${(reconciliation?.finalVisibleStudySetCount ?? progress.totalSetQuestions).toLocaleString()} (bản ghi DB: ${(reconciliation?.dbQuestionCount ?? progress.totalSetQuestions).toLocaleString()}).`
                        : `Expected ${reconciliation?.expectedNewRecords.toLocaleString() ?? buckets.addedCount.toLocaleString()} new record(s), committed ${reconciliation?.actualCommittedNewRecords.toLocaleString() ?? buckets.addedCount.toLocaleString()}, visible study set count is ${(reconciliation?.finalVisibleStudySetCount ?? progress.totalSetQuestions).toLocaleString()} (DB rows: ${(reconciliation?.dbQuestionCount ?? progress.totalSetQuestions).toLocaleString()}).`}
                  </p>
                  <div className="flex flex-wrap gap-2 pt-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="min-h-[44px] sm:min-h-[40px]"
                      onClick={fixAction}
                    >
                      <ArrowLeft className="mr-1.5 size-4" aria-hidden="true" />
                      {vi ? "Kiểm tra lại câu hỏi" : "Inspect Questions"}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      className="min-h-[44px] sm:min-h-[40px]"
                      onClick={onRetryCommit}
                    >
                      <RefreshCw className="mr-1.5 size-4" aria-hidden="true" />
                      {vi ? "Thử nhập lại" : "Retry Import"}
                    </Button>
                  </div>
                </div>
              </div>
            ) : hasFailedOrPendingAttention ? (
              <div
                role="alert"
                className="flex items-start gap-3 rounded-xl border border-warning/40 bg-warning-subtle/40 p-4 sm:p-5"
              >
                <AlertTriangle
                  className="mt-0.5 size-6 shrink-0 text-warning-subtle-foreground"
                  aria-hidden="true"
                />
                <div className="min-w-0 space-y-2">
                  <h3 className="text-base font-semibold text-foreground">
                    {vi
                      ? "Đã lưu các câu hợp lệ — Còn câu hỏi chưa được nhập"
                      : "Partial Import Saved — Unimported Questions Remaining"}
                  </h3>
                  <p className="text-sm text-muted-foreground">
                    {vi
                      ? `Đã lưu ${buckets.addedCount.toLocaleString()} câu hỏi${
                          buckets.overwrittenCount > 0
                            ? `, ghi đè ${buckets.overwrittenCount.toLocaleString()} câu`
                            : ""
                        }. Còn ${pendingCorrectionCount.toLocaleString()} câu chờ sửa lỗi và ${buckets.failedCount.toLocaleString()} câu thất bại — xem chi tiết bên dưới.`
                      : `Saved ${buckets.addedCount.toLocaleString()} question(s)${
                          buckets.overwrittenCount > 0
                            ? `, overwritten ${buckets.overwrittenCount.toLocaleString()}`
                            : ""
                        }. ${pendingCorrectionCount.toLocaleString()} waiting for fix and ${buckets.failedCount.toLocaleString()} failed — review details below.`}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      className="min-h-[44px] sm:min-h-[40px]"
                      onClick={fixAction}
                    >
                      <ArrowLeft className="mr-1.5 size-4" aria-hidden="true" />
                      {vi
                        ? "Quay lại sửa & nhập tiếp các câu còn lại"
                        : "Fix & Import Remaining Questions"}
                    </Button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="flex items-start gap-3 rounded-xl border border-success/30 bg-success-subtle p-4 sm:p-5">
                <CheckCircle2
                  className="mt-0.5 size-6 shrink-0 text-success-subtle-foreground"
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <h3 className="text-base font-semibold text-foreground">
                    {vi
                      ? "Nhập & đối soát dữ liệu hoàn tất!"
                      : "Import completed & reconciled!"}
                  </h3>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {vi
                      ? `Đã nhập thành công ${buckets.addedCount.toLocaleString()} câu hỏi mới${
                          buckets.overwrittenCount > 0 ||
                          buckets.userSkippedCount > 0
                            ? ` (${buckets.overwrittenCount.toLocaleString()} ghi đè, ${buckets.userSkippedCount.toLocaleString()} đồng ý bỏ qua)`
                            : ""
                        }. Tổng số câu đã xác thực trong học phần: ${(reconciliation?.finalVisibleStudySetCount ?? progress.totalSetQuestions).toLocaleString()} câu.`
                      : `Import completed: added ${buckets.addedCount.toLocaleString()} new question(s)${
                          buckets.overwrittenCount > 0 ||
                          buckets.userSkippedCount > 0
                            ? ` (${buckets.overwrittenCount.toLocaleString()} overwritten, ${buckets.userSkippedCount.toLocaleString()} skipped by choice)`
                            : ""
                        }. Verified study set total: ${(reconciliation?.finalVisibleStudySetCount ?? progress.totalSetQuestions).toLocaleString()} question(s).`}
                  </p>
                </div>
              </div>
            )}

            <AccountingSummaryGrid
              locale={locale}
              buckets={buckets}
              totalSetQuestions={progress.totalSetQuestions}
              reconciliation={reconciliation}
            />

            {(buckets.userSkippedCount > 0 ||
              buckets.failedCount > 0 ||
              fallbackUnimportedFromFailed.length > 0) && (
              <UnimportedQuestionsSection
                locale={locale}
                items={fallbackUnimportedFromFailed}
                isCommitting={isCommittingNow}
                onEditOccurrence={onEditOccurrence}
                onRetryOccurrence={onRetryOccurrence}
                onRetryAllFailed={onRetryCommit}
              />
            )}

            {/* Primary 1-Tap Study & Edit CTAs + Secondary Actions */}
            <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center">
              <Button
                asChild
                size="lg"
                className="min-h-[44px] w-full sm:w-auto"
              >
                <Link href={`/sets/${studySetId}/practice`}>
                  <Play className="mr-2 size-4" aria-hidden="true" />
                  {vi ? "Học ngay" : "Start Studying"}
                </Link>
              </Button>
              <Button
                asChild
                variant="secondary"
                size="lg"
                className="min-h-[44px] w-full sm:w-auto"
              >
                <Link href={`/sets/${studySetId}/edit`}>
                  <Edit3 className="mr-2 size-4" aria-hidden="true" />
                  {vi ? "Xem và chỉnh sửa câu hỏi" : "Review & Edit Questions"}
                </Link>
              </Button>
              <Button
                asChild
                variant="outline"
                size="lg"
                className="min-h-[44px] w-full sm:w-auto"
              >
                <Link href={`/sets/${studySetId}/flashcards`}>
                  <Layers className="mr-2 size-4" aria-hidden="true" />
                  Flashcards
                </Link>
              </Button>
              <Button
                asChild
                variant="outline"
                size="lg"
                className="min-h-[44px] w-full sm:w-auto"
              >
                <Link href={`/sets/${studySetId}/test`}>
                  <ClipboardCheck className="mr-2 size-4" aria-hidden="true" />
                  {vi ? "Thi thử" : "Mock Exam"}
                </Link>
              </Button>
              <Button
                asChild
                variant="outline"
                size="lg"
                className="min-h-[44px] w-full sm:w-auto"
              >
                <Link href={`/sets/${studySetId}`}>
                  <BookOpen className="mr-2 size-4" aria-hidden="true" />
                  {vi ? "Xem học phần" : "View Study Set"}
                </Link>
              </Button>
            </div>

            <div className="border-t border-border pt-3">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="min-h-[44px] text-muted-foreground hover:text-foreground sm:min-h-[40px]"
                onClick={onImportAnother}
              >
                <PlusCircle className="mr-1.5 size-4" aria-hidden="true" />
                {vi ? "Nhập thêm tệp khác" : "Import more files"}
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
