// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  buildMinimalSyntheticDocxBuffer,
  buildParserSilentDropFixtures,
  buildSynthetic900LosslessValidBatch,
  buildSynthetic900RealisticBatch,
  createSyntheticMediaAttachment,
  makeSyntheticParsedOption,
  SYNTHETIC_FIXTURE_NOTICE,
} from "../../fixtures/lossless-import-900";
import { parseImportInput } from "@/lib/import/index";
import { detectBatchDuplicates } from "@/lib/import/duplicate-detector";
import {
  computeQuestionDuplicateFingerprint,
  validateImportBatch,
} from "@/lib/import/validator";
import { buildVercelSafeCommitChunks } from "@/lib/import/commit-chunker";
import {
  computeSmartReviewCounts,
  filterReviewQuestions,
} from "@/lib/import/review-classifier";
import type { ParsedQuestion } from "@/types/import";

// ---------------------------------------------------------------------------
// Stateful in-memory Supabase Postgres/Storage simulator for reproduction tests
// ---------------------------------------------------------------------------

type DbRow = Record<string, unknown>;

interface MockDbState {
  study_sets: DbRow[];
  study_set_members: DbRow[];
  questions: DbRow[];
  question_options: DbRow[];
  question_accepted_answers: DbRow[];
  tags: DbRow[];
  question_tags: DbRow[];
  media_assets: DbRow[];
  content_media_relations: DbRow[];
  import_batches: DbRow[];
  study_set_stats: DbRow[];
  user_preferences: DbRow[];
  temp_uploads: DbRow[];
  storageObjects: Map<string, Uint8Array>;
  mockTrace: string[];
  failNextInsertOnTable: {
    table: keyof Omit<
      MockDbState,
      "storageObjects" | "mockTrace" | "failNextInsertOnTable" | "nextIdCounter"
    >;
    errorMessage: string;
    remainingFailures: number;
  } | null;
  nextIdCounter: number;
}

