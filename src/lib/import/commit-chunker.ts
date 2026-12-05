import type {
  ImportCommitQuestionItem,
  ParsedMediaAttachment,
  ParsedQuestion,
} from "@/types/import";
import {
  getOccurrenceId,
  getUserDecision,
  toCommitQuestionPayload,
} from "./occurrence-utils";

/** Safe JSON body cap per `/api/import/commit` chunk on Vercel Hobby (hard platform cap: 4.5 MB). */
export const VERCEL_SAFE_COMMIT_CHUNK_BYTES = 2_500_000;

/** Maximum questions per `/api/import/commit` chunk for fast Postgres batch inserts. */
export const MAX_COMMIT_QUESTIONS_PER_CHUNK = 500;

const utf8ByteLength = (str: string | null | undefined): number => {
  if (!str) return 0;
  // Conservative UTF-8 byte estimate + worst-case JSON escape expansion margin
  let bytes = 0;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code === 0x22 || code === 0x5c || code < 0x20) {
      bytes += 2;
    } else if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
};

function estimateMediaAttachmentBytes(m: ParsedMediaAttachment): number {
  return (
    220 +
    utf8ByteLength(m.id) +
    utf8ByteLength(m.rId) +
    utf8ByteLength(m.fileName) +
    utf8ByteLength(m.mimeType) +
    utf8ByteLength(m.previewPath) +
    utf8ByteLength(m.previewUrl) +
    utf8ByteLength(m.thumbUrl) +
    utf8ByteLength(m.tempStoragePath) +
    utf8ByteLength(m.contentHash) +
    utf8ByteLength(m.errorReason) +
    utf8ByteLength(m.dataUrl) +
    utf8ByteLength(m.alt)
  );
}

function estimateJsonValueBytes(value: unknown): number {
  if (value === null || value === undefined) return 4;
  if (typeof value === "string") return utf8ByteLength(value) + 2;
  if (typeof value === "number" || typeof value === "boolean") return 8;
  try {
    return utf8ByteLength(JSON.stringify(value));
  } catch {
    return 128;
  }
}

/**
 * Estimates serialized JSON byte size for a single `ParsedQuestion` or `ImportCommitQuestionItem`
 * including Vietnamese UTF-8 text, options, metadata, rich text, diagnostics, and embedded preview media.
 */
