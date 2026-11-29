"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  Clock,
  FileCheck2,
  Flame,
  FolderOpen,
  Layers,
  Play,
  Plus,
  RotateCcw,
  Target,
  Upload,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import {
  apiFetch,
  ApiError,
  formatRelativeTime,
  formatShortDate,
  getFriendlyErrorMessage,
  isSupabaseConfiguredClient,
} from "@/components/layout/api-client";
import { EmptyState } from "@/components/layout/empty-state";
import { ResumeSessionBanner } from "@/components/learning/ResumeSessionBanner";
import { useOptionalPwa } from "@/components/pwa/PwaProvider";
import { useIntentPrefetch } from "@/lib/ui/use-intent-prefetch";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { useI18n } from "@/lib/i18n";
import styles from "@/components/analytics/dashboard-atlas.module.css";
import { clearLocalCheckpoint } from "@/lib/learning/checkpoints";
import type {
  ExamAttempt,
  LearningSessionCheckpoint,
  StudySession,
  StudySet,
  V3StudyMode,
} from "@/types/domain";
import {
  normalizeActivityPoints,
  type DailyActivityPoint,
  type DashboardSummary,
} from "./analytics-types";

function parseDashboardResponse(raw: unknown): DashboardSummary {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const kpi = (
    obj.kpis && typeof obj.kpis === "object"
      ? obj.kpis
      : obj.kpi && typeof obj.kpi === "object"
        ? obj.kpi
        : obj
  ) as Record<string, unknown>;
  const profileObj = (
    obj.profile && typeof obj.profile === "object" ? obj.profile : null
  ) as Record<string, unknown> | null;
  const recentSets = Array.isArray(obj.recentSets ?? obj.recent_sets)
    ? ((obj.recentSets ?? obj.recent_sets) as StudySet[])
    : [];
  const continueList = Array.isArray(obj.continue_learning)
    ? (obj.continue_learning as StudySet[])
    : [];
  const recentExams = Array.isArray(obj.recentExams ?? obj.recent_exams)
    ? ((obj.recentExams ?? obj.recent_exams) as ExamAttempt[])
    : [];
  const recentSessions = Array.isArray(obj.recentSessions ?? obj.recent_sessions)
    ? ((obj.recentSessions ?? obj.recent_sessions) as StudySession[])
    : [];
  const activeCheckpoints = Array.isArray(obj.active_checkpoints ?? obj.activeCheckpoints)
    ? ((obj.active_checkpoints ?? obj.activeCheckpoints) as LearningSessionCheckpoint[])
    : [];

  const candidateContinue =
    ((obj.continueSet ?? obj.continue_set ?? continueList[0] ?? null) as StudySet | null);
  const studiedContinueSet =
    candidateContinue && candidateContinue.last_studied_at
      ? candidateContinue
      : recentSets.find((set) => Boolean(set.last_studied_at)) ?? null;

  return {
    displayName:
      typeof profileObj?.display_name === "string"
        ? profileObj.display_name
        : typeof obj.displayName === "string"
          ? obj.displayName
          : typeof obj.display_name === "string"
            ? obj.display_name
            : null,
    totalSets: Number(kpi.totalSets ?? kpi.total_sets ?? recentSets.length ?? 0) || 0,
    totalQuestions: Number(kpi.totalQuestions ?? kpi.total_questions ?? 0) || 0,
    masteredQuestions:
      Number(kpi.masteredQuestions ?? kpi.mastered_count ?? kpi.mastered_questions ?? 0) || 0,
    dueForReview: Number(kpi.dueForReview ?? kpi.due_for_review ?? 0) || 0,
    studyAccuracy:
      Math.round(
        Number(
          kpi.studyAccuracy ??
            kpi.accuracy_percent ??
            kpi.study_accuracy ??
            kpi.overall_accuracy ??
            0,
        ) || 0,
      ),
    streakDays:
      Number(kpi.streakDays ?? kpi.streak_days ?? kpi.current_streak_days ?? 0) || 0,
    dailyGoal: Number(kpi.dailyGoal ?? kpi.daily_goal ?? 20) || 20,
    todayAnswered:
      Number(kpi.todayAnswered ?? kpi.today_answers ?? kpi.today_answered ?? 0) || 0,
    continueSet: studiedContinueSet,
    recentSets,
    recentExams,
    recentSessions,
    activeCheckpoints,
    activitySeries: normalizeActivityPoints(
      obj.activity_14d ??
        obj.activitySeries ??
        obj.activity_series ??
        obj.dailyActivity ??
        obj.daily_activity,
    ),
  };
}

