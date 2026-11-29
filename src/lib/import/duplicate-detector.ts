import type {
  DuplicateMatchKind,
  DuplicateScope,
  ImportValidationIssue,
  ImportValidationIssueCode,
  ParsedQuestion,
  QuestionDuplicateMeta,
} from "@/types/import";
import {
  generateStableId,
  normalizeForComparison,
  stripUtf8Bom,
} from "./text-utils";

export interface FingerprintMediaLike {
  contentHash?: string | null;
  storagePath?: string | null;
  tempStoragePath?: string | null;
  url?: string | null;
  previewUrl?: string | null;
  fileName?: string | null;
  rId?: string | null;
  status?: "valid" | "broken";
}

export interface FingerprintOptionLike {
  content: string;
  isCorrect: boolean;
  imageUrl?: string | null;
  media?: readonly FingerprintMediaLike[];
  mediaHashes?: readonly string[];
}

export interface FingerprintQuestionLike {
  prompt: string;
  promptImageUrl?: string | null;
  promptMedia?: readonly FingerprintMediaLike[];
  promptMediaHashes?: readonly string[];
  backText?: string | null;
  backImageUrl?: string | null;
  explanationMedia?: readonly FingerprintMediaLike[];
  explanationMediaHashes?: readonly string[];
  mediaHashes?: readonly string[];
  options?: readonly FingerprintOptionLike[];
  acceptedAnswers?: readonly { answerText: string }[];
}

export interface ExistingQuestionSummary extends FingerprintQuestionLike {
  id: string;
  position?: number;
  questionNumber?: number;
  fileName?: string;
}

export interface DuplicateGroupItem {
  kind: "batch" | "existing";
  tempId?: string;
  existingQuestionId?: string;
  questionNumber?: number;
  fileName: string;
  sheetName?: string | null;
  rowNumber?: number | null;
  pageNumber?: number | null;
  promptPreview: string;
  matchKind: DuplicateMatchKind;
  similarity: number;
  isExcluded?: boolean;
  mediaSignature: string;
}

export interface DuplicateGroup {
  groupId: string;
  kind: Exclude<DuplicateMatchKind, "none">;
  scope: DuplicateScope;
  similarity: number;
  reason: string;
  items: DuplicateGroupItem[];
}

export interface DuplicateDetectionOptions {
  /** When true, only matches against `existingBank` without flagging batch-internal pairs. */
  existingOnly?: boolean;
}

export interface DuplicateDetectionOutput {
  questions: ParsedQuestion[];
  duplicateGroups: DuplicateGroup[];
  exactCount: number;
  sameTextDifferentImageCount: number;
  nearDuplicateCount: number;
}

const LEADING_QUESTION_PREFIX_RE =
  /^(?:câu(?:\s+hỏi)?|question)\s*\d+\s*(?:[:.)\-–—]\s*|\s+|$)/iu;

const IMPORT_MEDIA_HASH_RE = /import-media\/([0-9a-f]{64})\./i;
const SIGNED_URL_PATH_RE = /[?&]path=([^&]+)/i;
const STORAGE_SIGN_URL_RE = /\/storage\/v1\/object\/sign\/([^?]+)/i;

const DUPLICATE_MANAGED_ISSUE_CODES = new Set<ImportValidationIssueCode>([
  "DUPLICATE_QUESTION_IN_BATCH",
  "NEAR_DUPLICATE_QUESTION",
  "SAME_TEXT_DIFFERENT_IMAGE",
]);

const MAX_INDEX_TOKENS_PER_ITEM = 8;
const MAX_BUCKET_CHECKS_PER_ITEM = 40;
const NEAR_DUP_LENGTH_RATIO_MIN = 0.65;
const NEAR_DUP_SIMILARITY_MIN = 0.82;

/**
 * Normalize question prompt for similarity & text-only comparisons:
 * strips UTF-8 BOM, applies Unicode NFC, lowercases, removes leading
 * `Câu \d+[:.)\-]` / `Question \d+[:.)\-]` prefixes, and collapses
 * punctuation and whitespace deterministically.
 */