function createInitialDbState(setId: string, ownerId: string): MockDbState {
  return {
    study_sets: [
      {
        id: setId,
        owner_id: ownerId,
        title: "Synthetic 900Q Study Set",
        description: null,
        visibility: "private",
        question_count: 0,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ],
    study_set_members: [],
    questions: [],
    question_options: [],
    question_accepted_answers: [],
    tags: [],
    question_tags: [],
    media_assets: [],
    content_media_relations: [],
    import_batches: [],
    study_set_stats: [],
    user_preferences: [],
    temp_uploads: [],
    storageObjects: new Map(),
    mockTrace: [],
    failNextInsertOnTable: null,
    nextIdCounter: 1,
  };
}

function makeUuid(n: number): string {
  const hex = n.toString(16).padStart(12, "0");
  return `00000000-0000-4000-8000-${hex}`;
}

function getColumnValue(row: DbRow, col: string): unknown {
  const arrowMatch = col.match(/^([a-zA-Z0-9_]+)->>([a-zA-Z0-9_]+)$/);
  if (arrowMatch) {
    const parent = row[arrowMatch[1]!] as Record<string, unknown> | null | undefined;
    return parent?.[arrowMatch[2]!];
  }
  return row[col];
}

function createStatefulSupabaseMock(state: MockDbState, currentUserId: string) {
  type TableKey = Exclude<
    keyof MockDbState,
    "storageObjects" | "mockTrace" | "failNextInsertOnTable" | "nextIdCounter"
  >;

  const attachRelations = (table: TableKey, rows: DbRow[], selectCols: string) => {
    if (table !== "questions") return rows.map((r) => ({ ...r }));
    const wantsOptions = selectCols.includes("question_options");
    const wantsAccepted = selectCols.includes("question_accepted_answers");
    const wantsMedia = selectCols.includes("content_media_relations");
    const wantsTags = selectCols.includes("question_tags");

    return rows.map((q) => {
      const copy: DbRow = { ...q };
      if (wantsOptions) {
        copy.question_options = state.question_options
          .filter((o) => o.question_id === q.id)
          .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0));
      }
      if (wantsAccepted) {
        copy.question_accepted_answers = state.question_accepted_answers.filter(
          (a) => a.question_id === q.id,
        );
      }
      if (wantsMedia) {
        copy.content_media_relations = state.content_media_relations
          .filter((m) => m.question_id === q.id)
          .map((rel) => ({
            ...rel,
            media_assets:
              state.media_assets.find((a) => a.id === rel.media_asset_id) ?? null,
          }));
      }
      if (wantsTags) {
        copy.question_tags = state.question_tags
          .filter((qt) => qt.question_id === q.id)
          .map((qt) => ({
            ...qt,
            tags: state.tags.find((t) => t.id === qt.tag_id) ?? null,
          }));
      }
      return copy;
    });
  };

  const makeBuilder = (table: TableKey) => {
    let op: "select" | "insert" | "update" | "upsert" | "delete" = "select";
    let selectCols = "*";
    let payload: unknown = null;
    const filters: Array<(row: DbRow) => boolean> = [];
    let orderSpec: { col: string; ascending: boolean } | null = null;
    let rangeSpec: { from: number; to: number } | null = null;
    let limitCount: number | null = null;
    let singleMode: "none" | "maybe" | "single" = "none";
    let upsertOnConflict = "";
    let wantReturnSelect = false;

    const getTableArray = (): DbRow[] => {
      if (!(table in state)) {
        (state as unknown as Record<string, DbRow[]>)[table] = [];
      }
      return state[table] as DbRow[];
    };

    const enforceDbCheckConstraints = (rowsToWrite: DbRow[]) => {
      if (table === "tags") {
        for (const r of rowsToWrite) {
          const name = String(r.name ?? "").trim();
          if (name.length < 1 || name.length > 50) {
            return {
              code: "23514",
              message: `new row for relation "tags" violates check constraint "tags_name_check" (length ${name.length})`,
            };
          }
        }
      }
      return null;
    };

    const execute = async (): Promise<{
      data: unknown;
      error: { code?: string; message: string } | null;
      count?: number;
    }> => {
      if (
        (op === "insert" || op === "upsert") &&
        state.failNextInsertOnTable &&
        state.failNextInsertOnTable.table === table &&
        state.failNextInsertOnTable.remainingFailures > 0
      ) {
        state.failNextInsertOnTable.remainingFailures -= 1;
        return {
          data: null,
          error: {
            code: "53300",
            message: state.failNextInsertOnTable.errorMessage,
          },
        };
      }

      const tbl = getTableArray();

      if (op === "select") {
        let matched = tbl.filter((r) => filters.every((fn) => fn(r)));
        if (orderSpec) {
          const { col, ascending } = orderSpec;
          matched = [...matched].sort((a, b) => {
            const av = getColumnValue(a, col);
            const bv = getColumnValue(b, col);
            if (av === bv) return 0;
            const cmp = String(av ?? "") < String(bv ?? "") ? -1 : 1;
            return ascending ? cmp : -cmp;
          });
        }
        const total = matched.length;
        if (rangeSpec) {
          matched = matched.slice(rangeSpec.from, rangeSpec.to + 1);
        } else if (limitCount !== null) {
          matched = matched.slice(0, limitCount);
        }
        const hydrated = attachRelations(table, matched, selectCols);
        if (singleMode === "maybe") {
          return { data: hydrated[0] ?? null, error: null, count: total };
        }
        if (singleMode === "single") {
          if (!hydrated[0]) {
            return {
              data: null,
              error: { code: "PGRST116", message: "Row not found" },
            };
          }
          return { data: hydrated[0], error: null, count: total };
        }
        return { data: hydrated, error: null, count: total };
      }

      if (op === "insert" || op === "upsert") {
        const inputRows = Array.isArray(payload)
          ? (payload as DbRow[])
          : [payload as DbRow];
        const constraintErr = enforceDbCheckConstraints(inputRows);
        if (constraintErr) {
          return { data: null, error: constraintErr };
        }

        const written: DbRow[] = [];
        for (const raw of inputRows) {
          const copy: DbRow = { ...raw };
          if (!copy.id) {
            copy.id = makeUuid(state.nextIdCounter++);
          }
          if (!copy.created_at) {
            copy.created_at = new Date().toISOString();
          }

          if (op === "upsert" && upsertOnConflict) {
            const conflictCols = upsertOnConflict.split(",").map((s) => s.trim());
            const existingIdx = tbl.findIndex((existing) =>
              conflictCols.every((c) => existing[c] === copy[c]),
            );
            if (existingIdx >= 0) {
              tbl[existingIdx] = {
                ...tbl[existingIdx],
                ...copy,
                id: tbl[existingIdx]!.id,
              };
              written.push(tbl[existingIdx]!);
              continue;
            }
          }

          tbl.push(copy);
          written.push(copy);
        }

        if (!wantReturnSelect) {
          return { data: null, error: null };
        }
        if (singleMode === "single" || singleMode === "maybe") {
          return { data: written[0] ?? null, error: null };
        }
        return { data: written, error: null };
      }

      if (op === "update") {
        const patch = (payload ?? {}) as DbRow;
        const updated: DbRow[] = [];
        for (let i = 0; i < tbl.length; i += 1) {
          if (filters.every((fn) => fn(tbl[i]!))) {
            tbl[i] = { ...tbl[i], ...patch };
            updated.push(tbl[i]!);
          }
        }
        if (!wantReturnSelect) return { data: null, error: null };
        if (singleMode === "maybe" || singleMode === "single") {
          return { data: updated[0] ?? null, error: null };
        }
        return { data: updated, error: null };
      }

      if (op === "delete") {
        const kept: DbRow[] = [];
        const removed: DbRow[] = [];
        for (const row of tbl) {
          if (filters.every((fn) => fn(row))) {
            removed.push(row);
          } else {
            kept.push(row);
          }
        }
        (state as unknown as Record<string, DbRow[]>)[table] = kept;
        if (table === "questions" && removed.length > 0) {
          const removedIds = new Set(removed.map((r) => r.id));
          state.question_options = state.question_options.filter(
            (o) => !removedIds.has(o.question_id),
          );
          state.question_accepted_answers =
            state.question_accepted_answers.filter(
              (a) => !removedIds.has(a.question_id),
            );
        }
        return { data: wantReturnSelect ? removed : null, error: null };
      }

      return { data: null, error: null };
    };

    const builder: Record<string, unknown> = {
      select(cols = "*") {
        if (op === "insert" || op === "update" || op === "upsert" || op === "delete") {
          wantReturnSelect = true;
        } else {
          op = "select";
        }
        selectCols = cols;
        return builder;
      },
      insert(rows: unknown) {
        op = "insert";
        payload = rows;
        return builder;
      },
      upsert(rows: unknown, opts?: { onConflict?: string }) {
        op = "upsert";
        payload = rows;
        upsertOnConflict = opts?.onConflict ?? "";
        return builder;
      },
      update(patch: unknown) {
        op = "update";
        payload = patch;
        return builder;
      },
      delete() {
        op = "delete";
        return builder;
      },
      eq(col: string, val: unknown) {
        filters.push((r) => getColumnValue(r, col) === val);
        return builder;
      },
      neq(col: string, val: unknown) {
        filters.push((r) => getColumnValue(r, col) !== val);
        return builder;
      },
      in(col: string, vals: unknown[]) {
        const set = new Set(vals);
        filters.push((r) => set.has(getColumnValue(r, col)));
        return builder;
      },
      is(col: string, val: unknown) {
        filters.push((r) => (getColumnValue(r, col) ?? null) === val);
        return builder;
      },
      not(col: string, _operator: string, val: unknown) {
        if (val === null) {
          filters.push((r) => getColumnValue(r, col) != null);
        }
        return builderProxy;
      },
      contains(col: string, val: Record<string, unknown>) {
        filters.push((r) => {
          const obj = (r[col] ?? {}) as Record<string, unknown>;
          return Object.entries(val).every(([k, v]) => obj[k] === v);
        });
        return builderProxy;
      },
      gt(col: string, val: unknown) {
        filters.push((r) => Number(getColumnValue(r, col)) > Number(val));
        return builderProxy;
      },
      gte(col: string, val: unknown) {
        filters.push((r) => Number(getColumnValue(r, col)) >= Number(val));
        return builderProxy;
      },
      lt(col: string, val: unknown) {
        filters.push((r) => Number(getColumnValue(r, col)) < Number(val));
        return builderProxy;
      },
      lte(col: string, val: unknown) {
        filters.push((r) => Number(getColumnValue(r, col)) <= Number(val));
        return builderProxy;
      },
      or() {
        return builderProxy;
      },
      ilike(col: string, pattern: string) {
        const needle = pattern.replace(/%/g, "").toLowerCase();
        filters.push((r) => String(getColumnValue(r, col) ?? "").toLowerCase().includes(needle));
        return builderProxy;
      },
      like(col: string, pattern: string) {
        const needle = pattern.replace(/%/g, "");
        filters.push((r) => String(getColumnValue(r, col) ?? "").includes(needle));
        return builderProxy;
      },
      match(query: Record<string, unknown>) {
        filters.push((r) => Object.entries(query).every(([k, v]) => r[k] === v));
        return builderProxy;
      },
      returns() {
        return builderProxy;
      },
      throwOnError() {
        return builderProxy;
      },
      abortSignal() {
        return builderProxy;
      },
      order(col: string, opts?: { ascending?: boolean }) {
        orderSpec = { col, ascending: opts?.ascending ?? true };
        return builderProxy;
      },
      range(from: number, to: number) {
        rangeSpec = { from, to };
        return builderProxy;
      },
      limit(n: number) {
        limitCount = n;
        return builderProxy;
      },
      maybeSingle() {
        singleMode = "maybe";
        state.mockTrace.push(`${table}.${op}.maybeSingle()`);
        return execute();
      },
      single() {
        singleMode = "single";
        state.mockTrace.push(`${table}.${op}.single()`);
        return execute();
      },
      then(
        onFulfilled?: (val: unknown) => unknown,
        onRejected?: (err: unknown) => unknown,
      ) {
        state.mockTrace.push(`${table}.${op}.then()`);
        return execute().then(onFulfilled, onRejected);
      },
    };

    const builderProxy: Record<string, unknown> = new Proxy(builder, {
      get(target, prop, receiver) {
        if (typeof prop === "string" && !(prop in target)) {
          state.mockTrace.push(`MISSING_BUILDER_PROP:${table}.${prop}`);
        }
        const val = Reflect.get(target, prop, receiver);
        if (typeof val === "function") {
          return (...args: unknown[]) => {
            const res = val.apply(target, args);
            return res === builder ? builderProxy : res;
          };
        }
        return val;
      },
    });

    return builderProxy;
  };

  return {
    auth: {
      async getUser() {
        return {
          data: {
            user: {
              id: currentUserId,
              email: "qa-repro@studyhub.local",
            },
          },
          error: null,
        };
      },
    },
    from(table: string) {
      return makeBuilder(table as TableKey);
    },
    async rpc(fnName: string, args?: Record<string, unknown>) {
      if (fnName === "recalculate_study_set_question_count") {
        const sid = args?.p_study_set_id ?? args?.study_set_id;
        const count = state.questions.filter(
          (q) => q.study_set_id === sid && !q.deleted_at,
        ).length;
        const target = state.study_sets.find((s) => s.id === sid);
        if (target) target.question_count = count;
        return { data: count, error: null };
      }
      if (fnName === "consume_temp_upload_bytes") {
        return { data: true, error: null };
      }
      return { data: null, error: null };
    },
    storage: {
      from(bucket: string) {
        return {
          async upload(path: string, data: Uint8Array) {
            state.storageObjects.set(`${bucket}/${path}`, data);
            return { data: { path }, error: null };
          },
          async remove(paths: string[]) {
            for (const p of paths) {
              state.storageObjects.delete(`${bucket}/${p}`);
            }
            return { data: paths, error: null };
          },
        };
      },
    },
  };
}

