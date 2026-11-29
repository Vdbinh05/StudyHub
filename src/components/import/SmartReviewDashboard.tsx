"use client";

import * as React from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  CheckSquare,
  Copy,
  FileImage,
  FileText,
  Filter,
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
  onDeleteSelected,
  allowEdit = true,
}: SmartReviewDashboardProps) {
  const vi = locale !== "en";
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
    <div className="w-full min-w-0 space-y-3">
      {/* 9 Clickable Smart Review Stat / Filter Cards */}
      <div
        role="group"
        aria-label={
          vi
            ? "Bảng phân loại và lọc thông minh"
            : "Smart Review statistics and filters"
        }
        className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5"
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
                "flex min-h-[44px] min-w-0 flex-col justify-between gap-1.5 rounded-xl border p-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:p-3",
                isActive
                  ? card.tone === "success"
                    ? "border-success bg-success-subtle text-success-subtle-foreground ring-1 ring-success/30"
                    : card.tone === "warning"
                      ? "border-warning bg-warning-subtle text-warning-subtle-foreground ring-1 ring-warning/30"
                      : card.tone === "destructive"
                        ? "border-destructive bg-destructive-subtle text-destructive-subtle-foreground ring-1 ring-destructive/30"
                        : "border-primary bg-primary-subtle text-primary-subtle-foreground ring-1 ring-primary/30"
                  : card.tone === "success"
                    ? "border-success/35 bg-card text-foreground hover:bg-success-subtle/40"
                    : card.tone === "warning" && card.count > 0
                      ? "border-warning/40 bg-card text-foreground hover:bg-warning-subtle/40"
                      : card.tone === "destructive" && card.count > 0
                        ? "border-destructive/40 bg-card text-foreground hover:bg-destructive-subtle/40"
                        : "border-border bg-card text-foreground hover:border-input hover:bg-secondary/40",
              )}
            >
              <div className="flex w-full min-w-0 items-center justify-between gap-1.5">
                <span className="min-w-0 truncate text-xs font-medium text-muted-foreground">
                  {meta.label}
                </span>
                <Icon
                  className={cn(
                    "size-4 shrink-0",
                    card.tone === "success" && "text-success",
                    card.tone === "primary" && "text-primary",
                    card.tone === "warning" && "text-warning",
                    card.tone === "destructive" && "text-destructive",
                    card.tone === "neutral" && "text-muted-foreground",
                  )}
                  aria-hidden={true}
                />
              </div>
              <p className="text-lg font-semibold leading-none tabular-nums sm:text-xl">
                {card.count.toLocaleString()}
              </p>
            </button>
          );
        })}
      </div>

      {/* Source File Filter + Search Row */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center">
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
            <div className="min-w-0 sm:w-64">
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
              ? `Hiển thị ${filteredCount.toLocaleString()} / ${counts.total.toLocaleString()} câu · Đã chọn ${selectedTempIds.size.toLocaleString()}`
              : `Showing ${filteredCount.toLocaleString()} of ${counts.total.toLocaleString()} · ${selectedTempIds.size.toLocaleString()} selected`}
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
