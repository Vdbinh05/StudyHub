import { z } from "zod";
import {
  detectBatchDuplicates,
  type ExistingQuestionSummary,
} from "@/lib/import/duplicate-detector";
import { requireAuth, requireStudySetAccess } from "@/lib/security/authz";
import {
  apiSuccess,
  handleApiError,
  parseJsonBody,
} from "@/lib/security/errors";
import {
  enforceDistributedRateLimit,
  RATE_LIMITS,
} from "@/lib/security/rate-limit";
import type {
  ParsedMediaAttachment,
  ParsedQuestion,
  QuestionDuplicateMeta,
} from "@/types/import";
import { fetchExistingQuestionFingerprints } from "../_existing-fingerprints";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_DUP_CHECK_JSON_BYTES = 2_500_000; // Strict <= 2.5 MB Vercel-safe cap

const CandidateMediaSchema = z.object({
  id: z.string().max(128).optional(),
  rId: z.string().max(128).optional(),
  fileName: z.string().max(240).optional(),
  contentHash: z.string().max(128).nullable().optional(),
  tempStoragePath: z.string().max(320).nullable().optional(),
  previewUrl: z.string().max(2048).nullable().optional(),
  status: z.enum(["valid", "broken"]).optional(),
});

const CandidateOptionSchema = z.object({
  id: z.string().max(128).optional(),
  label: z.string().max(16).optional(),
  content: z.string().max(10_000).default(""),
  isCorrect: z.boolean().default(false),
  imageUrl: z.string().max(2048).nullable().optional(),
  mediaHashes: z.array(z.string().max(256)).max(10).optional(),
  media: z.array(CandidateMediaSchema).max(10).optional(),
});

const CandidateQuestionSchema = z.object({
  tempId: z.string().min(1).max(128),
  occurrenceId: z.string().min(1).max(128).optional(),
  index: z.number().int().min(0).optional(),
  questionType: z
    .enum([
      "single_choice",
      "multiple_choice",
      "true_false",
      "flashcard",
      "short_answer",
      "fill_in_blank",
      "numerical",
      "image_choice",
      "ordering",
      "matching",
      "image_hotspot",
      "reading_passage",
      "listening",
    ])
    .default("single_choice"),
  prompt: z.string().max(16_000).default(""),
  promptImageUrl: z.string().max(2048).nullable().optional(),
  promptMediaHashes: z.array(z.string().max(256)).max(20).optional(),
  promptMedia: z.array(CandidateMediaSchema).max(20).optional(),
  backText: z.string().max(16_000).nullable().optional(),
  backImageUrl: z.string().max(2048).nullable().optional(),
  explanationMediaHashes: z.array(z.string().max(256)).max(20).optional(),
  explanationMedia: z.array(CandidateMediaSchema).max(20).optional(),
  audioMediaId: z.string().uuid().nullable().optional(),
  audioUrl: z.string().max(2048).nullable().optional(),
  passageId: z.string().uuid().nullable().optional(),
  diagramId: z.string().uuid().nullable().optional(),
  typePayload: z.record(z.string(), z.unknown()).nullable().optional(),
  options: z.array(CandidateOptionSchema).max(16).default([]),
  acceptedAnswers: z
    .array(z.object({ answerText: z.string().max(4000) }))
    .max(30)
    .optional(),
  source: z
    .object({
      fileName: z.string().max(240).optional(),
      questionIndexInFile: z.number().int().min(0).optional(),
      sheetName: z.string().max(120).nullable().optional(),
      rowNumber: z.number().int().nullable().optional(),
      pageNumber: z.number().int().nullable().optional(),
    })
    .optional(),
});

const CheckDuplicatesBodySchema = z.object({
  studySetId: z.string().uuid(),
  candidates: z.array(CandidateQuestionSchema).max(2500),
});

function toAttachments(
  items: z.infer<typeof CandidateMediaSchema>[] | undefined,
  hashes: string[] | undefined,
): ParsedMediaAttachment[] | undefined {
  const result: ParsedMediaAttachment[] = [];
  for (let i = 0; i < (items?.length ?? 0); i += 1) {
    const m = items![i];
    if (!m.contentHash && !m.tempStoragePath && !m.previewUrl) {
      continue;
    }
    result.push({
      id: m.id ?? `cand-m-${i}`,
      rId: m.rId ?? `cand-r-${i}`,
      fileName: m.fileName ?? "image.png",
      mimeType: "image/png",
      ext: "png",
      byteLength: 0,
      previewPath: m.previewUrl ?? "",
      tempStoragePath: m.tempStoragePath ?? undefined,
      previewUrl: m.previewUrl ?? undefined,
      anchorType: "inline",
      contentHash: m.contentHash ?? undefined,
      status: m.status,
    });
  }
  if (result.length === 0 && hashes && hashes.length > 0) {
    for (let i = 0; i < hashes.length; i += 1) {
      result.push({
        id: `cand-h-${i}`,
        rId: `cand-h-${i}`,
        fileName: `${hashes[i].slice(0, 12)}.png`,
        mimeType: "image/png",
        ext: "png",
        byteLength: 0,
        previewPath: "",
        anchorType: "inline",
        contentHash: hashes[i],
      });
    }
  }
  return result.length > 0 ? result : undefined;
}