let activeDbState: MockDbState;
const MOCK_SET_ID = "11111111-1111-4111-8111-111111111111";
const MOCK_USER_ID = "22222222-2222-4222-8222-222222222222";

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => createStatefulSupabaseMock(activeDbState, MOCK_USER_ID),
  tryCreateClient: async () => createStatefulSupabaseMock(activeDbState, MOCK_USER_ID),
  isSupabaseConfigured: () => true,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => createStatefulSupabaseMock(activeDbState, MOCK_USER_ID),
  tryCreateAdminClient: () =>
    createStatefulSupabaseMock(activeDbState, MOCK_USER_ID),
  isSupabaseAdminConfigured: () => true,
}));

vi.mock("@/lib/security/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/security/rate-limit")>();
  return {
    ...actual,
    enforceRateLimit: async () => null,
    enforceDistributedRateLimit: async () => null,
    checkRateLimit: async () => ({
      allowed: true,
      remaining: 999,
      resetAt: Date.now() + 60_000,
    }),
    consumeRateLimit: async () => ({
      allowed: true,
      remaining: 999,
      resetAt: Date.now() + 60_000,
    }),
  };
});

vi.mock("next/cache", () => ({
  revalidateTag: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [],
    set: vi.fn(),
  }),
  headers: async () => new Headers(),
}));