export function normalizePromptForSimilarity(text: string): string {
  if (!text) return "";
  const cleaned = stripUtf8Bom(text)
    .normalize("NFC")
    .trim()
    .toLowerCase()
    .replace(LEADING_QUESTION_PREFIX_RE, "");

  return cleaned
    .replace(/\p{P}+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function canonicalizeMediaRef(raw: string | null | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";

  const tempHashMatch = IMPORT_MEDIA_HASH_RE.exec(trimmed);
  if (tempHashMatch?.[1]) {
    return tempHashMatch[1].toLowerCase();
  }

  if (trimmed.startsWith("/api/uploads/signed-url")) {
    const pathMatch = SIGNED_URL_PATH_RE.exec(trimmed);
    if (pathMatch?.[1]) {
      try {
        return decodeURIComponent(pathMatch[1]).trim().toLowerCase();
      } catch {
        return pathMatch[1].trim().toLowerCase();
      }
    }
  }

  const storageSignMatch = STORAGE_SIGN_URL_RE.exec(trimmed);
  if (storageSignMatch?.[1]) {
    try {
      return decodeURIComponent(storageSignMatch[1]).trim().toLowerCase();
    } catch {
      return storageSignMatch[1].trim().toLowerCase();
    }
  }

  return trimmed.toLowerCase();
}

function resolveAttachmentTokens(
  attachments: readonly FingerprintMediaLike[] | undefined,
  prehashed: readonly string[] | undefined,
  legacyUrl: string | null | undefined,
): string[] {
  const tokens: string[] = [];

  for (const h of prehashed ?? []) {
    const canon = canonicalizeMediaRef(h);
    if (canon) tokens.push(canon);
  }

  for (const m of attachments ?? []) {
    if (m.status === "broken") continue;
    const hashToken = m.contentHash?.trim().toLowerCase();
    if (hashToken) {
      tokens.push(hashToken);
      continue;
    }
    const fallback = canonicalizeMediaRef(
      m.storagePath ??
        m.tempStoragePath ??
        m.url ??
        m.previewUrl ??
        m.fileName ??
        m.rId,
    );
    if (fallback) {
      tokens.push(fallback);
    }
  }

  // Fall back to legacy URL when no attachment/relation hash represents this slot,
  // or when the legacy URL is an independent external https:// URL not represented by proxy/attachments.
  const trimmedLegacy = legacyUrl?.trim();
  if (trimmedLegacy) {
    const isInternalProxyOrInline =
      trimmedLegacy.startsWith("/api/uploads/signed-url") ||
      trimmedLegacy.startsWith("/docx-media/") ||
      trimmedLegacy.toLowerCase().startsWith("data:");
    if (tokens.length === 0 || (!isInternalProxyOrInline && (prehashed?.length ?? 0) === 0)) {
      const urlToken = canonicalizeMediaRef(trimmedLegacy);
      if (urlToken) tokens.push(urlToken);
    }
  }

  return Array.from(new Set(tokens)).sort();
}

function collectSlotMediaTokens(q: FingerprintQuestionLike): {
  promptTokens: string[];
  explanationTokens: string[];
  backTokens: string[];
  fallbackFlatTokens: string[];
  optionTokensList: string[][];
  hasAnyMedia: boolean;
} {
  const promptTokens = resolveAttachmentTokens(
    q.promptMedia,
    q.promptMediaHashes,
    q.promptImageUrl,
  );
  const explanationTokens = resolveAttachmentTokens(
    q.explanationMedia,
    q.explanationMediaHashes,
    undefined,
  );
  const backTokens = resolveAttachmentTokens(undefined, undefined, q.backImageUrl);

  const optionTokensList = (q.options ?? []).map((opt) =>
    resolveAttachmentTokens(opt.media, opt.mediaHashes, opt.imageUrl),
  );

  const slotCount =
    promptTokens.length +
    explanationTokens.length +
    backTokens.length +
    optionTokensList.reduce((sum, list) => sum + list.length, 0);

  const fallbackFlatTokens =
    slotCount === 0 && q.mediaHashes && q.mediaHashes.length > 0
      ? Array.from(
          new Set(q.mediaHashes.map((h) => canonicalizeMediaRef(h)).filter(Boolean)),
        ).sort()
      : [];

  const hasAnyMedia = slotCount > 0 || fallbackFlatTokens.length > 0;

  return {
    promptTokens,
    explanationTokens,
    backTokens,
    fallbackFlatTokens,
    optionTokensList,
    hasAnyMedia,
  };
}

/**
 * Deterministic sorted signature of SHA-256 hashes (preferring `m.contentHash`,
 * falling back to canonical `storagePath`/`url`/`fileName`/`rId`) across prompt,
 * options, explanation, and back media. Returns `""` when zero valid images exist.
 */
export function extractMediaHashSignature(q: FingerprintQuestionLike): string {
  const slots = collectSlotMediaTokens(q);
  if (!slots.hasAnyMedia) return "";

  const all = new Set<string>([
    ...slots.promptTokens,
    ...slots.explanationTokens,
    ...slots.backTokens,
    ...slots.fallbackFlatTokens,
  ]);
  for (const list of slots.optionTokensList) {
    for (const tok of list) {
      all.add(tok);
    }
  }

  return Array.from(all).sort().join("|");
}

/**
 * Compute a deterministic fingerprint over normalized prompt + sorted option contents
 * + correct answer contents (or acceptedAnswers/backText), completely IGNORING images.
 */
export function computeTextOnlyFingerprint(q: FingerprintQuestionLike): string {
  const normPrompt = normalizePromptForSimilarity(q.prompt);
  if (!normPrompt) return "";

  const textOptions = (q.options ?? [])
    .map((opt) => ({
      text: normalizeForComparison(opt.content),
      isCorrect: Boolean(opt.isCorrect),
    }))
    .filter((opt) => opt.text.length > 0);

  if (textOptions.length > 0) {
    const sortedOptions = textOptions
      .map((o) => o.text)
      .sort()
      .join("\u001f");
    const sortedCorrect = textOptions
      .filter((o) => o.isCorrect)
      .map((o) => o.text)
      .sort()
      .join("\u001f");
    return `textonly::choice::${normPrompt}::${sortedOptions}::${sortedCorrect}`;
  }

  const sortedAccepted = (q.acceptedAnswers ?? [])
    .map((a) => normalizeForComparison(a.answerText))
    .filter(Boolean)
    .sort()
    .join("\u001f");
  const normBack = normalizeForComparison(q.backText ?? "");
  return `textonly::text::${normPrompt}::${sortedAccepted || normBack}`;
}

/**
 * Compute exact duplicate fingerprint combining normalized text + exact image hash
 * signatures across prompt, options, explanation, and back media.
 * Produces a valid non-empty fingerprint even for image-only questions (`normPrompt === ""` with media).
 */
export function computeImageAwareFingerprint(q: FingerprintQuestionLike): string {
  const normPrompt = normalizeForComparison(q.prompt);
  const slots = collectSlotMediaTokens(q);

  if (!normPrompt && !slots.hasAnyMedia) {
    return "";
  }

  const promptMediaSig =
    slots.promptTokens.length > 0 ? `::pm[${slots.promptTokens.join(",")}]` : "";
  const explanationMediaSig =
    slots.explanationTokens.length > 0
      ? `::em[${slots.explanationTokens.join(",")}]`
      : "";
  const backMediaSig =
    slots.backTokens.length > 0 ? `::bi[${slots.backTokens.join(",")}]` : "";
  const fallbackMediaSig =
    slots.fallbackFlatTokens.length > 0
      ? `::mh[${slots.fallbackFlatTokens.join(",")}]`
      : "";

  const normalizedOptions = (q.options ?? [])
    .map((opt, idx) => {
      const text = normalizeForComparison(opt.content);
      const optMediaTokens = slots.optionTokensList[idx] ?? [];
      const mediaSig = optMediaTokens.join(",");
      const combined = mediaSig ? `${text}[img:${mediaSig}]` : text;
      return {
        text: combined,
        isCorrect: Boolean(opt.isCorrect),
      };
    })
    .filter((opt) => opt.text.length > 0);

  if (normalizedOptions.length > 0) {
    const sortedOptions = normalizedOptions
      .map((o) => o.text)
      .sort()
      .join("\u001f");
    const sortedCorrect = normalizedOptions
      .filter((o) => o.isCorrect)
      .map((o) => o.text)
      .sort()
      .join("\u001f");
    return `choice::${normPrompt}${promptMediaSig}${explanationMediaSig}${backMediaSig}${fallbackMediaSig}::${sortedOptions}::${sortedCorrect}`;
  }

  const sortedAccepted = (q.acceptedAnswers ?? [])
    .map((a) => normalizeForComparison(a.answerText))
    .filter(Boolean)
    .sort()
    .join("\u001f");
  const normBack = normalizeForComparison(q.backText ?? "");
  return `text::${normPrompt}${promptMediaSig}${explanationMediaSig}${backMediaSig}${fallbackMediaSig}::${sortedAccepted || normBack}`;
}

function buildTokenShingleSet(normalized: string): Set<string> {
  const tokens = normalized.split(" ").filter(Boolean);
  const shingles = new Set<string>();
  for (let i = 0; i < tokens.length; i += 1) {
    shingles.add(`u:${tokens[i]}`);
    if (i + 1 < tokens.length) {
      shingles.add(`b:${tokens[i]}\u0000${tokens[i + 1]}`);
    }
  }
  return shingles;
}

function computeDiceFromSets(setA: ReadonlySet<string>, setB: ReadonlySet<string>): number {
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  const [smaller, larger] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
  for (const s of smaller) {
    if (larger.has(s)) intersection += 1;
  }
  return (2 * intersection) / (setA.size + setB.size);
}

/**
 * Deterministic token unigram + bigram Dice similarity in `[0, 1]`.
 */
export function computeTokenShingleSimilarity(a: string, b: string): number {
  const normA = normalizePromptForSimilarity(a);
  const normB = normalizePromptForSimilarity(b);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;

  const setA = buildTokenShingleSet(normA);
  const setB = buildTokenShingleSet(normB);
  return computeDiceFromSets(setA, setB);
}

interface IndexedRecord {
  kind: "batch" | "existing";
  batchIndex: number;
  id: string;
  fileName: string;
  questionNumber: number;
  sheetName: string | null;
  rowNumber: number | null;
  pageNumber: number | null;
  promptPreview: string;
  imageAwareFp: string;
  textOnlyFp: string;
  mediaSig: string;
  normPrompt: string;
  shingles: Set<string>;
  uniqueTokens: string[];
  rareTokens: string[];
  optionTextJoined: string;
  hasTextOptions: boolean;
  isExcluded: boolean;
}

function truncatePreview(text: string, maxLen = 140): string {
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, maxLen - 1)}…`;
}

function buildOptionJoinedText(q: FingerprintQuestionLike): {
  joined: string;
  hasTextOptions: boolean;
} {
  const parts = (q.options ?? [])
    .map((o) => normalizePromptForSimilarity(o.content))
    .filter(Boolean)
    .sort();
  return {
    joined: parts.join(" "),
    hasTextOptions: parts.length >= 2,
  };
}

function makeIndexedRecordFromBatch(q: ParsedQuestion, idx: number): IndexedRecord {
  const normPrompt = normalizePromptForSimilarity(q.prompt);
  const optInfo = buildOptionJoinedText(q);
  const shingles = buildTokenShingleSet(normPrompt);
  const uniqueTokens = Array.from(new Set(normPrompt.split(" ").filter(Boolean)));
  const fileName = q.source?.fileName ?? "";
  const questionNumber =
    q.source?.questionIndexInFile ?? q.localQuestionNumber ?? idx + 1;

  return {
    kind: "batch",
    batchIndex: idx,
    id: q.tempId,
    fileName,
    questionNumber,
    sheetName: q.source?.sheetName ?? null,
    rowNumber: q.source?.rowNumber ?? null,
    pageNumber: q.source?.pageNumber ?? null,
    promptPreview:
      truncatePreview(q.prompt) || `[Image #${questionNumber}]`,
    imageAwareFp: computeImageAwareFingerprint(q),
    textOnlyFp: computeTextOnlyFingerprint(q),
    mediaSig: extractMediaHashSignature(q),
    normPrompt,
    shingles,
    uniqueTokens,
    rareTokens: [],
    optionTextJoined: optInfo.joined,
    hasTextOptions: optInfo.hasTextOptions,
    isExcluded: Boolean(q.excluded),
  };
}

