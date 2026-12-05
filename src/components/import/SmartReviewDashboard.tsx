"use client";

import * as React from "react";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  CheckSquare,
  Copy,
  EyeOff,
  FileImage,
  FileText,
  Filter,
  GitMerge,
  HelpCircle,
  Image as ImageIcon,
  Images,
  Layers,
  Search,
  Square,
  Trash2,
  X,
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
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import type { Locale } from "@/types/domain";
import type { SmartReviewCounts, SmartReviewFilterKey } from "@/types/import";
import { getSmartReviewFilterMeta } from "./import-copy";

export interface SmartReviewDashboardProps {
  locale: Locale;
  counts: SmartReviewCounts;
  activeFilters: ReadonlySet<SmartReviewFilterKey>;
  onToggleFilter: (key: SmartReviewFilterKey) => void;
  onClearFilters: () => void;
  sourceFile: string;
  onSourceFileChange: (fileName: string) => void;
  searchQuery: string;
  onSearchQueryChange: (query: string) => void;
  filteredCount: number;
  selectedTempIds: ReadonlySet<string>;
  onSelectAllFiltered: () => void;
  onDeselectFiltered: () => void;
  onSelectValidOnly: () => void;
  onIncludeSelected?: () => void;
  onExcludeSelected?: () => void;
  onDeleteSelected: () => void;
  allowEdit?: boolean;
}

interface FilterCardSpec {
  key: SmartReviewFilterKey;
  count: number;
  tone: "neutral" | "success" | "primary" | "warning" | "destructive";
  icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
}