export async function POST(request: Request) {
  try {
    const { supabase, user } = await requireAuth();

    const rateLimited = await enforceDistributedRateLimit(
      request,
      RATE_LIMITS.IMPORT_DUP_CHECK,
      user.id,
    );
    if (rateLimited) return rateLimited;

    const rawBody = await parseJsonBody(request, MAX_DUP_CHECK_JSON_BYTES);
    const body = CheckDuplicatesBodySchema.parse(rawBody);

    await requireStudySetAccess(supabase, body.studySetId, user.id, "edit");

    if (body.candidates.length === 0) {
      return apiSuccess({
        existingMatchesByTempId: {} as Record<string, QuestionDuplicateMeta>,
        existingBankCount: 0,
        matchedExistingSummaries: [] as ExistingQuestionSummary[],
      });
    }

    const existing = await fetchExistingQuestionFingerprints(
      supabase,
      body.studySetId,
    );

    if (existing.existingSummaries.length === 0) {
      return apiSuccess({
        existingMatchesByTempId: {} as Record<string, QuestionDuplicateMeta>,
        existingBankCount: 0,
        matchedExistingSummaries: [] as ExistingQuestionSummary[],
      });
    }

    const candidateQuestions: ParsedQuestion[] = body.candidates.map(
      (c, idx) => ({
        tempId: c.tempId,
        occurrenceId: c.occurrenceId ?? c.tempId,
        index: c.index ?? idx,
        questionType: c.questionType,
        prompt: c.prompt,
        promptImageUrl: c.promptImageUrl ?? null,
        promptMedia: toAttachments(c.promptMedia, c.promptMediaHashes),
        backText: c.backText ?? null,
        backImageUrl: c.backImageUrl ?? null,
        explanationMedia: toAttachments(
          c.explanationMedia,
          c.explanationMediaHashes,
        ),
        audioMediaId: c.audioMediaId ?? null,
        audioUrl: c.audioUrl ?? null,
        passageId: c.passageId ?? null,
        diagramId: c.diagramId ?? null,
        typePayload: c.typePayload ?? null,
        difficulty: "medium",
        tags: [],
        options: c.options.map((opt, optIdx) => ({
          id: opt.id ?? `${c.tempId}-opt-${optIdx}`,
          label: opt.label ?? String.fromCharCode(65 + (optIdx % 26)),
          content: opt.content,
          isCorrect: opt.isCorrect,
          imageUrl: opt.imageUrl ?? null,
          media: toAttachments(opt.media, opt.mediaHashes),
          detectedBy: [],
        })),
        acceptedAnswers: c.acceptedAnswers?.map((a) => ({
          answerText: a.answerText,
          matchMode: "case_insensitive",
        })),
        detectedBy: [],
        issues: [],
        source: c.source
          ? {
              fileName: c.source.fileName ?? "batch",
              questionIndexInFile:
                c.source.questionIndexInFile ?? (c.index ?? idx) + 1,
              sheetName: c.source.sheetName,
              rowNumber: c.source.rowNumber,
              pageNumber: c.source.pageNumber,
            }
          : undefined,
      }),
    );

    const detected = detectBatchDuplicates(
      candidateQuestions,
      existing.existingSummaries,
      { existingOnly: true },
    );

    const existingMatchesByTempId: Record<string, QuestionDuplicateMeta> = {};
    const matchedExistingIds = new Set<string>();

    for (const q of detected.questions) {
      if (q.duplicateMeta && q.duplicateMeta.kind !== "none") {
        existingMatchesByTempId[q.tempId] = q.duplicateMeta;
        if (q.duplicateMeta.matchedExistingQuestionId) {
          matchedExistingIds.add(q.duplicateMeta.matchedExistingQuestionId);
        }
      }
    }

    const matchedExistingSummaries = existing.existingSummaries.filter((ex) =>
      matchedExistingIds.has(ex.id),
    );

    return apiSuccess({
      existingMatchesByTempId,
      existingBankCount: existing.existingSummaries.length,
      matchedExistingSummaries,
    });
  } catch (err) {
    return handleApiError(err);
  }
}