function makeIndexedRecordFromExisting(
  ex: ExistingQuestionSummary,
  idx: number,
): IndexedRecord {
  const normPrompt = normalizePromptForSimilarity(ex.prompt);
  const optInfo = buildOptionJoinedText(ex);
  const shingles = buildTokenShingleSet(normPrompt);
  const uniqueTokens = Array.from(new Set(normPrompt.split(" ").filter(Boolean)));
  const questionNumber =
    ex.questionNumber ?? (typeof ex.position === "number" ? ex.position + 1 : idx + 1);

  return {
    kind: "existing",
    batchIndex: -1,
    id: ex.id,
    fileName: ex.fileName ?? "Existing Study Set",
    questionNumber,
    sheetName: null,
    rowNumber: null,
    pageNumber: null,
    promptPreview: truncatePreview(ex.prompt) || `[Existing #${questionNumber}]`,
    imageAwareFp: computeImageAwareFingerprint(ex),
    textOnlyFp: computeTextOnlyFingerprint(ex),
    mediaSig: extractMediaHashSignature(ex),
    normPrompt,
    shingles,
    uniqueTokens,
    rareTokens: [],
    optionTextJoined: optInfo.joined,
    hasTextOptions: optInfo.hasTextOptions,
    isExcluded: false,
  };
}

