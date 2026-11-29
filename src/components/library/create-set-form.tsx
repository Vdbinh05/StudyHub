"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Layers, ListChecks, Loader2, NotebookTabs, PenLine, Upload } from "lucide-react";
import { toast } from "sonner";
import {
  apiFetch,
  getFriendlyErrorMessage,
  isSupabaseConfiguredClient,
} from "@/components/layout/api-client";
import { PageHeader } from "@/components/layout/page-header";
import { FadeIn } from "@/components/motion";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "@/lib/i18n";
import { useUnsavedNavigation } from "@/lib/ui/use-unsaved-navigation";
import type { Folder, StudySet, StudySetType, Visibility } from "@/types/domain";

function clampInt(raw: string, min: number, max: number, fallback: number): number {
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function CreateSetFormInner() {
  const { locale, t } = useI18n();
  const vi = locale === "vi";
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const configured = isSupabaseConfiguredClient();

  const initialFolderId = searchParams.get("folderId") ?? "none";

  const [title, setTitle] = React.useState("");
  const [subject, setSubject] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [folderId, setFolderId] = React.useState(initialFolderId);
  const [setType, setSetType] = React.useState<StudySetType>("multiple_choice");
  const [visibility, setVisibility] = React.useState<Visibility>("private");
  const [durationDraft, setDurationDraft] = React.useState("45");
  const [passDraft, setPassDraft] = React.useState("70");
  const [touchedTitle, setTouchedTitle] = React.useState(false);
  const [submitted, setSubmitted] = React.useState(false);

  const titleInputRef = React.useRef<HTMLInputElement>(null);
  const submittingRef = React.useRef(false);

  const foldersQuery = useQuery<Folder[]>({
    queryKey: ["folders"],
    enabled: configured,
    queryFn: async () => {
      const res = await apiFetch<Folder[]>("/api/folders");
      return Array.isArray(res.data) ? res.data : [];
    },
  });

  const createMutation = useMutation({
    mutationFn: async (nextAction: "edit" | "import") => {
      const durationMinutes = clampInt(durationDraft, 1, 300, 45);
      const passThreshold = clampInt(passDraft, 1, 100, 70);
      const res = await apiFetch<StudySet>("/api/sets", {
        method: "POST",
        body: JSON.stringify({
          title: title.trim(),
          subject: subject.trim() || null,
          description: description.trim() || null,
          folder_id: folderId === "none" ? null : folderId,
          set_type: setType,
          visibility,
          source_language: locale,
          default_exam_duration_minutes: durationMinutes,
          default_pass_threshold: passThreshold,
        }),
      });
      return { set: res.data, nextAction };
    },
    onSuccess: ({ set, nextAction }) => {
      queryClient.invalidateQueries({ queryKey: ["study-sets"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      toast.success(vi ? "Đã tạo học phần mới." : "Study set created.");
      router.push(`/sets/${set.id}/${nextAction}`);
    },
    onError: (err) => {
      submittingRef.current = false;
      toast.error(getFriendlyErrorMessage(err, locale));
    },
  });

  const hasDraft = Boolean(title || subject || description) || folderId !== initialFolderId ||
    setType !== "multiple_choice" || visibility !== "private" || durationDraft !== "45" || passDraft !== "70";
  const navigationGuard = useUnsavedNavigation(hasDraft && !createMutation.isSuccess);

  const titleInvalid = (touchedTitle || submitted) && title.trim().length === 0;

  const triggerCreate = (nextAction: "edit" | "import") => {
    if (submittingRef.current || createMutation.isPending) {
      return;
    }
    setSubmitted(true);
    if (!title.trim()) {
      titleInputRef.current?.focus();
      return;
    }
    submittingRef.current = true;
    createMutation.mutate(nextAction);
  };

  return (
    <FadeIn aboveFold className="mx-auto max-w-5xl space-y-6">
      <PageHeader
        title={t("library.newSet")}
        description={
          vi
            ? "Đặt tên cho học phần rồi chọn cách thêm câu hỏi."
            : "Name your study set, then choose how to add questions."
        }
        breadcrumbs={[
          { label: t("library.title"), href: "/library" },
          { label: t("library.newSet") },
        ]}
      />

          <form
            onSubmit={(e) => {
              e.preventDefault();
              triggerCreate("edit");
            }}
            noValidate
            className="notebook-sheet overflow-hidden rounded-xl border border-border bg-card"
          >
            <div className="grid min-w-0 lg:grid-cols-[minmax(0,1.5fr)_minmax(15rem,0.85fr)]">
              <div className="min-w-0 space-y-6 p-4 sm:p-7">
            <div className="space-y-1.5">
              <Label htmlFor="set-title">
                {vi ? "Tên học phần" : "Study set title"}{" "}
                <span className="text-destructive">*</span>
              </Label>
              <Input
                ref={titleInputRef}
                id="set-title"
                className="min-h-12 text-lg"
                required
                maxLength={200}
                placeholder={
                  vi
                    ? "VD: Ôn thi Triết học Mác - Lênin (600 câu)"
                    : "e.g., Microeconomics Final Bank (600 Qs)"
                }
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                onBlur={() => setTouchedTitle(true)}
                aria-invalid={titleInvalid ? "true" : "false"}
                aria-describedby={titleInvalid ? "set-title-error" : undefined}
              />
              {titleInvalid && (
                <p
                  id="set-title-error"
                  role="alert"
                  className="text-destructive flex items-center gap-1.5 text-xs font-medium"
                >
                  <AlertCircle className="size-3.5" aria-hidden="true" />
                  <span>
                    {vi ? "Vui lòng nhập tên học phần." : "Please enter a title."}
                  </span>
                </p>
              )}
            </div>

            <fieldset>
              <legend className="mb-2 text-sm font-medium">{vi ? "Loại học phần" : "Set type"}</legend>
              <div className="grid gap-2 sm:grid-cols-3">
                {([
                  ["multiple_choice", t("library.typeMultipleChoice"), ListChecks],
                  ["flashcards", t("library.typeFlashcards"), Layers],
                  ["mixed", t("library.typeMixed"), NotebookTabs],
                ] as const).map(([type, label, Icon]) => (
                  <label key={type} className="relative flex min-h-12 cursor-pointer items-center gap-2 rounded-lg border border-input px-3 py-2 text-sm font-medium has-checked:border-primary has-checked:bg-primary-subtle has-checked:text-primary-subtle-foreground has-focus-visible:ring-2 has-focus-visible:ring-ring sm:min-h-20 sm:flex-col sm:items-start sm:justify-between">
                    <input type="radio" name="set-type" value={type} checked={setType === type} onChange={() => setSetType(type)} className="sr-only" />
                    <Icon className="size-5" aria-hidden="true" />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
            </fieldset>
              <div className="space-y-1.5">
                <Label htmlFor="set-subject">
                  {vi ? "Môn học / Chủ đề" : "Subject / Course"}
                </Label>
                <Input
                  id="set-subject"
                  maxLength={100}
                  placeholder={vi ? "VD: Kinh tế vi mô, Tiếng Anh" : "e.g., Anatomy, English"}
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                />
              </div>
            <div className="space-y-1.5">
              <Label htmlFor="set-description">
                {vi ? "Mô tả (tùy chọn)" : "Description (optional)"}
              </Label>
              <Textarea
                id="set-description"
                rows={3}
                maxLength={2000}
                placeholder={
                  vi
                    ? "Ghi chú nguồn đề thi, phạm vi chương hoặc lưu ý khi ôn tập..."
                    : "Optional notes about exam scope, chapters, or study tips..."
                }
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>

              </div>
              <div className="min-w-0 space-y-5 border-t border-border bg-muted/45 p-4 sm:p-7 lg:border-l lg:border-t-0">
                <h2 className="notebook-title text-xl">{vi ? "Tổ chức học phần" : "Set organization"}</h2>
              <div className="space-y-1.5">
                <Label htmlFor="set-folder">{t("nav.folders")}</Label>
                <Select value={folderId} onValueChange={setFolderId}>
                  <SelectTrigger id="set-folder">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">
                      {vi ? "Không thuộc thư mục" : "No folder"}
                    </SelectItem>
                    {(foldersQuery.data ?? []).map((f) => (
                      <SelectItem key={f.id} value={f.id}>
                        {f.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="set-visibility">
                  {vi ? "Quyền hiển thị" : "Visibility"}
                </Label>
                <Select
                  value={visibility}
                  onValueChange={(v) => setVisibility(v as Visibility)}
                >
                  <SelectTrigger id="set-visibility">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="private">
                      {t("library.visibilityPrivate")}
                    </SelectItem>
                    <SelectItem value="shared">
                      {t("library.visibilityShared")}
                    </SelectItem>
                    <SelectItem value="unlisted">
                      {t("library.visibilityUnlisted")}
                    </SelectItem>
                    <SelectItem value="public">
                      {t("library.visibilityPublic")}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>

            <details className="border-border border-t pt-4">
              <summary className="text-muted-foreground min-h-11 cursor-pointer text-sm font-medium">
                {vi ? "Cài đặt thi mặc định" : "Default exam settings"}
              </summary>
              <div className="grid gap-4 pt-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="set-duration">
                    {t("exam.timeLimitMinutes")}
                  </Label>
                  <Input
                    id="set-duration"
                    type="text"
                    inputMode="numeric"
                    value={durationDraft}
                    onChange={(e) => setDurationDraft(e.target.value.replace(/[^0-9]/g, ""))}
                    onBlur={() =>
                      setDurationDraft(String(clampInt(durationDraft, 1, 300, 45)))
                    }
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="set-pass-threshold">
                    {t("exam.passThreshold")}
                  </Label>
                  <Input
                    id="set-pass-threshold"
                    type="text"
                    inputMode="numeric"
                    value={passDraft}
                    onChange={(e) => setPassDraft(e.target.value.replace(/[^0-9]/g, ""))}
                    onBlur={() =>
                      setPassDraft(String(clampInt(passDraft, 1, 100, 70)))
                    }
                  />
                </div>
              </div>
            </details>
              </div>
            </div>

            <div className="border-border flex flex-col-reverse gap-2.5 border-t p-4 sm:flex-row sm:justify-end sm:px-7">
              <Button
                type="button"
                variant="outline"
                disabled={createMutation.isPending}
                onClick={() => triggerCreate("import")}
              >
                {createMutation.isPending ? (
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Upload className="size-4" aria-hidden="true" />
                )}
                <span>
                  {vi ? "Tạo & Nhập câu hỏi từ file" : "Create & Bulk Import"}
                </span>
              </Button>
              <Button type="submit" disabled={createMutation.isPending}>
                {createMutation.isPending ? (
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                ) : (
                  <PenLine className="size-4" aria-hidden="true" />
                )}
                <span>
                  {vi ? "Tạo & Chỉnh sửa thủ công" : "Create & Add Questions"}
                </span>
              </Button>
            </div>
          </form>

      <AlertDialog open={navigationGuard.pendingHref !== null} onOpenChange={(open) => {
        if (!open) navigationGuard.cancelNavigation();
      }}>
        <AlertDialogContent onCloseAutoFocus={(event) => {
          event.preventDefault();
          navigationGuard.restoreFocus();
        }}>
          <AlertDialogHeader>
            <AlertDialogTitle>{vi ? "Bỏ các thay đổi chưa lưu?" : "Discard unsaved changes?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {vi ? "Học phần chưa được tạo. Rời trang sẽ bỏ nội dung bạn đã nhập." : "The set has not been created. Leaving will discard the details you entered."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>{vi ? "Tiếp tục chỉnh sửa" : "Keep editing"}</AlertDialogCancel>
            <AlertDialogAction onClick={navigationGuard.confirmNavigation}>
              {vi ? "Rời trang" : "Leave page"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </FadeIn>
  );
}

export function CreateSetForm() {
  return (
    <React.Suspense fallback={<Skeleton className="mx-auto h-96 max-w-2xl rounded-xl" />}>
      <CreateSetFormInner />
    </React.Suspense>
  );
}
