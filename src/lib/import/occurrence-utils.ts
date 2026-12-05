import type {
  DuplicateMatchKind,
  DuplicateScope,
  ImportCommitQuestionItem,
  ImportSessionAccounting,
  ImportValidationStatus,
  OccurrenceCommitOutcome,
  ParsedMediaAttachment,
  ParsedQuestion,
  QuestionDuplicateFlags,
  QuestionDuplicateMeta,
  QuestionUserDecision,
} from "@/types/import";

/** Generate an immutable per-occurrence UUID v4 independent of content/media hashes. */
export function createOccurrenceId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.getRandomValues === "function"
  ) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Resolve canonical per-occurrence UUID (`occurrenceId`, falling back to legacy `tempId`). */
export function getOccurrenceId(
  q: Pick<ParsedQuestion, "occurrenceId" | "tempId">,
): string {
  const occ = typeof q.occurrenceId === "string" ? q.occurrenceId.trim() : "";
  if (occ.length > 0) return occ;
  return q.tempId;
}

/** Derive validation tier purely from `issues` (never silently modified by duplicate flags). */
export function getValidationStatus(
  q: Pick<ParsedQuestion, "validationStatus" | "issues">,
): ImportValidationStatus {
  if (q.issues?.some((issue) => issue.severity === "error")) {
    return "error";
  }
  if (q.issues?.some((issue) => issue.severity === "warning")) {
    return "warning";
  }
  if (
    q.validationStatus === "valid" ||
    q.validationStatus === "warning" ||
    q.validationStatus === "error"
  ) {
    return q.validationStatus;
  }
  return "valid";
}

/**
 * Resolve explicit user decision for an occurrence.
 * Lossless contract invariant: defaults to `{ action: "keep" }`.
 */
export function getUserDecision(
  q: Pick<ParsedQuestion, "userDecision" | "excluded">,
): QuestionUserDecision {
  if (q.userDecision) {
    if (q.userDecision.action === "exclude") {
      return {
        action: "exclude",
        reason: q.userDecision.reason ?? "manual",
      };
    }
    if (q.userDecision.action === "merge_into") {
      return {
        action: "merge_into",
        targetQuestionId: q.userDecision.targetQuestionId,
        targetOccurrenceId: q.userDecision.targetOccurrenceId,
      };
    }
    return { action: "keep" };
  }
  if (q.excluded === true) {
    return { action: "exclude", reason: "manual" };
  }
  return { action: "keep" };
}

/** Return a copy of `q` with `userDecision` and legacy `excluded` synchronized. */
export function withUserDecision(
  q: ParsedQuestion,
  decision: QuestionUserDecision,
): ParsedQuestion {
  const occurrenceId = getOccurrenceId(q);
  return {
    ...q,
    tempId: q.tempId || occurrenceId,
    occurrenceId,
    userDecision: decision,
    excluded: decision.action === "exclude",
  };
}

/** Build advisory `QuestionDuplicateFlags` from match references. */
export function buildDuplicateFlags(
  primaryMeta: QuestionDuplicateMeta | undefined,
  extraMatches: readonly QuestionDuplicateMeta[] = [],
  fingerprint?: string,
): QuestionDuplicateFlags {
  const allMatches: QuestionDuplicateMeta[] = [];
  const seenKey = new Set<string>();

  const pushMatch = (m: QuestionDuplicateMeta | undefined) => {
    if (!m || m.kind === "none") return;
    const normalized: QuestionDuplicateMeta = {
      ...m,
      matchedOccurrenceId: m.matchedOccurrenceId ?? m.matchedTempId,
      matchedTempId: m.matchedTempId ?? m.matchedOccurrenceId,
    };
    const key = [
      normalized.kind,
      normalized.scope ?? "",
      normalized.matchedOccurrenceId ?? "",
      normalized.matchedExistingQuestionId ?? "",
      normalized.groupId ?? "",
    ].join("|");
    if (seenKey.has(key)) return;
    seenKey.add(key);
    allMatches.push(normalized);
  };

  pushMatch(primaryMeta);
  for (const m of extraMatches) pushMatch(m);

  let isExactDuplicateInBatch = false;
  let isExactDuplicateInSet = false;
  let isNearDuplicate = false;
  let isSameTextDifferentImage = false;

  const inspect = (
    kind: DuplicateMatchKind | undefined,
    scope: DuplicateScope | undefined,
  ) => {
    if (!kind || kind === "none") return;
    if (kind === "exact_duplicate") {
      if (scope === "existing_bank") {
        isExactDuplicateInSet = true;
      } else {
        isExactDuplicateInBatch = true;
      }
    } else if (kind === "near_duplicate") {
      isNearDuplicate = true;
    } else if (kind === "same_text_different_image") {
      isSameTextDifferentImage = true;
    }
  };

  for (const m of allMatches) {
    inspect(m.kind, m.scope);
  }

  return {
    isExactDuplicateInBatch,
    isExactDuplicateInSet,
    isNearDuplicate,
    isSameTextDifferentImage,
    fingerprint,
    matches: allMatches,
  };
}