const capturedApiErrors: string[] = [];

vi.mock("@/lib/security/errors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/security/errors")>();
  return {
    ...actual,
    handleApiError(err: unknown) {
      const desc =
        err instanceof Error ? `${err.name}: ${err.message}\n${err.stack}` : String(err);
      capturedApiErrors.push(desc);
      return actual.handleApiError(err);
    },
  };
});

async function postCommitChunk(body: Record<string, unknown>) {
  capturedApiErrors.length = 0;
  const { POST } = await import("@/app/api/import/commit/route");
  const req = new NextRequest("http://localhost:3000/api/import/commit", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const res = await POST(req);
  const json = await res.json();
  return {
    status: res.status,
    json,
    errLogs: [...capturedApiErrors],
    trace: [...activeDbState.mockTrace],
  };
}

function serializeQuestionsForCommitApi(questions: ParsedQuestion[]) {
  return questions.map((q) => ({
    tempId: q.tempId,
    index: q.index,
    questionType: q.questionType ?? "single_choice",
    prompt: q.prompt,
    options: q.options.map((opt) => ({
      id: opt.id,
      label: opt.label,
      content: opt.content,
      isCorrect: opt.isCorrect,
      detectedBy: opt.detectedBy,
      imageUrl: opt.imageUrl,
      media: opt.media,
    })),
    acceptedAnswers: q.acceptedAnswers,
    explanation: q.explanation,
    chapter: q.chapter,
    difficulty: q.difficulty,
    tags: q.tags,
    backText: q.backText,
    promptImageUrl: q.promptImageUrl,
    backImageUrl: q.backImageUrl,
    promptMedia: q.promptMedia,
    explanationMedia: q.explanationMedia,
  }));
}

describe("P0 Lossless Import Reproduction (Current Broken Baseline)", () => {
  beforeEach(() => {
    activeDbState = createInitialDbState(MOCK_SET_ID, MOCK_USER_ID);
  });

  it("BUG-1 [900Q silent cross-chunk & default skip loss]: default commit request (without explicit skip opt-out) preserves all 900 valid items including in-file, cross-chunk, and unhashed same-filename images", async () => {
    const dataset = buildSynthetic900LosslessValidBatch();
    expect(dataset.manifest.synthetic).toBe(true);
    expect(dataset.manifest.notice).toBe(SYNTHETIC_FIXTURE_NOTICE);
    expect(dataset.questions).toHaveLength(900);

    const chunks = buildVercelSafeCommitChunks(dataset.questions);
    expect(chunks.length).toBeGreaterThanOrEqual(2);

    const importSessionId = "33333333-3333-4333-8333-333333333001";

    for (let i = 0; i < chunks.length; i += 1) {
      const chunk = chunks[i]!;
      const { status, json, errLogs, trace } = await postCommitChunk({
        studySetId: MOCK_SET_ID,
        mode: "append",
        importSessionId,
        idempotencyKey: `${importSessionId}-chunk-${i}`,
        isFirstChunk: i === 0,
        isFinalChunk: i === chunks.length - 1,
        chunkIndex: i,
        totalChunks: chunks.length,
        totalDetectedOverall: dataset.questions.length,
        questions: serializeQuestionsForCommitApi(chunk),
      });
      expect(
        status,
        `Chunk ${i} failed: ${JSON.stringify(json)} | errLogs=${JSON.stringify(errLogs)} | trace=${JSON.stringify(trace)}`,
      ).toBe(200);
    }

    // LOSSLESS EXPECTATION: User clicked Import on 900 ready items with default policy (no skip opt-out);
    // all 900 items (including 15 exact in-file dupes, 20 cross-file dupes, and all image variants) must be stored.
    const storedPrompts = activeDbState.questions.map((q) => String(q.prompt));
    expect(storedPrompts.length).toBe(900);

    for (const crossDupePrompt of dataset.manifest.prompts.crossFileDuplicatePrompts) {
      const occurrences = storedPrompts.filter((p) => p === crossDupePrompt).length;
      expect(occurrences).toBeGreaterThanOrEqual(2);
    }
  });

  it("BUG-2 [Non-duplicate image filename fingerprint collision]: distinct PNGs sharing fileName='image.png' without precomputed contentHash collide and get falsely dropped", async () => {
    const prompt = "[SYN-IMG-COLLISION] Chọn kết luận đúng dựa trên ảnh chụp hiển vi đính kèm?";
    const q1: ParsedQuestion = {
      tempId: "bug2-q1",
      index: 0,
      questionType: "single_choice",
      prompt,
      options: [
        makeSyntheticParsedOption({
          questionKey: "bug2-q1",
          optIdx: 0,
          content: "Mẫu mô A",
          isCorrect: true,
        }),
        makeSyntheticParsedOption({
          questionKey: "bug2-q1",
          optIdx: 1,
          content: "Mẫu mô B",
          isCorrect: false,
        }),
      ],
      detectedBy: ["inline_answer_key"],
      difficulty: "medium",
      tags: [],
      issues: [],
      promptMedia: [
        createSyntheticMediaAttachment({
          id: "img-a",
          seed: 7701,
          fileName: "image.png",
        }),
      ],
    };
    const q2: ParsedQuestion = {
      tempId: "bug2-q2",
      index: 1,
      questionType: "single_choice",
      prompt,
      options: [
        makeSyntheticParsedOption({
          questionKey: "bug2-q2",
          optIdx: 0,
          content: "Mẫu mô A",
          isCorrect: true,
        }),
        makeSyntheticParsedOption({
          questionKey: "bug2-q2",
          optIdx: 1,
          content: "Mẫu mô B",
          isCorrect: false,
        }),
      ],
      detectedBy: ["inline_answer_key"],
      difficulty: "medium",
      tags: [],
      issues: [],
      promptMedia: [
        createSyntheticMediaAttachment({
          id: "img-b",
          seed: 9902,
          fileName: "image.png",
        }),
      ],
    };

    expect(q1.promptMedia![0]!.dataUrl).not.toBe(q2.promptMedia![0]!.dataUrl);

    const fp1 = computeQuestionDuplicateFingerprint({
      prompt: q1.prompt,
      promptImageUrl: q1.promptImageUrl,
      promptMedia: q1.promptMedia,
      options: q1.options,
    });
    const fp2 = computeQuestionDuplicateFingerprint({
      prompt: q2.prompt,
      promptImageUrl: q2.promptImageUrl,
      promptMedia: q2.promptMedia,
      options: q2.options,
    });
    expect(fp1).not.toBe(fp2);

    const analyzed = detectBatchDuplicates([q1, q2], []);
    expect(analyzed.questions[1]?.isDuplicate).toBe(false);

    const { status, json, errLogs } = await postCommitChunk({
      studySetId: MOCK_SET_ID,
      mode: "append",
      duplicatePolicy: "skip",
      idempotencyKey: "33333333-3333-4333-8333-333333333002-chunk-0",
      importBatchId: "33333333-3333-4333-8333-333333333002",
      chunkIndex: 0,
      totalChunks: 1,
      totalExpectedCount: 2,
      questions: serializeQuestionsForCommitApi([q1, q2]),
    });
    expect(
      status,
      `Commit failed: ${JSON.stringify(json)} | errLogs=${JSON.stringify(errLogs)}`,
    ).toBe(200);
    expect(activeDbState.questions).toHaveLength(2);
  });

  it("BUG-3 [Non-duplicate questionType fingerprint collision]: distinct non-choice question types with empty options and shared stem collide", () => {
    const qOrdering: ParsedQuestion = {
      tempId: "bug3-q1",
      index: 0,
      questionType: "ordering",
      prompt: "Thực hiện theo yêu cầu cấu hình bài tập sau:",
      options: [],
      detectedBy: [],
      difficulty: "medium",
      tags: [],
      issues: [],
    };
    const qMatching: ParsedQuestion = {
      tempId: "bug3-q2",
      index: 1,
      questionType: "matching",
      prompt: "Thực hiện theo yêu cầu cấu hình bài tập sau:",
      options: [],
      detectedBy: [],
      difficulty: "medium",
      tags: [],
      issues: [],
    };

    const analyzed = detectBatchDuplicates([qOrdering, qMatching], []);
    expect(analyzed.questions[1]?.isDuplicate).toBe(false);
  });

  it("BUG-4 [Partial sub-batch failure + idempotency trap]: child insert failure after questions insert permanently strands questions without options across retries", async () => {
    const batch: ParsedQuestion[] = [
      {
        tempId: "bug4-q1",
        index: 0,
        questionType: "single_choice",
        prompt: "[SYN-TX-1] Câu hỏi kiểm thử lỗi transaction 1?",
        options: [
          makeSyntheticParsedOption({ questionKey: "b4-1", optIdx: 0, content: "Đáp án A", isCorrect: true }),
          makeSyntheticParsedOption({ questionKey: "b4-1", optIdx: 1, content: "Đáp án B", isCorrect: false }),
          makeSyntheticParsedOption({ questionKey: "b4-1", optIdx: 2, content: "Đáp án C", isCorrect: false }),
          makeSyntheticParsedOption({ questionKey: "b4-1", optIdx: 3, content: "Đáp án D", isCorrect: false }),
        ],
        detectedBy: ["inline_answer_key"],
        difficulty: "medium",
        tags: [],
        issues: [],
      },
      {
        tempId: "bug4-q2",
        index: 1,
        questionType: "single_choice",
        prompt: "[SYN-TX-2] Câu hỏi kiểm thử lỗi transaction 2?",
        options: [
          makeSyntheticParsedOption({ questionKey: "b4-2", optIdx: 0, content: "Đáp án A", isCorrect: false }),
          makeSyntheticParsedOption({ questionKey: "b4-2", optIdx: 1, content: "Đáp án B", isCorrect: true }),
          makeSyntheticParsedOption({ questionKey: "b4-2", optIdx: 2, content: "Đáp án C", isCorrect: false }),
          makeSyntheticParsedOption({ questionKey: "b4-2", optIdx: 3, content: "Đáp án D", isCorrect: false }),
        ],
        detectedBy: ["inline_answer_key"],
        difficulty: "medium",
        tags: [],
        issues: [],
      },
    ];

    const payload = {
      studySetId: MOCK_SET_ID,
      mode: "append",
      duplicatePolicy: "keep_both",
      idempotencyKey: "33333333-3333-4333-8333-333333333003-chunk-0",
      importBatchId: "33333333-3333-4333-8333-333333333003",
      chunkIndex: 0,
      totalChunks: 1,
      totalExpectedCount: 2,
      questions: serializeQuestionsForCommitApi(batch),
    };

    activeDbState.failNextInsertOnTable = {
      table: "question_options",
      errorMessage: "Simulated transient network drop while writing question_options",
      remainingFailures: 1,
    };

    const attempt1 = await postCommitChunk(payload);
    expect(attempt1.status).toBeGreaterThanOrEqual(500);

    const attempt2 = await postCommitChunk(payload);
    expect(
      attempt2.status,
      `Retry response: ${JSON.stringify(attempt2.json)} | errLogs=${JSON.stringify(attempt2.errLogs)} | trace=${JSON.stringify(attempt2.trace)}`,
    ).toBe(200);

    expect(activeDbState.questions).toHaveLength(2);
    for (const q of activeDbState.questions) {
      const opts = activeDbState.question_options.filter(
        (o) => o.question_id === q.id,
      );
      expect(opts).toHaveLength(4);
    }
  });

  it("BUG-5 [Schema & DB cap mismatch]: valid 8,500-char prompt and 9-option question within StudyHub editor limits fail commit chunk, and 55-char tag breaks Postgres 50-char limit", async () => {
    const longPrompt = `Câu hỏi dài hợp lệ trong DB 10k: ${"x".repeat(8400)}`;
    const nineOptions = Array.from({ length: 9 }, (_, i) =>
      makeSyntheticParsedOption({
        questionKey: "b5-9opt",
        optIdx: i,
        content: `Lựa chọn ${i + 1}`,
        isCorrect: i === 0,
      }),
    );

    const { status, json, errLogs, trace } = await postCommitChunk({
      studySetId: MOCK_SET_ID,
      mode: "append",
      duplicatePolicy: "keep_both",
      idempotencyKey: "33333333-3333-4333-8333-333333333004-chunk-0",
      importBatchId: "33333333-3333-4333-8333-333333333004",
      chunkIndex: 0,
      totalChunks: 1,
      totalExpectedCount: 2,
      questions: serializeQuestionsForCommitApi([
        {
          tempId: "b5-q1",
          index: 0,
          questionType: "single_choice",
          prompt: longPrompt,
          options: [
            makeSyntheticParsedOption({ questionKey: "b5-1", optIdx: 0, content: "Đúng", isCorrect: true }),
            makeSyntheticParsedOption({ questionKey: "b5-1", optIdx: 1, content: "Sai", isCorrect: false }),
          ],
          detectedBy: ["inline_answer_key"],
          difficulty: "medium",
          tags: ["tag-vuot-nguong-50-ky-tu-cua-postgresql-check-constraint"],
          issues: [],
        },
        {
          tempId: "b5-q2",
          index: 1,
          questionType: "multiple_choice",
          prompt: "Câu hỏi 9 phương án hợp lệ trong Question Editor?",
          options: nineOptions,
          detectedBy: ["inline_answer_key"],
          difficulty: "medium",
          tags: [],
          issues: [],
        },
      ]),
    });

    expect(
      status,
      `Unexpected commit failure: ${JSON.stringify(json)} | errLogs=${JSON.stringify(errLogs)} | trace=${JSON.stringify(trace)}`,
    ).toBe(200);
    expect(activeDbState.questions).toHaveLength(2);
  });

  it("BUG-6 [Parser silent merges & truncation]: numbered '2.' after <2 options merges into Q1 (TXT & DOCX), and intermediate 'Đáp án' header drops trailing questions", async () => {
    const fixtures = buildParserSilentDropFixtures();

    const parsedMergeTxt = await parseImportInput({
      rawText: fixtures.numberedQuestionMergeTxt,
    });
    expect(parsedMergeTxt.questions).toHaveLength(2);
    expect(parsedMergeTxt.questions[1]?.prompt).toContain("định luật bảo toàn khối lượng");

    const docxBytes = await buildMinimalSyntheticDocxBuffer(
      fixtures.numberedQuestionMergeDocxParagraphs,
    );
    const parsedMergeDocx = await parseImportInput({
      fileName: "numbered-merge.docx",
      fileBytes: docxBytes,
    });
    expect(parsedMergeDocx.questions).toHaveLength(2);

    const parsedEarlyKey = await parseImportInput({
      rawText: fixtures.earlyAnswerKeyHeaderTxt,
      options: { formatOverride: "word_answer_key" },
    });
    expect(parsedEarlyKey.questions).toHaveLength(3);
    expect(parsedEarlyKey.questions.map((q) => q.prompt)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("đồng"),
        expect.stringContaining("kẽm"),
      ]),
    );
  });
});