function resolveScope(anchor: IndexedRecord, target: IndexedRecord): DuplicateScope {
  if (anchor.kind === "existing") return "existing_bank";
  if (
    anchor.fileName &&
    target.fileName &&
    anchor.fileName !== target.fileName
  ) {
    return "cross_file";
  }
  return "same_file";
}

function toDuplicateGroupItem(
  rec: IndexedRecord,
  matchKind: DuplicateMatchKind,
  similarity: number,
): DuplicateGroupItem {
  return {
    kind: rec.kind,
    ...(rec.kind === "batch"
      ? { tempId: rec.id }
      : { existingQuestionId: rec.id }),
    questionNumber: rec.questionNumber,
    fileName: rec.fileName || "Current batch",
    sheetName: rec.sheetName,
    rowNumber: rec.rowNumber,
    pageNumber: rec.pageNumber,
    promptPreview: rec.promptPreview,
    matchKind,
    similarity,
    isExcluded: rec.isExcluded,
    mediaSignature: rec.mediaSig,
  };
}

function buildMatchReason(
  kind: Exclude<DuplicateMatchKind, "none">,
  scope: DuplicateScope,
  anchor: IndexedRecord,
  similarity: number,
): string {
  const locationLabel =
    scope === "existing_bank"
      ? `existing study set question #${anchor.questionNumber}`
      : anchor.fileName
        ? `${anchor.fileName} #${anchor.questionNumber}`
        : `question #${anchor.questionNumber}`;

  if (kind === "exact_duplicate") {
    return `Exact duplicate of ${locationLabel}.`;
  }
  if (kind === "same_text_different_image") {
    return `Same text as ${locationLabel}, but attached images differ (kept separately).`;
  }
  const pct = Math.round(similarity * 100);
  return `Near-duplicate (${pct}% text similarity) of ${locationLabel}.`;
}