export function estimateQuestionPayloadBytes(
  q: ParsedQuestion | ImportCommitQuestionItem,
): number {
  let bytes = 480; // JSON keys & occurrence metadata overhead
  bytes += utf8ByteLength(q.tempId);
  bytes += utf8ByteLength(q.occurrenceId);
  bytes += utf8ByteLength(q.prompt);
  if ("promptSnippet" in q && q.promptSnippet) {
    bytes += utf8ByteLength(q.promptSnippet);
  }
  if ("stubReasonDetail" in q && q.stubReasonDetail) {
    bytes += utf8ByteLength(q.stubReasonDetail);
  }
  bytes += utf8ByteLength(q.chapter);
  bytes += utf8ByteLength(q.promptImageUrl);
  bytes += utf8ByteLength(q.backText);
  bytes += utf8ByteLength(q.backImageUrl);
  bytes += utf8ByteLength(q.explanation);
  bytes += utf8ByteLength(q.hint);
  bytes += utf8ByteLength(q.audioUrl);
  bytes += utf8ByteLength(q.audioTranscript);

  if (q.promptRich) bytes += estimateJsonValueBytes(q.promptRich);
  if (q.backRich) bytes += estimateJsonValueBytes(q.backRich);
  if (q.explanationRich) bytes += estimateJsonValueBytes(q.explanationRich);
  if (q.hintRich) bytes += estimateJsonValueBytes(q.hintRich);
  if (q.typePayload) bytes += estimateJsonValueBytes(q.typePayload);
  if (q.sourceMetadata) bytes += estimateJsonValueBytes(q.sourceMetadata);
  if (q.userDecision) bytes += estimateJsonValueBytes(q.userDecision);
  if (q.duplicateFlags) bytes += estimateJsonValueBytes(q.duplicateFlags);

  for (const tag of q.tags ?? []) {
    bytes += utf8ByteLength(tag) + 6;
  }

  for (const det of q.detectedBy ?? []) {
    bytes += utf8ByteLength(det) + 4;
  }

  if ("retainedTempPaths" in q && Array.isArray(q.retainedTempPaths)) {
    for (const p of q.retainedTempPaths) {
      bytes += utf8ByteLength(p) + 6;
    }
  }

  if ("source" in q && q.source) {
    bytes +=
      220 +
      utf8ByteLength(q.source.fileName) +
      utf8ByteLength(q.source.sheetName) +
      utf8ByteLength(q.source.batchId) +
      utf8ByteLength(q.source.fileId);
  }

  if ("issues" in q && Array.isArray(q.issues)) {
    for (const issue of q.issues) {
      bytes +=
        96 +
        utf8ByteLength(issue.id) +
        utf8ByteLength(issue.code) +
        utf8ByteLength(issue.message) +
        utf8ByteLength(issue.details);
    }
  }

  if ("duplicateMeta" in q && q.duplicateMeta) {
    bytes += estimateJsonValueBytes(q.duplicateMeta);
  }
  if ("rawSource" in q && q.rawSource) {
    bytes += utf8ByteLength(q.rawSource);
  }

  for (const m of q.promptMedia ?? []) {
    bytes += estimateMediaAttachmentBytes(m);
  }

  for (const m of q.explanationMedia ?? []) {
    bytes += estimateMediaAttachmentBytes(m);
  }

  if ("brokenMedia" in q && Array.isArray(q.brokenMedia)) {
    for (const m of q.brokenMedia) {
      bytes += estimateMediaAttachmentBytes(m);
    }
  }

  for (const opt of q.options ?? []) {
    bytes +=
      160 +
      utf8ByteLength(opt.id) +
      utf8ByteLength(opt.label) +
      utf8ByteLength(opt.content) +
      utf8ByteLength(opt.imageUrl) +
      utf8ByteLength(opt.imageAlt);
    if (opt.contentRich) bytes += estimateJsonValueBytes(opt.contentRich);
    if ("detectedBy" in opt && Array.isArray(opt.detectedBy)) {
      bytes += opt.detectedBy.length * 24;
    }
    if ("formatting" in opt && opt.formatting) {
      bytes += estimateJsonValueBytes(opt.formatting);
    }
    for (const m of opt.media ?? []) {
      bytes += estimateMediaAttachmentBytes(m);
    }
  }

  for (const acc of q.acceptedAnswers ?? []) {
    bytes += 64 + utf8ByteLength(acc.answerText);
  }

  return Math.ceil(bytes * 1.05);
}

/** Estimate exact byte overhead for non-question metadata on `/api/import/commit`. */
export function estimateCommitPayloadBytes(value: unknown): number {
  if (value === null || value === undefined) return 0;
  return estimateJsonValueBytes(value);
}

/**
 * Splits questions into ordered commit chunks guaranteed to stay within BOTH
 * `maxChunkBytes` (default `2.5 MB`, safely below Vercel Hobby's 4.5 MB limit)
 * AND `maxQuestionsPerChunk` (default `500`) across ALL import formats.
 */
