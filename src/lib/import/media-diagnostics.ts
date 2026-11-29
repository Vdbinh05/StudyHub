import type { ParsedMediaAttachment, ParsedQuestion } from "@/types/import";
import { normalizeText } from "@/lib/import/text-utils";

export interface SuspectedMissingImageResult {
  suspected: boolean;
  matchedPhrase?: string;
  reason?: string;
}

export interface QuestionImageCounts {
  total: number;
  prompt: number;
  options: number;
  explanation: number;
  broken: number;
}

/**
 * Flat single-pass alternation (zero nested quantifiers -> guaranteed O(n) linear time)
 * matching explicit Vietnamese and English visual reference cues.
 * Uses Unicode letter/digit boundaries because JS `\b` only treats ASCII `[A-Za-z0-9_]` as word chars.
 */
const VISUAL_CUE_REGEX =
  /(?:^|[^\p{L}\p{N}])(hình\s+bên\s+dưới|hình\s+dưới\s+đây|hình\s+vẽ|hình\s+sau|hình\s+trên|sơ\s+đồ\s+bên\s+dưới|sơ\s+đồ\s+sau|biểu\s+đồ\s+sau|biểu\s+đồ\s+bên\s+dưới|quan\s+sát\s+hình|dựa\s+vào\s+hình|theo\s+hình|như\s+hình|xem\s+hình|trong\s+hình|hình\s+\d+|đồ\s+thị\s+sau|đồ\s+thị\s+bên\s+dưới|ảnh\s+sau|ảnh\s+bên\s+dưới|(?:figure|diagram|image|chart|graph)\s+(?:below|above|shown)|(?:see|refer\s+to)\s+(?:the\s+)?(?:figure|diagram)|fig\.\s*\d+)(?=$|[^\p{L}\p{N}])/iu;

function collectValidAttachmentKeys(
  attachments: readonly ParsedMediaAttachment[] | undefined,
): { count: number; keys: Set<string> } {
  const keys = new Set<string>();
  let count = 0;

  for (const item of attachments ?? []) {
    if (item.status === "broken") continue;
    count += 1;
    for (const candidate of [
      item.previewUrl,
      item.dataUrl,
      item.tempStoragePath,
      item.previewPath,
    ]) {
      const trimmed = candidate?.trim();
      if (trimmed) keys.add(trimmed);
    }
  }

  return { count, keys };
}

function countValidSlotImages(
  attachments: readonly ParsedMediaAttachment[] | undefined,
  legacyUrl: string | null | undefined,
): number {
  const { count, keys } = collectValidAttachmentKeys(attachments);
  const trimmedUrl = legacyUrl?.trim();
  if (trimmedUrl && !keys.has(trimmedUrl)) {
    return count + 1;
  }
  return count;
}

/**
 * Counts valid (`status !== "broken"`) images across prompt, options, and explanation
 * (deduplicating legacy URL fields against attachment arrays), plus broken attachments.
 */
export function countQuestionValidImages(
  q: ParsedQuestion,
): QuestionImageCounts {
  const prompt = countValidSlotImages(q.promptMedia, q.promptImageUrl);

  let options = 0;
  for (const opt of q.options ?? []) {
    options += countValidSlotImages(opt.media, opt.imageUrl);
  }

  const explanation = countValidSlotImages(q.explanationMedia, undefined);

  const seenBrokenIds = new Set<string>();
  let broken = 0;
  const recordBroken = (item: ParsedMediaAttachment) => {
    const key = item.id || `${item.rId}:${item.fileName}`;
    if (key && seenBrokenIds.has(key)) return;
    if (key) seenBrokenIds.add(key);
    broken += 1;
  };

  for (const item of q.brokenMedia ?? []) {
    recordBroken(item);
  }
  for (const item of q.promptMedia ?? []) {
    if (item.status === "broken") recordBroken(item);
  }
  for (const opt of q.options ?? []) {
    for (const item of opt.media ?? []) {
      if (item.status === "broken") recordBroken(item);
    }
  }
  for (const item of q.explanationMedia ?? []) {
    if (item.status === "broken") recordBroken(item);
  }

  return {
    total: prompt + options + explanation,
    prompt,
    options,
    explanation,
    broken,
  };
}

/**
 * Detects whether a question references visual content (Vietnamese/English cues)
 * while having zero valid images attached across prompt, options, explanation, and back.
 * Never treats visual keywords as a hard error.
 */
export function detectSuspectedMissingImage(
  q: Pick<
    ParsedQuestion,
    | "prompt"
    | "explanation"
    | "options"
    | "promptImageUrl"
    | "promptMedia"
    | "explanationMedia"
    | "backImageUrl"
    | "mediaReviewDismissed"
  >,
): SuspectedMissingImageResult {
  if (q.mediaReviewDismissed) {
    return { suspected: false };
  }

  const promptValid = countValidSlotImages(q.promptMedia, q.promptImageUrl);
  let optionsValid = 0;
  for (const opt of q.options ?? []) {
    optionsValid += countValidSlotImages(opt.media, opt.imageUrl);
  }
  const explanationValid = countValidSlotImages(q.explanationMedia, undefined);
  const backValid = q.backImageUrl?.trim() ? 1 : 0;

  if (promptValid + optionsValid + explanationValid + backValid > 0) {
    return { suspected: false };
  }

  const textSegments: string[] = [q.prompt];
  if (q.explanation) textSegments.push(q.explanation);
  for (const opt of q.options ?? []) {
    if (opt.content) textSegments.push(opt.content);
  }

  for (const segment of textSegments) {
    if (!segment) continue;
    const normalized = normalizeText(segment);
    const match = VISUAL_CUE_REGEX.exec(normalized);
    if (match?.[1]) {
      const matchedPhrase = match[1].replace(/\s+/g, " ").trim();
      return {
        suspected: true,
        matchedPhrase,
        reason: `Text references visual content ("${matchedPhrase}") but no image is attached.`,
      };
    }
  }

  return { suspected: false };
}

/**
 * Returns true if the question has broken images, uncertain/ambiguous media placement,
 * media-related parser/validation warnings, or an undismissed suspected-missing-image flag.
 */
export function hasQuestionMediaIssues(q: ParsedQuestion): boolean {
  const counts = countQuestionValidImages(q);
  if (counts.broken > 0 || q.ambiguousMedia) {
    return true;
  }

  for (const issue of q.issues ?? []) {
    if (
      issue.code === "AMBIGUOUS_MEDIA_MAPPING" ||
      issue.code === "BROKEN_OR_MISSING_IMAGE" ||
      issue.code === "EMBEDDED_IMAGE_SKIPPED"
    ) {
      return true;
    }
  }

  return Boolean(q.suspectedMissingImage && !q.mediaReviewDismissed);
}