/**
 * Multi-pass deterministic duplicate & near-duplicate detector across a batch of
 * parsed questions and optional existing study set questions:
 * - Pass 1 (O(N)): Exact image-aware match (`exact_duplicate`).
 * - Pass 2 (O(N)): Same text, different image (`same_text_different_image`, `similarity: 1.0`).
 * - Pass 3 (O(N * k) sub-linear inverted index, <= 8 rare tokens/item, <= 40 bucket checks):
 *   Near-duplicate (`near_duplicate`) with length ratio >= 0.65 and similarity >= 0.82.
 * Preserves input order and NEVER auto-deletes or auto-excludes any item.
 */
export function detectBatchDuplicates(
  questions: readonly ParsedQuestion[],
  existingBank: readonly ExistingQuestionSummary[] = [],
  options: DuplicateDetectionOptions = {},
): DuplicateDetectionOutput {
  if (questions.length === 0) {
    return {
      questions: [],
      duplicateGroups: [],
      exactCount: 0,
      sameTextDifferentImageCount: 0,
      nearDuplicateCount: 0,
    };
  }

  const existingOnly = Boolean(options.existingOnly);
  const existingRecords = existingBank.map((ex, idx) =>
    makeIndexedRecordFromExisting(ex, idx),
  );
  const batchRecords = questions.map((q, idx) =>
    makeIndexedRecordFromBatch(q, idx),
  );

  // Assign match results per batch index
  interface MatchAssignment {
    kind: Exclude<DuplicateMatchKind, "none">;
    scope: DuplicateScope;
    anchor: IndexedRecord;
    similarity: number;
    groupId: string;
    reason: string;
  }

  const assignments = new Array<MatchAssignment | null>(batchRecords.length).fill(
    null,
  );
  const groupsByKey = new Map<string, DuplicateGroup>();
  const groupOrder: DuplicateGroup[] = [];
  let groupCounter = 0;

  const ensureGroupAndAssign = (
    target: IndexedRecord,
    anchor: IndexedRecord,
    kind: Exclude<DuplicateMatchKind, "none">,
    similarity: number,
  ) => {
    const scope = resolveScope(anchor, target);
    const anchorKey = `${anchor.kind}:${anchor.id}:${kind}`;
    let group = groupsByKey.get(anchorKey);
    const reason = buildMatchReason(kind, scope, anchor, similarity);

    if (!group) {
      groupCounter += 1;
      group = {
        groupId: `dup-g-${groupCounter}`,
        kind,
        scope,
        similarity,
        reason,
        items: [toDuplicateGroupItem(anchor, "none", 1)],
      };
      groupsByKey.set(anchorKey, group);
      groupOrder.push(group);
    } else if (scope === "existing_bank") {
      group.scope = "existing_bank";
    } else if (group.scope === "same_file" && scope === "cross_file") {
      group.scope = "cross_file";
    }

    group.items.push(toDuplicateGroupItem(target, kind, similarity));
    assignments[target.batchIndex] = {
      kind,
      scope,
      anchor,
      similarity,
      groupId: group.groupId,
      reason,
    };
  };

  // --- Pass 1 (O(N)): Exact Image-Aware Match ---
  const existingExactMap = new Map<string, IndexedRecord>();
  for (const ex of existingRecords) {
    if (ex.imageAwareFp && !existingExactMap.has(ex.imageAwareFp)) {
      existingExactMap.set(ex.imageAwareFp, ex);
    }
  }

  const batchExactMap = new Map<string, IndexedRecord>();
  for (const rec of batchRecords) {
    if (!rec.imageAwareFp) continue;
    const exMatch = existingExactMap.get(rec.imageAwareFp);
    if (exMatch) {
      ensureGroupAndAssign(rec, exMatch, "exact_duplicate", 1);
      continue;
    }
    if (!existingOnly) {
      const batchMatch = batchExactMap.get(rec.imageAwareFp);
      if (batchMatch) {
        ensureGroupAndAssign(rec, batchMatch, "exact_duplicate", 1);
        continue;
      }
      batchExactMap.set(rec.imageAwareFp, rec);
    }
  }

  // --- Pass 2 (O(N)): Same Text, Different Image ---
  const existingTextMap = new Map<string, IndexedRecord>();
  for (const ex of existingRecords) {
    if (ex.textOnlyFp && !existingTextMap.has(ex.textOnlyFp)) {
      existingTextMap.set(ex.textOnlyFp, ex);
    }
  }

  const batchTextMap = new Map<string, IndexedRecord>();
  for (const rec of batchRecords) {
    if (assignments[rec.batchIndex] || !rec.textOnlyFp) continue;

    const exMatch = existingTextMap.get(rec.textOnlyFp);
    if (
      exMatch &&
      (rec.mediaSig !== "" || exMatch.mediaSig !== "") &&
      (rec.mediaSig !== exMatch.mediaSig || rec.imageAwareFp !== exMatch.imageAwareFp)
    ) {
      ensureGroupAndAssign(rec, exMatch, "same_text_different_image", 1);
      continue;
    }

    if (!existingOnly) {
      const batchMatch = batchTextMap.get(rec.textOnlyFp);
      if (
        batchMatch &&
        (rec.mediaSig !== "" || batchMatch.mediaSig !== "") &&
        (rec.mediaSig !== batchMatch.mediaSig ||
          rec.imageAwareFp !== batchMatch.imageAwareFp)
      ) {
        ensureGroupAndAssign(rec, batchMatch, "same_text_different_image", 1);
        continue;
      }
      if (!batchMatch) {
        batchTextMap.set(rec.textOnlyFp, rec);
      }
    }
  }

  // --- Pass 3 (sub-linear O(N * k) Rare-Token Inverted Index) ---
  const tokenFreq = new Map<string, number>();
  const allForFreq = [...existingRecords, ...batchRecords];
  for (const rec of allForFreq) {
    if (!rec.normPrompt) continue;
    for (const tok of rec.uniqueTokens) {
      tokenFreq.set(tok, (tokenFreq.get(tok) ?? 0) + 1);
    }
  }

  const assignRareTokens = (rec: IndexedRecord) => {
    if (rec.uniqueTokens.length === 0) {
      rec.rareTokens = [];
      return;
    }
    rec.rareTokens = rec.uniqueTokens
      .slice()
      .sort((a, b) => {
        const diff = (tokenFreq.get(a) ?? 0) - (tokenFreq.get(b) ?? 0);
        return diff !== 0 ? diff : a < b ? -1 : a > b ? 1 : 0;
      })
      .slice(0, MAX_INDEX_TOKENS_PER_ITEM);
  };

  for (const ex of existingRecords) assignRareTokens(ex);
  for (const rec of batchRecords) assignRareTokens(rec);

  const invertedIndex = new Map<string, IndexedRecord[]>();
  const insertIntoIndex = (rec: IndexedRecord) => {
    for (const tok of rec.rareTokens) {
      const bucket = invertedIndex.get(tok);
      if (bucket) bucket.push(rec);
      else invertedIndex.set(tok, [rec]);
    }
  };

  for (const ex of existingRecords) {
    if (ex.normPrompt && ex.rareTokens.length > 0) {
      insertIntoIndex(ex);
    }
  }

  const evaluatesNearDuplicate = (
    rec: IndexedRecord,
    cand: IndexedRecord,
  ): number | null => {
    if (!rec.normPrompt || !cand.normPrompt) return null;
    // If both are exact same text-only fingerprint without differing images, they wouldn't reach Pass 3
    // unless options differed; check option compatibility before calling generic stem near-dup.
    const maxLen = Math.max(rec.normPrompt.length, cand.normPrompt.length);
    const minLen = Math.min(rec.normPrompt.length, cand.normPrompt.length);
    if (maxLen === 0 || minLen / maxLen < NEAR_DUP_LENGTH_RATIO_MIN) {
      return null;
    }

    const promptSim = computeDiceFromSets(rec.shingles, cand.shingles);
    if (promptSim < NEAR_DUP_SIMILARITY_MIN) {
      return null;
    }

    // Prevent generic shared stems (e.g. "Select the correct statement:") with completely
    // distinct choice options from falsely triggering near_duplicate.
    if (rec.hasTextOptions && cand.hasTextOptions) {
      const optSim = computeTokenShingleSimilarity(
        rec.optionTextJoined,
        cand.optionTextJoined,
      );
      const combinedA = `${rec.normPrompt} ${rec.optionTextJoined}`;
      const combinedB = `${cand.normPrompt} ${cand.optionTextJoined}`;
      const combinedSim = computeDiceFromSets(
        buildTokenShingleSet(combinedA),
        buildTokenShingleSet(combinedB),
      );
      if (optSim < 0.3 && combinedSim < 0.72) {
        return null;
      }
    }

    return Math.round(promptSim * 1000) / 1000;
  };

  for (const rec of batchRecords) {
    if (!rec.normPrompt || rec.rareTokens.length === 0) continue;

    if (!assignments[rec.batchIndex]) {
      let checks = 0;
      const seenCandidateIds = new Set<string>();
      let bestMatch: { cand: IndexedRecord; sim: number } | null = null;

      outer: for (const tok of rec.rareTokens) {
        const bucket = invertedIndex.get(tok);
        if (!bucket) continue;
        for (const cand of bucket) {
          const candKey = `${cand.kind}:${cand.id}`;
          if (seenCandidateIds.has(candKey)) continue;
          seenCandidateIds.add(candKey);
          checks += 1;
          const sim = evaluatesNearDuplicate(rec, cand);
          if (sim !== null) {
            if (!bestMatch || sim > bestMatch.sim) {
              bestMatch = { cand, sim };
            }
          }
          if (checks >= MAX_BUCKET_CHECKS_PER_ITEM) {
            break outer;
          }
        }
      }

      if (bestMatch) {
        ensureGroupAndAssign(
          rec,
          bestMatch.cand,
          "near_duplicate",
          bestMatch.sim,
        );
      }
    }

    if (!existingOnly) {
      insertIntoIndex(rec);
    }
  }

  let exactCount = 0;
  let sameTextDifferentImageCount = 0;
  let nearDuplicateCount = 0;

  const updatedQuestions: ParsedQuestion[] = questions.map((q, idx) => {
    const match = assignments[idx];
    const preservedIssues = q.issues.filter(
      (issue) => !DUPLICATE_MANAGED_ISSUE_CODES.has(issue.code),
    );

    if (!match) {
      return {
        ...q,
        isDuplicate: false,
        duplicateMeta: undefined,
        issues: preservedIssues,
      };
    }

    const duplicateMeta: QuestionDuplicateMeta = {
      kind: match.kind,
      scope: match.scope,
      groupId: match.groupId,
      similarity: match.similarity,
      ...(match.anchor.kind === "batch"
        ? { matchedTempId: match.anchor.id }
        : { matchedExistingQuestionId: match.anchor.id }),
      matchedFileName: match.anchor.fileName || undefined,
      matchedQuestionNumber: match.anchor.questionNumber,
      reason: match.reason,
    };

    let issueCode: ImportValidationIssueCode;
    let severity: ImportValidationIssue["severity"];
    let isDuplicateFlag = false;

    if (match.kind === "exact_duplicate") {
      exactCount += 1;
      issueCode = "DUPLICATE_QUESTION_IN_BATCH";
      severity = "warning";
      isDuplicateFlag = true;
    } else if (match.kind === "same_text_different_image") {
      sameTextDifferentImageCount += 1;
      issueCode = "SAME_TEXT_DIFFERENT_IMAGE";
      severity = "info";
      isDuplicateFlag = false;
    } else {
      nearDuplicateCount += 1;
      issueCode = "NEAR_DUPLICATE_QUESTION";
      severity = "warning";
      isDuplicateFlag = false;
    }

    const dupIssue: ImportValidationIssue = {
      id: generateStableId(),
      code: issueCode,
      severity,
      questionIndex: idx,
      message: match.reason,
    };

    return {
      ...q,
      isDuplicate: isDuplicateFlag,
      duplicateMeta,
      issues: [...preservedIssues, dupIssue],
    };
  });

  return {
    questions: updatedQuestions,
    duplicateGroups: groupOrder,
    exactCount,
    sameTextDifferentImageCount,
    nearDuplicateCount,
  };
}