export function buildVercelSafeCommitChunks(
  questions: readonly ParsedQuestion[],
  options?: {
    maxChunkBytes?: number;
    maxQuestionsPerChunk?: number;
    extraEnvelopeBytes?: number;
  },
): ParsedQuestion[][] {
  if (questions.length === 0) return [];
  const maxBytes = options?.maxChunkBytes ?? VERCEL_SAFE_COMMIT_CHUNK_BYTES;
  const maxCount =
    options?.maxQuestionsPerChunk ?? MAX_COMMIT_QUESTIONS_PER_CHUNK;
  const baseOverhead = Math.max(
    2048,
    2048 + (options?.extraEnvelopeBytes ?? 0),
  );

  const chunks: ParsedQuestion[][] = [];
  let current: ParsedQuestion[] = [];
  let currentBytes = baseOverhead;

  for (const q of questions) {
    const qBytes = estimateQuestionPayloadBytes(q);
    if (
      current.length > 0 &&
      (current.length >= maxCount || currentBytes + qBytes > maxBytes)
    ) {
      chunks.push(current);
      current = [];
      currentBytes = baseOverhead;
    }
    current.push(q);
    currentBytes += qBytes;
  }

  if (current.length > 0) {
    chunks.push(current);
  }

  return chunks;
}

export interface LosslessCommitChunk {
  chunkIndex: number;
  items: ImportCommitQuestionItem[];
  estimatedBytes: number;
}

/**
 * Order occurrences so any in-batch `merge_into.targetOccurrenceId` is placed BEFORE
 * occurrences referencing it (breaking cross-chunk dependency failures), convert excluded
 * and `pending_correction` occurrences into compact stubs, and pack into strict <= 2.5 MB chunks.
 */
export function buildLosslessCommitChunks(
  questions: readonly ParsedQuestion[],
  options?: {
    maxChunkBytes?: number;
    maxQuestionsPerChunk?: number;
    extraEnvelopeBytes?: number;
  },
): LosslessCommitChunk[] {
  if (questions.length === 0) return [];

  const indexed = questions.map((q, idx) => ({
    q,
    occurrenceIndex: q.occurrenceIndex ?? idx,
    occurrenceId: getOccurrenceId(q),
    decision: getUserDecision(q),
  }));

  const byId = new Map<string, (typeof indexed)[number]>();
  for (const entry of indexed) {
    byId.set(entry.occurrenceId, entry);
  }

  // Deterministic topological pass: visit targetOccurrenceId dependencies first (cycle-safe).
  const ordered: (typeof indexed)[number][] = [];
  const state = new Map<string, 1 | 2>(); // 1 = visiting, 2 = visited

  const visit = (entry: (typeof indexed)[number]) => {
    const existing = state.get(entry.occurrenceId);
    if (existing === 2 || existing === 1) return;
    state.set(entry.occurrenceId, 1);

    if (
      entry.decision.action === "merge_into" &&
      entry.decision.targetOccurrenceId
    ) {
      const target = byId.get(entry.decision.targetOccurrenceId);
      if (target) {
        visit(target);
      }
    }

    state.set(entry.occurrenceId, 2);
    ordered.push(entry);
  };

  for (const entry of indexed) {
    visit(entry);
  }

  const payloads = ordered.map((entry) =>
    toCommitQuestionPayload(entry.q, entry.occurrenceIndex),
  );

  const maxBytes = options?.maxChunkBytes ?? VERCEL_SAFE_COMMIT_CHUNK_BYTES;
  const maxCount =
    options?.maxQuestionsPerChunk ?? MAX_COMMIT_QUESTIONS_PER_CHUNK;
  const baseOverhead = Math.max(
    4096,
    4096 + (options?.extraEnvelopeBytes ?? 0),
  );

  const chunks: LosslessCommitChunk[] = [];
  let current: ImportCommitQuestionItem[] = [];
  let currentBytes = baseOverhead;

  for (const item of payloads) {
    const itemBytes = estimateQuestionPayloadBytes(item);
    if (
      current.length > 0 &&
      (current.length >= maxCount || currentBytes + itemBytes > maxBytes)
    ) {
      chunks.push({
        chunkIndex: chunks.length,
        items: current,
        estimatedBytes: currentBytes,
      });
      current = [];
      currentBytes = baseOverhead;
    }
    current.push(item);
    currentBytes += itemBytes;
  }

  if (current.length > 0) {
    chunks.push({
      chunkIndex: chunks.length,
      items: current,
      estimatedBytes: currentBytes,
    });
  }

  return chunks;
}