describe("Baseline Performance Benchmarks (Synthetic 900Q Dataset)", () => {
  it("measures real parse, duplicate analysis, review classification/filter, and commit chunking timings on 900 questions", async () => {
    const realistic = buildSynthetic900RealisticBatch();
    expect(realistic.manifest.synthetic).toBe(true);
    expect(realistic.questions).toHaveLength(900);

    // 1. Real parse timing across all 3 raw files
    const parseStart = performance.now();
    const parsedPerFile: ParsedQuestion[] = [];
    const perFileParseMs: Record<string, number> = {};
    for (const file of realistic.files) {
      const fStart = performance.now();
      const parsed = await parseImportInput({
        rawText: file.content,
        fileName: file.fileName,
      });
      const fElapsed = performance.now() - fStart;
      perFileParseMs[file.fileName] = Number(fElapsed.toFixed(2));
      for (const q of parsed.questions) {
        parsedPerFile.push(q);
      }
    }
    const totalParseMs = performance.now() - parseStart;

    // 2. Duplicate analysis against 500-item existing bank + validation
    const existingBank500 = realistic.questions.slice(0, 500).map((q, idx) => ({
      id: `bank-${idx}`,
      prompt: q.prompt,
      fingerprint:
        computeQuestionDuplicateFingerprint({
          prompt: q.prompt,
          promptImageUrl: q.promptImageUrl,
          promptMedia: q.promptMedia,
          options: q.options,
        }) ?? "",
      normalizedPrompt: q.prompt.toLowerCase(),
      promptTokens: [],
    }));

    const dupStart = performance.now();
    const dupResult = detectBatchDuplicates(realistic.questions, existingBank500);
    const dupAnalysisMs = performance.now() - dupStart;

    const valStart = performance.now();
    const validated = validateImportBatch(dupResult.questions);
    const validationMs = performance.now() - valStart;

    // 3. Review counts + filtering across all 900 questions
    const filterStart = performance.now();
    const counts = computeSmartReviewCounts(validated.questions);
    const defaultFilteredCount = filterReviewQuestions(validated.questions).length;
    const searchFilteredCount = filterReviewQuestions(validated.questions, {
      searchQuery: "SYN-MULTIIMG",
    }).length;
    const reviewClassifyAndFilterMs = performance.now() - filterStart;

    // 4. Commit chunking timing (includes base64 multi-image payload sizing)
    const chunkStart = performance.now();
    const chunks = buildVercelSafeCommitChunks(realistic.questions);
    const commitChunkMs = performance.now() - chunkStart;

    const duplicateKindBreakdown: Record<string, number> = {};
    for (const q of validated.questions) {
      if (q.isDuplicate) {
        const k = q.duplicateMeta?.kind ?? "isDuplicateWithoutMeta";
        duplicateKindBreakdown[k] = (duplicateKindBreakdown[k] ?? 0) + 1;
      }
    }
    const sampleDupe = validated.questions.find(
      (q) => q.isDuplicate && !q.duplicateMeta,
    );

    const nonDupeCountedItem = validated.questions.find(
      (q) => computeSmartReviewCounts([q]).duplicates === 0,
    );
    const metrics = {
      synthetic: true,
      datasetTotal: realistic.questions.length,
      parsedCountFromRawFiles: parsedPerFile.length,
      perFileParseMs,
      totalParseMs: Number(totalParseMs.toFixed(2)),
      dupAnalysisWith500ExistingMs: Number(dupAnalysisMs.toFixed(2)),
      validationMs: Number(validationMs.toFixed(2)),
      reviewClassifyAndFilterMs: Number(reviewClassifyAndFilterMs.toFixed(2)),
      commitChunkMs: Number(commitChunkMs.toFixed(2)),
      commitChunkCount: chunks.length,
      dupResultIsDuplicateCount: dupResult.questions.filter((q) => q.isDuplicate).length,
      validatedIsDuplicateCount: validated.questions.filter((q) => q.isDuplicate).length,
      q0DuplicateMeta: validated.questions[0]?.duplicateMeta,
      q0IsDuplicate: validated.questions[0]?.isDuplicate,
      nonDupeCountedSamplePrompt: nonDupeCountedItem?.prompt.slice(0, 60),
      nonDupeCountedSampleIssues: nonDupeCountedItem?.issues.map((i) => i.code),
      smartReviewCounts: counts,
      duplicateKindBreakdown,
      q0Counts: computeSmartReviewCounts(validated.questions.slice(0, 1)),
      q440Counts: computeSmartReviewCounts(validated.questions.slice(440, 441)),
      sampleDupeWithoutMetaIssues: sampleDupe?.issues,
      defaultFilteredCount,
      searchFilteredMultiImg: searchFilteredCount,
    };

    console.info("[BASELINE_PERF_900Q]", JSON.stringify(metrics, null, 2));

    expect(parsedPerFile.length).toBeGreaterThan(800);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(counts.total).toBe(900);
  });
});