function getCheckpointModeLabel(mode: V3StudyMode, vi: boolean): string {
  switch (mode) {
    case "flashcards":
      return "Flashcards";
    case "learn":
      return vi ? "Học thích ứng" : "Adaptive Learn";
    case "practice":
      return vi ? "Luyện trắc nghiệm" : "Practice";
    case "write":
      return vi ? "Gõ đáp án" : "Write";
    case "spell":
      return vi ? "Nghe & Gõ" : "Spell";
    case "match":
      return vi ? "Ghép thẻ" : "Match";
    case "diagram":
      return vi ? "Sơ đồ tương tác" : "Diagram";
    case "custom_practice":
      return vi ? "Luyện tập tùy chọn" : "Custom Practice";
    case "review":
      return vi ? "Ôn lỗi sai" : "Review Mistakes";
  }
}

function resolveCheckpointHref(
  checkpoint: LearningSessionCheckpoint,
  fresh = false,
): string {
  const qs = fresh ? "?fresh=1" : "";
  if (checkpoint.mode === "custom_practice") return `/practice${qs}`;
  if (checkpoint.mode === "review") return `/review${qs}`;
  if (checkpoint.study_set_id) {
    if (checkpoint.mode === "diagram") {
      return `/sets/${checkpoint.study_set_id}/diagrams`;
    }
    return `/sets/${checkpoint.study_set_id}/${checkpoint.mode}${qs}`;
  }
  return "/library";
}

function MiniActivityStrip({
  data,
  vi,
}: {
  data: DailyActivityPoint[];
  vi: boolean;
}) {
  const recent = data.slice(-14);
  const totalAnswered = recent.reduce((acc, pt) => acc + pt.answered, 0);
  const maxAnswered = Math.max(1, ...recent.map((pt) => pt.answered));

  if (recent.length === 0 || totalAnswered === 0) {
    return (
      <p className="text-muted-foreground py-3 text-xs">
        {vi
          ? "Chưa có hoạt động trong 14 ngày qua. Bắt đầu một phiên học để ghi nhận tiến độ."
          : "No activity recorded in the last 14 days yet. Start a study session to track progress."}
      </p>
    );
  }

  return (
    <div className="space-y-2">
      <div
        role="img"
        aria-label={
          vi
            ? `Biểu đồ 14 ngày gần đây: tổng ${totalAnswered} câu đã trả lời`
            : `Last 14 days activity chart: ${totalAnswered} total questions answered`
        }
        className="flex h-20 items-end gap-1.5 pt-2"
      >
        {recent.map((point) => {
          const pct =
            point.answered > 0
              ? Math.max(12, Math.round((point.answered / maxAnswered) * 100))
              : 4;
          return (
            <div
              key={point.date || point.label}
              title={`${point.label || point.date}: ${point.answered} ${vi ? "câu" : "items"}`}
              className="flex h-full flex-1 flex-col items-center justify-end gap-1"
            >
              <div
                className={
                  point.answered > 0
                    ? "bg-primary/85 hover:bg-primary w-full rounded-t-sm transition-colors"
                    : "bg-secondary w-full rounded-t-sm"
                }
                style={{ height: `${pct}%` }}
              />
            </div>
          );
        })}
      </div>
      <div className="text-muted-foreground flex items-center justify-between text-[11px] font-mono tabular-nums">
        <span>{recent[0]?.label ?? ""}</span>
        <span>
          {totalAnswered.toLocaleString()} {vi ? "câu / 14 ngày" : "items / 14d"}
        </span>
        <span>{recent[recent.length - 1]?.label ?? ""}</span>
      </div>
    </div>
  );
}