export function SmartReviewDashboard({
  locale,
  counts,
  activeFilters,
  onToggleFilter,
  onClearFilters,
  sourceFile,
  onSourceFileChange,
  searchQuery,
  onSearchQueryChange,
  filteredCount,
  selectedTempIds,
  onSelectAllFiltered,
  onDeselectFiltered,
  onSelectValidOnly,
  onIncludeSelected,
  onExcludeSelected,
  onDeleteSelected,
  allowEdit = true,
}: SmartReviewDashboardProps) {
  const vi = locale !== "en";
  const [showEmptyFilters, setShowEmptyFilters] = React.useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = React.useState(false);

  const cards: FilterCardSpec[] = [
    {
      key: "all",
      count: counts.total,
      tone: "neutral",
      icon: Layers,
    },
    {
      key: "ready",
      count: counts.ready,
      tone: "success",
      icon: CheckCircle2,
    },
    {
      key: "has_images",
      count: counts.hasImages,
      tone: "primary",
      icon: ImageIcon,
    },
    {
      key: "has_option_images",
      count: counts.hasOptionImages,
      tone: "primary",
      icon: Images,
    },
    {
      key: "has_explanation_images",
      count: counts.hasExplanationImages,
      tone: "primary",
      icon: FileImage,
    },
    {
      key: "media_issues",
      count: counts.mediaIssues,
      tone: counts.mediaIssues > 0 ? "warning" : "neutral",
      icon: AlertTriangle,
    },
    {
      key: "duplicates",
      count: counts.duplicates,
      tone: counts.duplicates > 0 ? "warning" : "neutral",
      icon: Copy,
    },
    {
      key: "missing_answer",
      count: counts.missingAnswer,
      tone: counts.missingAnswer > 0 ? "destructive" : "neutral",
      icon: HelpCircle,
    },
    {
      key: "format_errors",
      count: counts.formatErrors,
      tone: counts.formatErrors > 0 ? "destructive" : "neutral",
      icon: AlertCircle,
    },
  ];

  const sourceFileEntries = React.useMemo(
    () => Object.entries(counts.bySourceFile),
    [counts.bySourceFile],
  );

  const hasAnyActiveFilter =
    activeFilters.size > 0 ||
    sourceFile !== "all" ||
    searchQuery.trim().length > 0;

  const isAllActive = activeFilters.size === 0 || activeFilters.has("all");

  return (
    <div className="w-full min-w-0 space-y-3 rounded-xl border border-border bg-card p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold tracking-tight">{vi ? "Rà soát câu hỏi" : "Review questions"}</h3>
        {cards.some((card) => card.count === 0) && (
          <Button size="sm" variant="ghost" type="button" className="sm:hidden" aria-expanded={showEmptyFilters} aria-controls="review-categories" onClick={() => setShowEmptyFilters((show) => !show)}>
            {showEmptyFilters ? (vi ? "Ẩn mục trống" : "Hide empty") : (vi ? "Hiện mục trống" : "Show empty")}
          </Button>
        )}
      </div>
      <div
        id="review-categories"
        role="group"
        aria-label={
          vi
            ? "Bảng phân loại và lọc thông minh"
            : "Smart Review statistics and filters"
        }
        className="grid grid-cols-2 gap-1 sm:grid-cols-3 xl:grid-cols-1"
      >
        {cards.map((card) => {
          const meta = getSmartReviewFilterMeta(card.key, locale);
          const Icon = card.icon;
          const isActive =
            card.key === "all" ? isAllActive : activeFilters.has(card.key);

          return (
            <button
              key={card.key}
              type="button"
              aria-pressed={isActive}
              onClick={() => onToggleFilter(card.key)}
              className={cn(
                "flex min-h-11 min-w-0 items-center gap-2 rounded-md border border-transparent px-2 text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                !showEmptyFilters && card.count === 0 && !isActive && "max-sm:hidden",
                isActive ? "border-primary/40 bg-primary-subtle font-semibold text-primary-subtle-foreground" : "text-foreground hover:bg-secondary",
              )}
            >
              <Icon className={cn("size-4 shrink-0", card.tone === "warning" && "text-warning", card.tone === "destructive" && "text-destructive", card.tone === "success" && "text-success")} aria-hidden={true} />
              <span className="min-w-0 flex-1">{meta.label}</span>
              <span className="font-semibold tabular-nums">{card.count.toLocaleString()}</span>
            </button>
          );
        })}
      </div>

      {/* Decision Status & Duplicate Type Breakdown (kept outside #review-categories) */}
      {(counts.excludedCount > 0 ||
        counts.mergedCount > 0 ||
        counts.pendingCorrectionCount > 0 ||
        counts.duplicates > 0) && (
        <div className="space-y-1.5 border-t border-border/60 pt-2 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="outline" className="gap-1 font-normal tabular-nums">
              <CheckCircle2 className="size-3 text-success" aria-hidden="true" />
              <span>
                {vi
                  ? `Giữ nhập: ${counts.keptCount.toLocaleString()}`
                  : `Keep: ${counts.keptCount.toLocaleString()}`}
              </span>
            </Badge>
            {(counts.excludedCount > 0 || activeFilters.has("excluded")) && (
              <button
                type="button"
                aria-pressed={activeFilters.has("excluded")}
                onClick={() => onToggleFilter("excluded")}
                className={cn(
                  "inline-flex min-h-[44px] items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-[32px]",
                  activeFilters.has("excluded")
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border bg-muted/40 text-muted-foreground hover:bg-muted",
                )}
              >
                <EyeOff className="size-3" aria-hidden="true" />
                <span className="tabular-nums">
                  {vi
                    ? `Đã loại trừ: ${counts.excludedCount.toLocaleString()}`
                    : `Excluded: ${counts.excludedCount.toLocaleString()}`}
                </span>
              </button>
            )}
            {(counts.mergedCount > 0 || activeFilters.has("merged")) && (
              <button
                type="button"
                aria-pressed={activeFilters.has("merged")}
                onClick={() => onToggleFilter("merged")}
                className={cn(
                  "inline-flex min-h-[44px] items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-[32px]",
                  activeFilters.has("merged")
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border bg-muted/40 text-muted-foreground hover:bg-muted",
                )}
              >
                <GitMerge className="size-3" aria-hidden="true" />
                <span className="tabular-nums">
                  {vi
                    ? `Đã gộp: ${counts.mergedCount.toLocaleString()}`
                    : `Merged: ${counts.mergedCount.toLocaleString()}`}
                </span>
              </button>
            )}
            {counts.pendingCorrectionCount > 0 && (
              <Badge
                variant="outline"
                className="border-warning/50 bg-warning-subtle/40 text-warning-subtle-foreground tabular-nums"
              >
                {vi
                  ? `Chờ sửa lỗi: ${counts.pendingCorrectionCount.toLocaleString()}`
                  : `Pending fix: ${counts.pendingCorrectionCount.toLocaleString()}`}
              </Badge>
            )}
          </div>

          {counts.duplicates > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
              <span>{vi ? "Chi tiết trùng lặp:" : "Duplicate breakdown:"}</span>
              <button
                type="button"
                aria-pressed={activeFilters.has("exact_duplicates")}
                onClick={() => onToggleFilter("exact_duplicates")}
                className={cn(
                  "inline-flex min-h-[44px] items-center gap-1 rounded-md border px-2 py-0.5 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-[28px]",
                  activeFilters.has("exact_duplicates")
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border bg-background text-foreground hover:bg-muted",
                )}
              >
                <span className="tabular-nums">
                  {vi
                    ? `Trùng hoàn toàn: ${counts.exactDuplicates.toLocaleString()}`
                    : `Exact: ${counts.exactDuplicates.toLocaleString()}`}
                </span>
              </button>
              {counts.nearDuplicates + counts.sameTextDifferentImage > 0 && (
                <Badge variant="outline" className="text-[11px] font-normal tabular-nums">
                  {vi
                    ? `Tương tự: ${(counts.nearDuplicates + counts.sameTextDifferentImage).toLocaleString()}`
                    : `Similar: ${(counts.nearDuplicates + counts.sameTextDifferentImage).toLocaleString()}`}
                </Badge>
              )}
              {counts.existingBankDuplicates > 0 && (
                <Badge variant="outline" className="text-[11px] font-normal tabular-nums">
                  {vi
                    ? `Trùng bộ cũ: ${counts.existingBankDuplicates.toLocaleString()}`
                    : `Existing bank: ${counts.existingBankDuplicates.toLocaleString()}`}
                </Badge>
              )}
            </div>
          )}
        </div>
      )}

      {/* Source File Filter + Search Row */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between xl:flex-col xl:items-stretch">
        <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center xl:flex-col xl:items-stretch">
          <div className="relative min-w-0 flex-1 sm:max-w-xs">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              type="search"
              value={searchQuery}
              onChange={(e) => onSearchQueryChange(e.target.value)}
              placeholder={
                vi
                  ? "Tìm câu hỏi, đáp án hoặc #số…"
                  : "Search questions, options, or #num…"
              }
              aria-label={
                vi ? "Tìm câu hỏi đã phân tích" : "Search parsed questions"
              }
              className="min-h-[44px] pl-9 pr-9 sm:min-h-9"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchQueryChange("")}
                aria-label={vi ? "Xóa từ khóa tìm kiếm" : "Clear search"}
                className="absolute top-1/2 right-1.5 flex size-8 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          {sourceFileEntries.length > 0 && (
            <div className="min-w-0 sm:w-64 xl:w-full">
              <Select value={sourceFile} onValueChange={onSourceFileChange}>
                <SelectTrigger
                  aria-label={vi ? "Lọc theo tệp nguồn" : "Filter by source file"}
                  className="min-h-[44px] w-full min-w-0 sm:min-h-9"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <FileText
                      className="size-3.5 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <SelectValue />
                  </div>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">
                    {vi
                      ? `Tất cả tệp nguồn (${counts.total.toLocaleString()})`
                      : `All source files (${counts.total.toLocaleString()})`}
                  </SelectItem>
                  {sourceFileEntries.map(([name, fileCount]) => (
                    <SelectItem key={name} value={name}>
                      {name} ({fileCount.toLocaleString()})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>

        {hasAnyActiveFilter && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClearFilters}
            className="min-h-[44px] shrink-0 self-start text-xs sm:min-h-9 sm:self-center"
          >
            <X className="mr-1.5 size-3.5" aria-hidden="true" />
            <span>{vi ? "Xóa bộ lọc" : "Clear filters"}</span>
          </Button>
        )}
      </div>

      {/* Active Filter Chips */}
      {hasAnyActiveFilter && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="inline-flex items-center gap-1 text-muted-foreground">
            <Filter className="size-3" aria-hidden="true" />
            <span>{vi ? "Đang lọc:" : "Active filters:"}</span>
          </span>
          {Array.from(activeFilters)
            .filter((key) => key !== "all")
            .map((key) => {
              const meta = getSmartReviewFilterMeta(key, locale);
              return (
                <Badge key={key} variant="secondary" className="gap-1 pr-1">
                  <span>{meta.shortLabel}</span>
                  <button
                    type="button"
                    onClick={() => onToggleFilter(key)}
                    aria-label={
                      vi
                        ? `Bỏ lọc ${meta.label}`
                        : `Remove filter ${meta.label}`
                    }
                    className="rounded-full p-0.5 hover:bg-background/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <X className="size-3" aria-hidden="true" />
                  </button>
                </Badge>
              );
            })}
          {sourceFile !== "all" && (
            <Badge variant="outline" className="max-w-[220px] gap-1 pr-1">
              <span className="truncate">{sourceFile}</span>
              <button
                type="button"
                onClick={() => onSourceFileChange("all")}
                aria-label={vi ? "Bỏ lọc tệp nguồn" : "Clear source file filter"}
                className="rounded-full p-0.5 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            </Badge>
          )}
          {searchQuery.trim() && (
            <Badge variant="outline" className="max-w-[200px] gap-1 pr-1">
              <span className="truncate">
                {vi ? `Từ khóa: "${searchQuery.trim()}"` : `Query: "${searchQuery.trim()}"`}
              </span>
              <button
                type="button"
                onClick={() => onSearchQueryChange("")}
                aria-label={vi ? "Xóa từ khóa" : "Clear query"}
                className="rounded-full p-0.5 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            </Badge>
          )}
        </div>
      )}

      {/* Bulk Selection Toolbar */}
      {allowEdit && counts.total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs">
          <span className="font-medium text-muted-foreground tabular-nums">
            {vi
              ? `Hiển thị ${filteredCount.toLocaleString()} / ${counts.total.toLocaleString()} câu · Đã tick ${selectedTempIds.size.toLocaleString()} · Sẽ giữ ${(counts.keptCount + counts.mergedCount).toLocaleString()}`
              : `Showing ${filteredCount.toLocaleString()} of ${counts.total.toLocaleString()} · ${selectedTempIds.size.toLocaleString()} checked · ${(counts.keptCount + counts.mergedCount).toLocaleString()} included`}
          </span>

          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={filteredCount === 0}
              onClick={onSelectAllFiltered}
              className="min-h-[44px] px-2.5 text-xs sm:min-h-8"
            >
              <CheckSquare className="mr-1.5 size-3.5" aria-hidden="true" />
              <span>
                {vi ? "Chọn tất cả đang lọc" : "Select all filtered"}
              </span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={selectedTempIds.size === 0}
              onClick={onDeselectFiltered}
              className="min-h-[44px] px-2.5 text-xs sm:min-h-8"
            >
              <Square className="mr-1.5 size-3.5" aria-hidden="true" />
              <span>{vi ? "Bỏ chọn đang lọc" : "Deselect filtered"}</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={counts.ready === 0}
              onClick={onSelectValidOnly}
              className="min-h-[44px] px-2.5 text-xs sm:min-h-8"
            >
              <CheckCircle2 className="mr-1.5 size-3.5 text-success" aria-hidden="true" />
              <span>{vi ? "Chỉ chọn câu hợp lệ" : "Select valid only"}</span>
            </Button>
            {onIncludeSelected && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={selectedTempIds.size === 0}
                onClick={onIncludeSelected}
                className="min-h-[44px] px-2.5 text-xs sm:min-h-8"
              >
                <Check className="mr-1.5 size-3.5 text-success" aria-hidden="true" />
                <span>
                  {vi
                    ? `Giữ đã chọn (${selectedTempIds.size})`
                    : `Keep checked (${selectedTempIds.size})`}
                </span>
              </Button>
            )}
            {onExcludeSelected && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={selectedTempIds.size === 0}
                onClick={onExcludeSelected}
                className="min-h-[44px] px-2.5 text-xs sm:min-h-8"
              >
                <EyeOff className="mr-1.5 size-3.5" aria-hidden="true" />
                <span>
                  {vi
                    ? `Loại trừ đã chọn (${selectedTempIds.size})`
                    : `Exclude checked (${selectedTempIds.size})`}
                </span>
              </Button>
            )}
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={selectedTempIds.size === 0}
              onClick={() => setDeleteDialogOpen(true)}
              className="min-h-[44px] px-2.5 text-xs sm:min-h-8"
            >
              <Trash2 className="mr-1.5 size-3.5" aria-hidden="true" />
              <span>
                {vi
                  ? `Xóa đã chọn (${selectedTempIds.size})`
                  : `Delete selected (${selectedTempIds.size})`}
              </span>
            </Button>
          </div>
        </div>
      )}

      {/* Bulk Delete Confirmation Dialog */}
      <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {vi
                ? `Xóa ${selectedTempIds.size.toLocaleString()} câu hỏi khỏi danh sách nhập?`
                : `Remove ${selectedTempIds.size.toLocaleString()} selected question(s)?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {vi
                ? "Các câu hỏi đã chọn sẽ bị xóa khỏi bản xem trước đợt nhập này. Bạn vẫn có thể phân tích lại tệp nếu cần."
                : "Selected questions will be removed from this import preview batch. You can re-parse the source files later if needed."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>
              {vi ? "Hủy bỏ" : "Cancel"}
            </AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: "destructive" })}
              onClick={() => {
                setDeleteDialogOpen(false);
                onDeleteSelected();
              }}
            >
              {vi ? "Xác nhận xóa" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