function collectMediaTempPaths(
  media: readonly ParsedMediaAttachment[] | undefined,
  out: Set<string>,
): void {
  if (!media) return;
  for (const item of media) {
    const p = item.tempStoragePath?.trim();
    if (p) out.add(p);
  }
}

/** Extract all non-empty temporary storage paths referenced by an occurrence. */
export function extractRetainedTempPaths(
  q: Pick<ParsedQuestion, "promptMedia" | "explanationMedia" | "options">,
): string[] {
  const paths = new Set<string>();
  collectMediaTempPaths(q.promptMedia, paths);
  collectMediaTempPaths(q.explanationMedia, paths);
  for (const opt of q.options ?? []) {
    collectMediaTempPaths(opt.media, paths);
  }
  return Array.from(paths);
}

export function truncatePromptSnippet(
  text: string | null | undefined,
  maxLen = 200,
): string {
  if (!text) return "";
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxLen - 1))}…`;
}

/**
 * Convert a `ParsedQuestion` into the `/api/import/commit` payload item.
 * When `decision.action === "exclude"` or (`validationStatus === "error"` and not `"merge_into"`),
 * emits a lightweight stub (preserving `occurrenceId`, `promptSnippet`, `stubIssueCodes`, and `retainedTempPaths`,
 * omitting heavy media) so 100% of detected occurrences can be accounted for server-side under Vercel size caps.
 */
export function toCommitQuestionPayload(
  q: ParsedQuestion,
  occurrenceIndex: number,
  forceMode?: "full" | "stub",
): ImportCommitQuestionItem {
  const occurrenceId = getOccurrenceId(q);
  const validationStatus = getValidationStatus(q);
  const userDecision = getUserDecision(q);
  const retainedTempPaths = extractRetainedTempPaths(q);

  const shouldStub =
    forceMode === "stub" ||
    (forceMode !== "full" &&
      (userDecision.action === "exclude" ||
        (validationStatus === "error" && userDecision.action !== "merge_into")));

  const resolvedDuplicateFlags =
    q.duplicateFlags ??
    (q.duplicateMeta ? buildDuplicateFlags(q.duplicateMeta) : undefined);

  const compactDuplicateFlags = resolvedDuplicateFlags
    ? {
        isExactDuplicateInBatch: resolvedDuplicateFlags.isExactDuplicateInBatch,
        isExactDuplicateInSet: resolvedDuplicateFlags.isExactDuplicateInSet,
        isNearDuplicate: resolvedDuplicateFlags.isNearDuplicate,
        isSameTextDifferentImage: resolvedDuplicateFlags.isSameTextDifferentImage,
        fingerprint: resolvedDuplicateFlags.fingerprint,
        matches: resolvedDuplicateFlags.matches.slice(0, 5),
      }
    : undefined;

  if (shouldStub) {
    const snippet = truncatePromptSnippet(q.prompt, 200);
    const blockingIssues = (q.issues ?? []).filter(
      (iss) => iss.severity === "error",
    );
    const stubIssueCodes =
      blockingIssues.length > 0
        ? blockingIssues.map((iss) => iss.code)
        : undefined;
    const stubReasonDetail =
      blockingIssues.length > 0
        ? truncatePromptSnippet(
            blockingIssues.map((iss) => iss.message).join(" "),
            320,
          )
        : undefined;

    return {
      tempId: occurrenceId,
      occurrenceId,
      occurrenceIndex,
      isStub: true,
      ...(snippet ? { promptSnippet: snippet } : {}),
      ...(stubIssueCodes ? { stubIssueCodes } : {}),
      ...(stubReasonDetail ? { stubReasonDetail } : {}),
      retainedTempPaths,
      questionType: q.questionType,
      prompt: "",
      options: [],
      sourceFormat: q.source?.sourceFormat,
      sourceFileName: q.source?.fileName,
      source: q.source
        ? {
            fileName: q.source.fileName,
            sourceFormat: q.source.sourceFormat,
            questionIndexInFile: q.source.questionIndexInFile,
          }
        : undefined,
      validationStatus,
      userDecision,
      excluded: userDecision.action === "exclude",
      duplicateFlags: compactDuplicateFlags,
    };
  }

  return {
    tempId: occurrenceId,
    occurrenceId,
    occurrenceIndex,
    isStub: false,
    retainedTempPaths,
    questionType: q.questionType,
    prompt: q.prompt,
    promptRich: q.promptRich ?? null,
    promptImageUrl: q.promptImageUrl ?? null,
    promptMedia: (q.promptMedia ?? []).filter((m) => m.status !== "broken"),
    backText: q.backText ?? null,
    backRich: q.backRich ?? null,
    backImageUrl: q.backImageUrl ?? null,
    explanation: q.explanation ?? null,
    explanationRich: q.explanationRich ?? null,
    explanationMedia: (q.explanationMedia ?? []).filter(
      (m) => m.status !== "broken",
    ),
    hint: q.hint ?? null,
    hintRich: q.hintRich ?? null,
    chapter: q.chapter ?? null,
    difficulty: q.difficulty,
    tags: q.tags,
    options: (q.options ?? []).map((opt) => ({
      id: opt.id,
      label: opt.label,
      content: opt.content,
      contentRich: opt.contentRich ?? null,
      isCorrect: opt.isCorrect,
      imageUrl: opt.imageUrl ?? null,
      mediaId: opt.mediaId ?? null,
      imageAlt: opt.imageAlt ?? null,
      media: (opt.media ?? []).filter((m) => m.status !== "broken"),
    })),
    acceptedAnswers: q.acceptedAnswers ?? [],
    audioMediaId: q.audioMediaId ?? null,
    audioUrl: q.audioUrl ?? null,
    audioTranscript: q.audioTranscript ?? null,
    passageId: q.passageId ?? null,
    diagramId: q.diagramId ?? null,
    typePayload: q.typePayload ?? null,
    detectedBy: q.detectedBy,
    sourceFormat: q.source?.sourceFormat,
    sourceFileName: q.source?.fileName,
    source: q.source,
    validationStatus,
    userDecision,
    excluded: false,
    duplicateFlags: compactDuplicateFlags,
    sourceMetadata: q.sourceMetadata,
  };
}

export function createEmptySessionAccounting(): ImportSessionAccounting {
  return {
    detected: 0,
    persisted: 0,
    excluded: 0,
    consolidated: 0,
    pendingCorrection: 0,
    failed: 0,
  };
}

export function summarizeOutcomesAccounting(
  outcomes: readonly OccurrenceCommitOutcome[],
): ImportSessionAccounting {
  const acc = createEmptySessionAccounting();
  acc.detected = outcomes.length;
  for (const outcome of outcomes) {
    switch (outcome.persistenceResult) {
      case "persisted":
        acc.persisted += 1;
        break;
      case "excluded":
        acc.excluded += 1;
        break;
      case "consolidated":
        acc.consolidated += 1;
        break;
      case "pending_correction":
        acc.pendingCorrection += 1;
        break;
      case "failed":
        acc.failed += 1;
        break;
    }
  }
  return acc;
}

export function isAccountingBalanced(acc: ImportSessionAccounting): boolean {
  return (
    acc.detected ===
    acc.persisted +
      acc.excluded +
      acc.consolidated +
      acc.pendingCorrection +
      acc.failed
  );
}

/** Sanitize diagnostic codes so raw SQL, URLs, tokens, or user content never leak. */
export function sanitizeDiagnosticErrorCode(
  code: unknown,
  fallback = "UNKNOWN_ERROR",
): string {
  if (typeof code !== "string") return fallback;
  const cleaned = code
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 64);
  return cleaned || fallback;
}