export function DashboardView() {
  const { locale, t } = useI18n();
  const vi = locale === "vi";
  const router = useRouter();
  const queryClient = useQueryClient();
  const configured = isSupabaseConfiguredClient();
  const pwa = useOptionalPwa();
  const prefetchRoute = useIntentPrefetch();

  const { data, isLoading, error, refetch } = useQuery<DashboardSummary>({
    queryKey: ["dashboard"],
    enabled: configured,
    queryFn: async () => {
      const res = await apiFetch<unknown>("/api/dashboard");
      return parseDashboardResponse(res.data);
    },
  });

  const discardCheckpointMutation = useMutation({
    mutationFn: async (checkpointId: string) => {
      await apiFetch(`/api/checkpoints?id=${encodeURIComponent(checkpointId)}`, {
        method: "DELETE",
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["set-checkpoints"] });
      toast.success(vi ? "Đã bỏ phiên học dở." : "In-progress session discarded.");
    },
    onError: (err) => {
      toast.error(getFriendlyErrorMessage(err, locale));
    },
  });

  const clearCheckpointLocally = React.useCallback(
    (cp: LearningSessionCheckpoint) => {
      const activeId = pwa?.activeUserId;
      if (activeId) {
        clearLocalCheckpoint(activeId, cp.session_key);
      }
      if (cp.user_id && cp.user_id !== activeId) {
        clearLocalCheckpoint(cp.user_id, cp.session_key);
      }
    },
    [pwa?.activeUserId],
  );

  if (!configured) {
    return (
      <div className="space-y-6">
        <div className="space-y-1">
          <h1 className="notebook-title text-3xl sm:text-4xl">
            {vi ? "Trang chủ" : "Home"}
          </h1>
          <p className="text-muted-foreground text-sm">
            {vi
              ? "Không gian học tập, ôn thẻ ghi nhớ và thi thử cá nhân của bạn."
              : "Your workspace for study sets, daily review, and mock exams."}
          </p>
        </div>

        <EmptyState
          icon={BookOpen}
          title={vi ? "Sẵn sàng bắt đầu học tập" : "Ready to start studying"}
          description={
            vi
              ? "Khi máy chủ dữ liệu sẵn sàng, bạn có thể đăng nhập để đồng bộ thư viện câu hỏi, lịch sử thi thử và thống kê."
              : "Once the study database is connected, sign in to sync your question banks, mock exams, and analytics."
          }
          action={
            <Button asChild>
              <Link href="/exams/new" prefetch={false}>
                <FileCheck2 className="size-4" aria-hidden="true" />
                <span>{t("exam.customBuilderTitle")}</span>
              </Link>
            </Button>
          }
          secondaryAction={
            <Button asChild variant="outline">
              <Link href="/login">{t("nav.signIn")}</Link>
            </Button>
          }
        />
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="space-y-7 sm:space-y-9" aria-busy="true">
        <div className="border-border flex flex-wrap items-end justify-between gap-3 border-b pb-4">
          <Skeleton className="h-10 w-60 max-w-full" />
          <Skeleton className="h-11 w-44" />
        </div>
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(14rem,0.42fr)]">
          <Skeleton className="h-44 rounded-lg sm:h-48" />
          <Skeleton className="h-32 rounded-lg lg:h-auto" />
        </div>
        <div className="space-y-3">
          <Skeleton className="h-7 w-44" />
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      </div>
    );
  }

  if (error) {
    const isUnauth = error instanceof ApiError && error.status === 401;
    return (
      <EmptyState
        icon={AlertCircle}
        title={
          isUnauth
            ? vi
              ? "Vui lòng đăng nhập để xem trang chủ"
              : "Sign in to view your workspace"
            : vi
              ? "Không thể tải dữ liệu trang chủ"
              : "Unable to load workspace"
        }
        description={getFriendlyErrorMessage(error, locale)}
        action={
          isUnauth ? (
            <Button asChild>
              <Link href="/login">{t("nav.signIn")}</Link>
            </Button>
          ) : (
            <Button onClick={() => void refetch()}>{t("common.retry")}</Button>
          )
        }
      />
    );
  }

  const summary = data!;
  const dailyProgressPct =
    summary.dailyGoal > 0
      ? Math.min(100, Math.round((summary.todayAnswered / summary.dailyGoal) * 100))
      : 0;
  const masteredPct =
    summary.totalQuestions > 0
      ? Math.round((summary.masteredQuestions / summary.totalQuestions) * 100)
      : 0;

  const latestCheckpoint = summary.activeCheckpoints[0] ?? null;
  const extraCheckpoints = summary.activeCheckpoints.slice(1, 4);
  const featuredSet = summary.continueSet ?? summary.recentSets.find((set) => set.question_count > 0);
  const continueWithFlashcards = featuredSet?.set_type === "flashcards";
  const continueHref = featuredSet
    ? `/sets/${featuredSet.id}/${continueWithFlashcards ? "flashcards" : "practice"}`
    : "/library";
  const alternateHref = featuredSet
    ? `/sets/${featuredSet.id}/${continueWithFlashcards ? "practice" : "flashcards"}`
    : "/library";

  const renderCheckpointBanner = (cp: LearningSessionCheckpoint) => {
    const matchedSet =
      summary.recentSets.find((s) => s.id === cp.study_set_id) ??
      (summary.continueSet?.id === cp.study_set_id ? summary.continueSet : null);
    const modeTitle = getCheckpointModeLabel(cp.mode, vi);
    const label = matchedSet ? `${matchedSet.title} · ${modeTitle}` : modeTitle;
    return (
      <ResumeSessionBanner
        key={cp.id}
        className="border-0 bg-transparent py-0 shadow-none [&>[data-slot=card-content]]:p-0"
        modeLabel={label}
        currentIndex={cp.current_index}
        totalItems={cp.total_items}
        progressPercent={cp.progress_percent}
        updatedAt={cp.updated_at}
        source="remote"
        isBusy={discardCheckpointMutation.isPending}
        onContinue={() => router.push(resolveCheckpointHref(cp, false))}
        onRestart={async () => {
          clearCheckpointLocally(cp);
          await discardCheckpointMutation.mutateAsync(cp.id).catch(() => {});
          router.push(resolveCheckpointHref(cp, true));
        }}
        onDiscard={() => {
          clearCheckpointLocally(cp);
          discardCheckpointMutation.mutate(cp.id);
        }}
      />
    );
  };

  return (
    <div className="space-y-7 sm:space-y-8">
      <header className={styles.heading}>
        <h1 className={styles.title}>
          {summary.displayName
            ? vi ? `Xin chào, ${summary.displayName}` : `Welcome back, ${summary.displayName}`
            : vi ? "Góc học tập" : "Study desk"}
        </h1>
        {summary.totalSets > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild size="sm" variant="outline">
              <Link href="/sets/new" prefetch={false}><Plus aria-hidden="true" />{t("library.newSet")}</Link>
            </Button>
            <Button asChild size="sm" variant="ghost">
              <Link href="/import" prefetch={false}><Upload aria-hidden="true" />{vi ? "Nhập tài liệu" : "Import"}</Link>
            </Button>
          </div>
        )}
      </header>

      {summary.totalSets === 0 ? (
        <EmptyState className={styles.firstSet}
          icon={BookOpen}
          title={vi ? "Bắt đầu học phần đầu tiên của bạn" : "Create your first study set"}
          description={
            vi
              ? "Tạo bộ câu hỏi hoặc flashcard mới, hoặc nhập nhanh từ file Word (.docx), PDF, Excel (.xlsx), CSV, TXT."
              : "Create a new study set, or bulk import an existing DOCX, PDF, XLSX, CSV, or TXT bank."
          }
          action={
            <Button asChild>
              <Link href="/sets/new" prefetch={false}>
                <Plus className="size-4" aria-hidden="true" />
                <span>{t("library.newSet")}</span>
              </Link>
            </Button>
          }
          secondaryAction={
            <Button variant="outline" asChild>
              <Link href="/import" prefetch={false}>
                <Upload className="size-4" aria-hidden="true" />
                <span>{t("library.importSet")}</span>
              </Link>
            </Button>
          }
        />
      ) : (
        <>
          <div className={styles.spread}>
            {latestCheckpoint ? (
              <section aria-labelledby="continue-heading" className={styles.resume}>
                <h2
                  id="continue-heading"
                  className="notebook-title text-2xl"
                >
                  {t("resume.continueLearning")}
                </h2>
                {renderCheckpointBanner(latestCheckpoint)}
                {extraCheckpoints.length > 0 && (
                  <details className="group">
                    <summary className="text-muted-foreground hover:text-foreground inline-flex cursor-pointer list-none items-center gap-1.5 text-xs font-medium select-none">
                      <ChevronDown
                        className="size-3.5 transition-transform group-open:rotate-180"
                        aria-hidden="true"
                      />
                      <span>
                        {vi
                          ? `Xem thêm ${extraCheckpoints.length} phiên học đang dở`
                          : `Show ${extraCheckpoints.length} more active sessions`}
                      </span>
                    </summary>
                    <div className="mt-2.5 space-y-2.5">
                      {extraCheckpoints.map((cp) => renderCheckpointBanner(cp))}
                    </div>
                  </details>
                )}
              </section>
            ) : featuredSet ? (
              <Card className={styles.frontispiece}>
                <CardHeader className="min-w-0 gap-4 p-0">
                  <CardDescription className="text-[var(--cover-muted)] flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-medium">
                    <span className="inline-flex items-center gap-2">
                      <BookOpen className="size-4" aria-hidden="true" />
                      {featuredSet.last_studied_at
                        ? vi ? "Tiếp tục học" : "Continue learning"
                        : vi ? "Bắt đầu học" : "Start studying"}
                    </span>
                    <span className="border-l border-white/40 pl-3 tabular-nums">
                      {featuredSet.question_count} {vi ? "câu" : "items"}
                    </span>
                  </CardDescription>
                  <CardTitle className={styles.featuredTitle}>
                    <Link
                      href={`/sets/${featuredSet.id}`}
                      prefetch={false}
                      onMouseEnter={() => prefetchRoute(`/sets/${featuredSet.id}`)}
                      onFocus={() => prefetchRoute(`/sets/${featuredSet.id}`)}
                      className="hover:underline"
                    >
                      {featuredSet.title}
                    </Link>
                  </CardTitle>
                </CardHeader>
                <CardContent className="flex flex-col items-start gap-3 p-0">
                  <p className="text-[var(--cover-muted)] text-xs">
                    {featuredSet.last_studied_at ? formatRelativeTime(featuredSet.last_studied_at, locale) : featuredSet.subject}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button asChild size="sm" className="bg-white text-[var(--cover-background)] hover:bg-white/90">
                      <Link
                        href={continueHref}
                        prefetch={false}
                        onMouseEnter={() => prefetchRoute(continueHref)}
                        onFocus={() => prefetchRoute(continueHref)}
                      >
                        <Play className="size-3.5" aria-hidden="true" />
                        <span>{t(continueWithFlashcards ? "study.flashcards" : "study.practice")}</span>
                      </Link>
                    </Button>
                    <Button asChild size="sm" variant="ghost" className="text-[var(--cover-foreground)] hover:bg-white/10 hover:text-[var(--cover-foreground)]">
                      <Link
                        href={alternateHref}
                        prefetch={false}
                        onMouseEnter={() => prefetchRoute(alternateHref)}
                        onFocus={() => prefetchRoute(alternateHref)}
                      >
                        <Layers className="size-3.5" aria-hidden="true" />
                        <span>{t(continueWithFlashcards ? "study.practice" : "study.flashcards")}</span>
                      </Link>
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ) : (
              <div className={styles.setup}>
                <h2 className="notebook-title text-2xl">{vi ? "Chuẩn bị học liệu" : "Prepare your materials"}</h2>
                <Button variant="outline" asChild><Link href="/library"><FolderOpen aria-hidden="true" />{t("library.title")}</Link></Button>
              </div>
            )}

            <section aria-labelledby="daily-goal-heading" className={styles.goal}>
              <div className="flex items-center justify-between gap-3">
                <h2 id="daily-goal-heading" className="flex items-center gap-2 text-sm font-semibold"><Target className="text-primary size-4" aria-hidden="true" />{t("stats.dailyGoal")}</h2>
                {summary.streakDays > 0 && <span className="text-muted-foreground inline-flex items-center gap-1 text-xs"><Flame className="size-4" aria-hidden="true" />{summary.streakDays} {vi ? "ngày" : "days"}</span>}
              </div>
              <div className={styles.measure}>
                <p className="flex flex-wrap items-baseline gap-2 tabular-nums"><strong className={styles.numeral}>{summary.todayAnswered}</strong><span className="text-muted-foreground text-sm">/ {summary.dailyGoal} {vi ? "câu hôm nay" : "items today"}</span></p>
                <Progress value={dailyProgressPct} aria-label={t("stats.dailyGoal")} />
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <Link href="/review" prefetch={false} className="text-primary inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold hover:underline">
                  <RotateCcw className="size-4" aria-hidden="true" />
                  {summary.dueForReview > 0
                    ? vi ? `Ôn ngay (${summary.dueForReview})` : `Review now (${summary.dueForReview})`
                    : vi ? "Mở kho lỗi sai" : "Open review queue"}
                </Link>
                <Link href="/practice" prefetch={false} className="text-muted-foreground inline-flex min-h-11 items-center text-sm hover:underline">
                  {vi ? "Luyện tập" : "Practice"}
                </Link>
              </div>
            </section>
          </div>

          <section aria-labelledby="recent-sets-heading" className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2
                id="recent-sets-heading"
                className="notebook-title text-xl sm:text-2xl"
              >
                {vi ? "Học phần của bạn" : "Your Study Sets"}
              </h2>
              <div className="flex items-center gap-1">
                <Button variant="ghost" size="sm" asChild className="min-h-11 sm:min-h-8">
                  <Link href="/library" prefetch={false}>
                    <span>{vi ? "Xem tất cả" : "View all"}</span>
                    <ArrowRight className="size-4" aria-hidden="true" />
                  </Link>
                </Button>
              </div>
            </div>

            <div className={styles.catalogue}>
              {summary.recentSets.slice(0, 6).map((set) => {
                const quickStudyHref =
                  set.set_type === "flashcards"
                    ? `/sets/${set.id}/flashcards`
                    : `/sets/${set.id}/practice`;
                return (
                  <div
                    key={set.id}
                    className={styles.entry}
                  >
                    <div className={styles.entryDetails}>
                      <div className={styles.book} aria-hidden="true">{set.set_type === "flashcards" ? <Layers /> : <BookOpen />}</div>
                      <h3 className="text-foreground line-clamp-2 text-base font-semibold leading-relaxed">
                        <Link
                          href={`/sets/${set.id}`}
                          prefetch={false}
                          className="hover:text-primary transition-colors"
                        >
                          {set.title}
                        </Link>
                      </h3>
                      <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                        <span>
                          {set.set_type === "flashcards"
                            ? t("library.typeFlashcards")
                            : set.set_type === "mixed"
                              ? t("library.typeMixed")
                              : t("library.typeMultipleChoice")}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">
                          {set.question_count} {vi ? "câu" : "items"}
                        </span>
                        {set.subject && <span className="max-w-48 truncate">· {set.subject}</span>}
                      </div>
                    </div>

                    <div className={styles.entryActions}>
                      <span className="text-muted-foreground text-xs">
                        {set.last_studied_at
                          ? formatRelativeTime(set.last_studied_at, locale)
                          : vi
                            ? "Sẵn sàng học"
                            : "Ready to study"}
                      </span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Button
                          asChild
                          size="sm"
                          variant="secondary"
                          className="min-h-11 px-3 text-xs sm:h-8 sm:min-h-8 sm:px-2.5"
                        >
                          <Link href={quickStudyHref} prefetch={false}>
                            <Play className="size-3" aria-hidden="true" />
                            <span>{vi ? "Học" : "Study"}</span>
                          </Link>
                        </Button>
                        <Button
                          asChild
                          size="sm"
                          variant="ghost"
                          className="min-h-11 px-2.5 text-xs sm:h-8 sm:min-h-8 sm:px-2"
                        >
                          <Link href={`/sets/${set.id}`} prefetch={false}>
                            {vi ? "Chi tiết" : "Open"}
                          </Link>
                        </Button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <div className="cv-auto grid items-start gap-5 xl:grid-cols-2">
            <Card>
              <CardHeader className="pb-2">
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="text-sm font-semibold sm:text-base">
                    {vi ? "Lượt thi thử gần đây" : "Recent Exam Attempts"}
                  </CardTitle>
                  <Button variant="ghost" size="sm" asChild>
                    <Link href="/history" prefetch={false}>
                      <span>{t("nav.history")}</span>
                      <ArrowRight className="size-3.5" aria-hidden="true" />
                    </Link>
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                {summary.recentExams.length === 0 ? (
                  <div className="flex flex-col items-start justify-between gap-2 py-2 sm:flex-row sm:items-center">
                    <p className="text-muted-foreground text-xs">
                      {t("exam.noAttempts")}
                    </p>
                    <Button asChild size="sm" variant="outline">
                      <Link href="/exams/new" prefetch={false}>
                        <FileCheck2 className="size-3.5" aria-hidden="true" />
                        <span>{vi ? "Làm đề đầu tiên" : "Take first exam"}</span>
                      </Link>
                    </Button>
                  </div>
                ) : (
                  <ul className="divide-border divide-y">
                    {summary.recentExams.slice(0, 3).map((attempt) => {
                      const isInProgress = attempt.status === "in_progress";
                      const targetHref = isInProgress
                        ? `/exams/${attempt.id}`
                        : attempt.study_set_id
                          ? `/sets/${attempt.study_set_id}/results/${attempt.id}`
                          : `/exams/${attempt.id}/results`;
                      return (
                        <li key={attempt.id} className="py-2 first:pt-0 last:pb-0">
                          <Link
                            href={targetHref}
                            prefetch={false}
                            className="hover:bg-secondary/60 flex min-h-11 items-center justify-between gap-3 rounded-lg px-2 py-2 transition-colors sm:min-h-0 sm:py-1.5"
                          >
                            <div className="min-w-0">
                              <p className="text-foreground truncate text-sm font-medium">
                                {attempt.study_set_title_snapshot}
                              </p>
                              <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
                                <Clock className="size-3" aria-hidden="true" />
                                <span>
                                  {formatShortDate(
                                    attempt.submitted_at ?? attempt.created_at,
                                    locale,
                                  )}
                                </span>
                              </p>
                            </div>
                            <div className="flex shrink-0 items-center gap-2">
                              {isInProgress ? (
                                <Badge variant="warning">
                                  <span>
                                    {attempt.answered_count}/{attempt.total_questions}
                                  </span>
                                </Badge>
                              ) : (
                                <>
                                  <span className="font-mono text-sm font-semibold tabular-nums">
                                    {Math.round(attempt.score_percent)}%
                                  </span>
                                  <Badge
                                    variant={attempt.passed ? "success" : "destructive"}
                                  >
                                    {attempt.passed ? (
                                      <CheckCircle2 className="size-3" aria-hidden="true" />
                                    ) : (
                                      <XCircle className="size-3" aria-hidden="true" />
                                    )}
                                    <span>
                                      {attempt.passed ? t("exam.passed") : t("exam.failed")}
                                    </span>
                                  </Badge>
                                </>
                              )}
                            </div>
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </CardContent>
            </Card>
            <Card>
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="text-sm font-semibold sm:text-base">
                  {vi ? "Tổng quan tiến độ" : "Progress Snapshot"}
                </CardTitle>
                <Button variant="ghost" size="sm" asChild>
                  <Link href="/statistics" prefetch={false}>
                    <span>{vi ? "Thống kê chi tiết" : "Full analytics"}</span>
                    <ArrowRight className="size-3.5" aria-hidden="true" />
                  </Link>
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="divide-border grid grid-cols-3 divide-x">
                <div className="pr-3">
                  <p className="text-muted-foreground text-xs">
                    {vi ? "Ngân hàng" : "Question bank"}
                  </p>
                  <p className="text-foreground mt-0.5 font-mono text-lg font-bold tabular-nums sm:text-xl">
                    {summary.totalQuestions.toLocaleString()}
                  </p>
                  <p className="text-muted-foreground text-xs">
                    {summary.totalSets} {vi ? "học phần" : "sets"}
                  </p>
                </div>

                <div className="px-3">
                  <p className="text-muted-foreground text-xs">
                    {vi ? "Thành thạo" : "Mastered"}
                  </p>
                  <p className="text-foreground mt-0.5 font-mono text-lg font-bold tabular-nums sm:text-xl">
                    {summary.masteredQuestions.toLocaleString()}
                  </p>
                  <p className="text-muted-foreground text-xs tabular-nums">
                    {masteredPct}% {vi ? "tổng câu" : "of total"}
                  </p>
                </div>

                <div className="pl-3">
                  <p className="text-muted-foreground text-xs">
                    {vi ? "Độ chính xác" : "Accuracy"}
                  </p>
                  <p className="text-foreground mt-0.5 font-mono text-lg font-bold tabular-nums sm:text-xl">
                    {summary.studyAccuracy}%
                  </p>
                  <p className="text-muted-foreground flex items-center gap-1 text-xs">
                    <Target className="size-3" aria-hidden="true" />
                    <span>{vi ? "Trung bình" : "Overall"}</span>
                  </p>
                </div>
              </div>

              <MiniActivityStrip data={summary.activitySeries} vi={vi} />
            </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
