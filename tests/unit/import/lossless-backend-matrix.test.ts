// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { parseImportInput } from "@/lib/import/index";
import { getImportFormatGroup } from "@/lib/import/detector";
import { validateQueuedFiles } from "@/lib/import/batch-orchestrator";
import {
  computeImageAwareFingerprint,
  detectBatchDuplicates,
} from "@/lib/import/duplicate-detector";
import { computeQuestionDuplicateFingerprint } from "@/lib/import/validator";
import { buildLosslessCommitChunks } from "@/lib/import/commit-chunker";
import { withUserDecision } from "@/lib/import/occurrence-utils";
import { validateImportFile, MAX_IMPORT_FILE_BYTES } from "@/lib/security/upload";
import { fetchExistingQuestionFingerprints } from "@/app/api/import/_existing-fingerprints";
import {
  buildSyntheticVolumeBatch,
  createSyntheticPngBytes,
  makeSyntheticParsedOption,
} from "../../fixtures/lossless-import-900";
import type {
  ImportCommitResponse,
  ParsedQuestion,
} from "@/types/import";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";

// ---------------------------------------------------------------------------
// Stateful Supabase Simulator (Supports async latency + enableRpc0022 toggle)
// ---------------------------------------------------------------------------

type DbRow = Record<string, unknown>;

interface SimState {
  currentUserId: string;
  enableRpc0022: boolean;
  insertDelayMs: number;
  failUploadSeedMatch: string | null;
  failQuestionPassageId: string | null;
  study_sets: DbRow[];
  study_set_members: DbRow[];
  questions: DbRow[];
  question_options: DbRow[];
  question_accepted_answers: DbRow[];
  tags: DbRow[];
  question_tags: DbRow[];
  media_assets: DbRow[];
  content_media_relations: DbRow[];
  import_jobs: DbRow[];
  import_sessions: DbRow[];
  import_session_occurrences: DbRow[];
  storageObjects: Map<string, Uint8Array>;
  idSeq: number;
}

const OWNER_ID = "22222222-2222-4222-8222-222222222222";
const SET_ID = "11111111-1111-4111-8111-111111111111";

let sim: SimState;

function nextUuid(prefix = "aa000000"): string {
  sim.idSeq += 1;
  return `${prefix}-0000-4000-8000-${sim.idSeq.toString(16).padStart(12, "0")}`;
}

function createSimState(enableRpc0022 = false): SimState {
  return {
    currentUserId: OWNER_ID,
    enableRpc0022,
    insertDelayMs: 0,
    failUploadSeedMatch: null,
    failQuestionPassageId: null,
    study_sets: [
      {
        id: SET_ID,
        owner_id: OWNER_ID,
        title: "Lossless Matrix Study Set",
        visibility: "private",
        question_count: 0,
        content_version: 1,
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
    import_jobs: [],
    import_sessions: [],
    import_session_occurrences: [],
    storageObjects: new Map(),
    idSeq: 1,
  };
}

function getCol(row: DbRow, col: string): unknown {
  const arrow = col.match(/^([a-zA-Z0-9_]+)->>([a-zA-Z0-9_]+)$/);
  if (arrow) {
    const parent = row[arrow[1]!] as Record<string, unknown> | undefined;
    return parent?.[arrow[2]!];
  }
  return row[col];
}

function createSimSupabase() {
  type TKey =
    | "study_sets"
    | "study_set_members"
    | "questions"
    | "question_options"
    | "question_accepted_answers"
    | "tags"
    | "question_tags"
    | "media_assets"
    | "content_media_relations"
    | "import_jobs"
    | "import_sessions"
    | "import_session_occurrences";

  const makeBuilder = (table: TKey) => {
    let op: "select" | "insert" | "update" | "upsert" | "delete" = "select";
    let selectCols = "*";
    let selectOpts: { count?: string; head?: boolean } | undefined;
    let payload: unknown = null;
    const filters: Array<(r: DbRow) => boolean> = [];
    let orderSpec: { col: string; ascending: boolean } | null = null;
    let rangeSpec: { from: number; to: number } | null = null;
    let limitCount: number | null = null;
    let singleMode: "none" | "maybe" | "single" = "none";
    let upsertOnConflict = "";
    let wantReturn = false;

    const getArr = (): DbRow[] => sim[table];

    const execute = async () => {
      const tbl = getArr();

      if (op === "select") {
        let matched = tbl.filter((r) => filters.every((fn) => fn(r)));
        const total = matched.length;
        if (selectOpts?.head) {
          return { data: null, error: null, count: total };
        }
        if (orderSpec) {
          const { col, ascending } = orderSpec;
          matched = [...matched].sort((a, b) => {
            const av = getCol(a, col);
            const bv = getCol(b, col);
            if (av === bv) return 0;
            const cmp =
              typeof av === "number" && typeof bv === "number"
                ? av - bv
                : String(av ?? "").localeCompare(String(bv ?? ""));
            return ascending ? cmp : -cmp;
          });
        }
        if (rangeSpec) matched = matched.slice(rangeSpec.from, rangeSpec.to + 1);
        else if (limitCount !== null) matched = matched.slice(0, limitCount);
        const cloned = matched.map((r) => {
          const copy: DbRow = { ...r };
          if (table === "questions" && selectCols.includes("question_options")) {
            copy.question_options = sim.question_options
              .filter((o) => o.question_id === r.id)
              .map((o) => ({ ...o }));
          }
          if (table === "questions" && selectCols.includes("question_accepted_answers")) {
            copy.question_accepted_answers = sim.question_accepted_answers
              .filter((a) => a.question_id === r.id)
              .map((a) => ({ ...a }));
          }
          return copy;
        });
        if (singleMode === "maybe") {
          return { data: cloned[0] ?? null, error: null, count: total };
        }
        if (singleMode === "single") {
          return cloned[0]
            ? { data: cloned[0], error: null, count: total }
            : { data: null, error: { code: "PGRST116", message: "Not found" } };
        }
        return { data: cloned, error: null, count: total };
      }

      if (op === "insert" || op === "upsert") {
        if (sim.insertDelayMs > 0 && table === "questions") {
          await new Promise((r) => setTimeout(r, sim.insertDelayMs));
        }
        const rows = Array.isArray(payload) ? (payload as DbRow[]) : [payload as DbRow];
        if (
          table === "questions" &&
          sim.failQuestionPassageId &&
          rows.some((r) => r.passage_id === sim.failQuestionPassageId)
        ) {
          return {
            data: null,
            error: {
              code: "23503",
              message:
                'insert or update on table "questions" violates foreign key constraint "questions_passage_id_fkey"',
            },
          };
        }
        const written: DbRow[] = [];
        for (const r of rows) {
          const copy = { ...r };
          if (!copy.id) copy.id = nextUuid("bb000000");
          if (!copy.created_at) copy.created_at = new Date().toISOString();

          if (op === "upsert" && upsertOnConflict) {
            const cols = upsertOnConflict.split(",").map((c) => c.trim());
            const existingIdx = tbl.findIndex((ex) =>
              cols.every((c) => ex[c] === copy[c]),
            );
            if (existingIdx >= 0) {
              tbl[existingIdx] = { ...tbl[existingIdx], ...copy, id: tbl[existingIdx]!.id };
              written.push(tbl[existingIdx]!);
              continue;
            }
          }
          tbl.push(copy);
          written.push(copy);
        }
        if (!wantReturn) return { data: null, error: null };
        if (singleMode === "maybe" || singleMode === "single") {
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
        if (!wantReturn) return { data: null, error: null };
        if (singleMode === "maybe" || singleMode === "single") {
          return { data: updated[0] ?? null, error: null };
        }
        return { data: updated, error: null };
      }

      if (op === "delete") {
        const kept: DbRow[] = [];
        const removed: DbRow[] = [];
        for (const r of tbl) {
          if (filters.every((fn) => fn(r))) removed.push(r);
          else kept.push(r);
        }
        (sim as unknown as Record<string, DbRow[]>)[table] = kept;
        if (table === "questions" && removed.length > 0) {
          const ids = new Set(removed.map((q) => q.id));
          sim.question_options = sim.question_options.filter(
            (o) => !ids.has(o.question_id),
          );
        }
        return { data: wantReturn ? removed : null, error: null };
      }

      return { data: null, error: null };
    };

    const b: Record<string, unknown> = {
      select(cols = "*", opts?: { count?: string; head?: boolean }) {
        selectCols = cols;
        if (op === "insert" || op === "update" || op === "upsert" || op === "delete") {
          wantReturn = true;
        } else {
          op = "select";
          selectOpts = opts;
        }
        return b;
      },
      insert(rows: unknown) {
        op = "insert";
        payload = rows;
        return b;
      },
      upsert(rows: unknown, opts?: { onConflict?: string }) {
        op = "upsert";
        payload = rows;
        upsertOnConflict = opts?.onConflict ?? "";
        return b;
      },
      update(patch: unknown) {
        op = "update";
        payload = patch;
        return b;
      },
      delete() {
        op = "delete";
        return b;
      },
      eq(col: string, val: unknown) {
        filters.push((r) => getCol(r, col) === val);
        return b;
      },
      in(col: string, vals: unknown[]) {
        const s = new Set(vals);
        filters.push((r) => s.has(getCol(r, col)));
        return b;
      },
      order(col: string, opts?: { ascending?: boolean }) {
        orderSpec = { col, ascending: opts?.ascending ?? true };
        return b;
      },
      range(from: number, to: number) {
        rangeSpec = { from, to };
        return b;
      },
      limit(n: number) {
        limitCount = n;
        return b;
      },
      maybeSingle() {
        singleMode = "maybe";
        return execute();
      },
      single() {
        singleMode = "single";
        return execute();
      },
      then(onFulfilled?: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) {
        return execute().then(onFulfilled, onRejected);
      },
    };
    return b;
  };

  return {
    auth: {
      async getUser() {
        return {
          data: { user: { id: sim.currentUserId, email: "matrix@studyhub.local" } },
          error: null,
        };
      },
    },
    from(table: string) {
      return makeBuilder(table as TKey);
    },
    async rpc(fnName: string, params: Record<string, unknown> = {}) {
      if (fnName === "bump_study_set_content_version") {
        return { data: 2, error: null };
      }
      if (fnName === "commit_import_occurrences" && !sim.enableRpc0022) {
        return {
          data: null,
          error: {
            code: "PGRST202",
            message: "Could not find the function public.commit_import_occurrences",
          },
        };
      }
      void params;
      return { data: null, error: null };
    },
    storage: {
      from(bucket: string) {
        return {
          async upload(path: string, data: Uint8Array) {
            if (sim.failUploadSeedMatch && path.includes(sim.failUploadSeedMatch)) {
              return { data: null, error: { message: "Simulated upload failure" } };
            }
            sim.storageObjects.set(`${bucket}/${path}`, data);
            return { data: { path }, error: null };
          },
          async download(path: string) {
            if (sim.failUploadSeedMatch && path.includes(sim.failUploadSeedMatch)) {
              return { data: null, error: { message: "Simulated temp download failure" } };
            }
            const buf = sim.storageObjects.get(`${bucket}/${path}`);
            if (!buf) return { data: null, error: { message: "Not found" } };
            return { data: new Blob([Buffer.from(buf)]), error: null };
          },
          async remove(paths: string[]) {
            for (const p of paths) sim.storageObjects.delete(`${bucket}/${p}`);
            return { data: paths, error: null };
          },
          async createSignedUploadUrl(storagePath: string) {
            return {
              data: {
                signedUrl: `https://sim-storage.local/${bucket}/${storagePath}?token=sim-tok`,
                token: "sim-tok",
                path: storagePath,
              },
              error: null,
            };
          },
        };
      },
    },
  };
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => createSimSupabase(),
  tryCreateClient: async () => createSimSupabase(),
  isSupabaseConfigured: () => true,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => createSimSupabase(),
  tryCreateAdminClient: () => createSimSupabase(),
  isSupabaseAdminConfigured: () => true,
}));

vi.mock("@/lib/security/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/security/rate-limit")>();
  return {
    ...actual,
    enforceRateLimit: async () => null,
    enforceDistributedRateLimit: async () => null,
  };
});

vi.mock("next/cache", () => ({
  revalidateTag: vi.fn(),
  revalidatePath: vi.fn(),
}));

async function postCommit(body: Record<string, unknown>) {
  const { POST } = await import("@/app/api/import/commit/route");
  const req = new NextRequest("http://localhost:3000/api/import/commit", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const res = await POST(req);
  return { status: res.status, json: await res.json() };
}

function makeChoiceQ(
  id: string,
  sourceIdx: number,
  prompt: string,
  options: Array<{ content: string; isCorrect: boolean }>,
  overrides: Partial<ParsedQuestion> = {},
): ParsedQuestion {
  return {
    tempId: id,
    occurrenceId: id,
    occurrenceIndex: sourceIdx - 1,
    index: sourceIdx - 1,
    questionType: "single_choice",
    prompt,
    options: options.map((o, i) =>
      makeSyntheticParsedOption({
        questionKey: id,
        optIdx: i,
        content: o.content,
        isCorrect: o.isCorrect,
      }),
    ),
    detectedBy: ["asterisk_prefix"],
    difficulty: "medium",
    tags: [],
    issues: [],
    source: {
      fileName: "METEOROLOGY_900_StudyHub.txt",
      sourceFormat: "eduquiz_txt",
      questionIndexInFile: sourceIdx,
    },
    ...overrides,
  };
}

describe("Lossless Import Backend Matrix (Requirements 1-5 & Working-Tree Bugs W1-W3)", () => {
  beforeEach(() => {
    sim = createSimState(false); // Default to !usedRpc (PGRST202) to exercise fallback rigor
  });

  it("Req 1: imports 100 100%-verbatim-identical questions with default duplicatePolicy ('keep_both') without dropping a single row", async () => {
    const verbatimQuestions = Array.from({ length: 100 }, (_, i) =>
      makeChoiceQ(`verbatim-${i + 1}`, i + 1, "What colour are runway markings?", [
        { content: "Blue.", isCorrect: false },
        { content: "White.", isCorrect: true },
        { content: "Red.", isCorrect: false },
        { content: "Yellow.", isCorrect: false },
      ]),
    );

    const chunks = buildLosslessCommitChunks(verbatimQuestions);
    const sessionId = "bbbbbbbb-1111-4111-8111-bbbbbbbb0001";
    const { status, json } = await postCommit({
      studySetId: SET_ID,
      importSessionId: sessionId,
      // duplicatePolicy intentionally omitted -> MUST default to "keep_both"
      questions: chunks[0]!.items,
    });

    expect(status, JSON.stringify(json)).toBe(200);
    const data = json.data as ImportCommitResponse;
    expect(data.importedCount).toBe(100);
    expect(data.skippedCount).toBe(0);
    expect(sim.questions).toHaveLength(100);
  });

  it("Req 2 (METEOROLOGY #530/#535 & #37/#893): shuffled option orders are NOT exact_duplicate, are flagged as near_duplicate (reordered_options), and are KEPT even under duplicatePolicy='skip'", async () => {
    const q530 = makeChoiceQ(
      "met-530",
      530,
      "In which month does the humid monsoon in India start?",
      [
        { content: "In December.", isCorrect: false },
        { content: "In October.", isCorrect: false },
        { content: "In March.", isCorrect: false },
        { content: "In June", isCorrect: true },
      ],
    );
    const q535 = makeChoiceQ(
      "met-535",
      535,
      "In which month does the humid monsoon in India start?",
      [
        { content: "In October.", isCorrect: false },
        { content: "In June", isCorrect: true },
        { content: "In December.", isCorrect: false },
        { content: "In March.", isCorrect: false },
      ],
    );
    const q37 = makeChoiceQ(
      "met-37",
      37,
      "Which constant pressure chart is standard for FL 100?",
      [
        { content: "850 hPa", isCorrect: false },
        { content: "700 hPa.", isCorrect: true },
        { content: "300 hPa", isCorrect: false },
        { content: "500 hPa", isCorrect: false },
      ],
    );
    const q893 = makeChoiceQ(
      "met-893",
      893,
      "Which constant pressure chart is standard for FL 100?",
      [
        { content: "300 hPa", isCorrect: false },
        { content: "700 hPa.", isCorrect: true },
        { content: "500 hPa", isCorrect: false },
        { content: "850 hPa", isCorrect: false },
      ],
    );
    const qDiffAns1 = makeChoiceQ(
      "diff-ans-1",
      20,
      "Which of the following statements is true?",
      [
        { content: "QNH can be equal to QFE.", isCorrect: true },
        { content: "QNH is always equal to QFE.", isCorrect: false },
      ],
    );
    const qDiffAns2 = makeChoiceQ(
      "diff-ans-2",
      30,
      "Which of the following statements is true?",
      [
        { content: "QNH can be equal to QFE.", isCorrect: false },
        { content: "QNH is always equal to QFE.", isCorrect: true },
      ],
    );

    // 1. Exact fingerprints MUST differ when option sequence or correct index differs
    expect(computeImageAwareFingerprint(q530)).not.toBe(
      computeImageAwareFingerprint(q535),
    );
    expect(computeQuestionDuplicateFingerprint(q37)).not.toBe(
      computeQuestionDuplicateFingerprint(q893),
    );
    expect(computeQuestionDuplicateFingerprint(qDiffAns1)).not.toBe(
      computeQuestionDuplicateFingerprint(qDiffAns2),
    );

    // 2. Preview duplicate detector classifies reordered options & different correct answers as near_duplicate, NOT exact_duplicate
    const detected = detectBatchDuplicates([
      q530,
      q535,
      q37,
      q893,
      qDiffAns1,
      qDiffAns2,
    ]);
    expect(detected.exactCount).toBe(0);
    expect(detected.nearDuplicateCount).toBe(3);

    const out535 = detected.questions[1]!;
    expect(out535.isDuplicate).toBe(false);
    expect(out535.duplicateMeta?.kind).toBe("near_duplicate");
    expect(out535.duplicateMeta?.subReason).toBe("reordered_options");
    expect(out535.issues.some((i) => i.code === "NEAR_DUPLICATE_QUESTION")).toBe(
      true,
    );

    const out893 = detected.questions[3]!;
    expect(out893.isDuplicate).toBe(false);
    expect(out893.duplicateMeta?.kind).toBe("near_duplicate");
    expect(out893.duplicateMeta?.subReason).toBe("reordered_options");

    const outDiffAns2 = detected.questions[5]!;
    expect(outDiffAns2.isDuplicate).toBe(false);
    expect(outDiffAns2.duplicateMeta?.kind).toBe("near_duplicate");
    expect(outDiffAns2.duplicateMeta?.subReason).toBe("different_correct_answer");

    // 3. Even when user explicitly chooses duplicatePolicy === "skip", ALL 6 questions are KEPT with exact option order!
    const chunks = buildLosslessCommitChunks(detected.questions);
    const { status, json } = await postCommit({
      studySetId: SET_ID,
      importSessionId: "bbbbbbbb-2222-4222-8222-bbbbbbbb0002",
      duplicatePolicy: "skip",
      questions: chunks[0]!.items,
    });
    expect(status, JSON.stringify(json)).toBe(200);
    expect(json.data.importedCount).toBe(6);
    expect(json.data.skippedCount).toBe(0);
    expect(sim.questions).toHaveLength(6);

    const saved530Opts = sim.question_options
      .filter((o) => o.question_id === sim.questions[0]!.id)
      .sort((a, b) => Number(a.position) - Number(b.position))
      .map((o) => o.content);
    const saved535Opts = sim.question_options
      .filter((o) => o.question_id === sim.questions[1]!.id)
      .sort((a, b) => Number(a.position) - Number(b.position))
      .map((o) => o.content);
    expect(saved530Opts).toEqual([
      "In December.",
      "In October.",
      "In March.",
      "In June",
    ]);
    expect(saved535Opts).toEqual([
      "In October.",
      "In June",
      "In December.",
      "In March.",
    ]);
  });

  it("Req 2 (_existing-fingerprints.ts): orders existing DB question_options by position ASC so out-of-order DB rows preserve exact option sequence", async () => {
    const existingQId = nextUuid("74000000");
    sim.questions.push({
      id: existingQId,
      study_set_id: SET_ID,
      question_type: "single_choice",
      prompt: "Which constant pressure chart is standard for FL 100?",
      position: 0,
      source_metadata: { source_question_index: 37 },
    });
    // Intentionally insert position 2, 3, 0, 1 out of order in storage!
    sim.question_options.push(
      { id: nextUuid("o"), question_id: existingQId, study_set_id: SET_ID, position: 2, label: "C", content: "300 hPa", is_correct: false },
      { id: nextUuid("o"), question_id: existingQId, study_set_id: SET_ID, position: 3, label: "D", content: "500 hPa", is_correct: false },
      { id: nextUuid("o"), question_id: existingQId, study_set_id: SET_ID, position: 0, label: "A", content: "850 hPa", is_correct: false },
      { id: nextUuid("o"), question_id: existingQId, study_set_id: SET_ID, position: 1, label: "B", content: "700 hPa.", is_correct: true },
    );

    const sb = createSimSupabase() as unknown as SupabaseClient<Database>;
    const res = await fetchExistingQuestionFingerprints(sb, SET_ID);
    expect(res.existingSummaries).toHaveLength(1);
    expect(res.existingSummaries[0]!.options?.map((o) => o.content)).toEqual([
      "850 hPa",
      "700 hPa.",
      "300 hPa",
      "500 hPa",
    ]);

    const qSameOrder = makeChoiceQ("same-ord", 1, "Which constant pressure chart is standard for FL 100?", [
      { content: "850 hPa", isCorrect: false },
      { content: "700 hPa.", isCorrect: true },
      { content: "300 hPa", isCorrect: false },
      { content: "500 hPa", isCorrect: false },
    ]);
    const qShuffledOrder = makeChoiceQ("shuf-ord", 2, "Which constant pressure chart is standard for FL 100?", [
      { content: "300 hPa", isCorrect: false },
      { content: "700 hPa.", isCorrect: true },
      { content: "500 hPa", isCorrect: false },
      { content: "850 hPa", isCorrect: false },
    ]);

    expect(res.fingerprintToIds.has(computeQuestionDuplicateFingerprint(qSameOrder))).toBe(true);
    expect(res.fingerprintToIds.has(computeQuestionDuplicateFingerprint(qShuffledOrder))).toBe(false);
  });

  it("Req 3 (Bugs W1 & W3 + Concurrent Double-Click): !usedRpc fallback handles 900Q multi-chunk accounting (500+400=900), retry idempotency, mode='replace' safety, and concurrent duplicate HTTP requests", async () => {
    sim.enableRpc0022 = false; // Simulate missing migration 0022 (PGRST202)
    for (let i = 0; i < 25; i += 1) {
      sim.questions.push({
        id: nextUuid("81000000"),
        study_set_id: SET_ID,
        question_type: "single_choice",
        prompt: `Legacy question ${i + 1}`,
        position: i,
        source_metadata: {},
      });
    }

    const batch = buildSyntheticVolumeBatch(900, { exactDuplicateCount: 10 });
    const chunks = buildLosslessCommitChunks(batch.questions);
    expect(chunks).toHaveLength(2); // 500 + 400

    const sessionId = "bbbbbbbb-3333-4333-8333-bbbbbbbb0003";
    const chunk0Body = {
      studySetId: SET_ID,
      importSessionId: sessionId,
      mode: "replace",
      idempotencyKey: `${sessionId}-chunk-0`,
      isFirstChunk: true,
      isFinalChunk: false,
      chunkIndex: 0,
      totalChunks: 2,
      totalDetectedOverall: 900,
      questions: chunks[0]!.items,
    };

    // Concurrent double-click race on Chunk 0!
    sim.insertDelayMs = 15;
    const [raceA, raceB] = await Promise.all([
      postCommit(chunk0Body),
      postCommit(chunk0Body),
    ]);
    sim.insertDelayMs = 0;

    expect(raceA.status).toBe(200);
    expect(raceB.status).toBe(200);
    expect(sim.questions.filter((q) => q.study_set_id === SET_ID)).toHaveLength(500);
    const replayFlags = [
      Boolean(raceA.json.data.idempotentReplay),
      Boolean(raceB.json.data.idempotentReplay),
    ];
    expect(replayFlags).toContain(true);
    expect(replayFlags).toContain(false);

    const jobId =
      (raceA.json.data.importJobId as string | null) ??
      (raceB.json.data.importJobId as string | null);
    expect(jobId).toBeTruthy();

    // Commit Chunk 1 (400 items) -> cumulative sessionAccounting.persisted MUST be 900 (NOT 400!)
    const chunk1Body = {
      studySetId: SET_ID,
      importSessionId: sessionId,
      importJobId: jobId,
      mode: "replace",
      idempotencyKey: `${sessionId}-chunk-1`,
      isFirstChunk: false,
      isFinalChunk: true,
      chunkIndex: 1,
      totalChunks: 2,
      totalDetectedOverall: 900,
      questions: chunks[1]!.items,
    };
    const res1 = await postCommit(chunk1Body);
    expect(res1.status, JSON.stringify(res1.json)).toBe(200);
    const data1 = res1.json.data as ImportCommitResponse;

    expect(data1.chunkAccounting.persisted).toBe(400);
    expect(data1.sessionAccounting.persisted).toBe(900);
    expect(data1.sessionAccountingScope).toBe("session");
    expect(data1.reconciliation.dbQuestionCount).toBe(900);
    expect(data1.reconciliation.actualCommittedNewRecords).toBe(900);
    expect(data1.reconciliation.isReconciled).toBe(true);
    expect(data1.reconciliation.isBalanced).toBe(true);

    // Retry Chunk 0 (with mode="replace", isFirstChunk=true!) -> MUST NOT wipe Chunk 0/1 or duplicate-insert!
    const retry0 = await postCommit(chunk0Body);
    expect(retry0.status).toBe(200);
    expect(retry0.json.data.idempotentReplay).toBe(true);
    expect(retry0.json.data.importedCount).toBe(0);
    expect(retry0.json.data.replayedCount).toBe(500);
    expect(retry0.json.data.outcomes[0]?.committedQuestionId).toBeTruthy();
    expect(sim.questions.filter((q) => q.study_set_id === SET_ID)).toHaveLength(900);

    // Ambiguous retry of Chunk 1 with a brand-new idempotencyKey -> MUST still detect occurrence_ids!
    const ambiguousRetry1 = await postCommit({
      ...chunk1Body,
      idempotencyKey: `${sessionId}-chunk-1-retry-new-key`,
    });
    expect(ambiguousRetry1.status).toBe(200);
    expect(ambiguousRetry1.json.data.idempotentReplay).toBe(true);
    expect(ambiguousRetry1.json.data.importedCount).toBe(0);
    expect(ambiguousRetry1.json.data.replayedCount).toBe(400);
    expect(sim.questions.filter((q) => q.study_set_id === SET_ID)).toHaveLength(900);
  });

  it("Req 3 (Bug W2): !usedRpc fallback executes merge_into updates (explanation, hint, tags) on existing & in-batch targets", async () => {
    sim.enableRpc0022 = false;
    const existingTargetId = nextUuid("82000000");
    sim.questions.push({
      id: existingTargetId,
      study_set_id: SET_ID,
      question_type: "single_choice",
      prompt: "Target question without explanation",
      explanation: null,
      hint: null,
      position: 0,
      source_metadata: {},
    });

    const inBatchTarget = makeChoiceQ("inbatch-target-1", 1, "In-batch target question?", [
      { content: "Opt A", isCorrect: true },
      { content: "Opt B", isCorrect: false },
    ]);
    const mergeIntoExisting = withUserDecision(
      makeChoiceQ(
        "merge-existing-1",
        2,
        "Target question without explanation",
        [
          { content: "Opt A", isCorrect: true },
          { content: "Opt B", isCorrect: false },
        ],
        {
          explanation: "Merged explanation from duplicate #2",
          hint: "Merged hint from duplicate #2",
          tags: ["icao-annex-2"],
        },
      ),
      { action: "merge_into", targetQuestionId: existingTargetId },
    );
    const mergeIntoBatch = withUserDecision(
      makeChoiceQ(
        "merge-inbatch-1",
        3,
        "In-batch target question?",
        [
          { content: "Opt A", isCorrect: true },
          { content: "Opt B", isCorrect: false },
        ],
        {
          explanation: "Merged explanation for in-batch target",
          tags: ["meteorology-wind"],
        },
      ),
      { action: "merge_into", targetOccurrenceId: "inbatch-target-1" },
    );

    const chunks = buildLosslessCommitChunks([
      inBatchTarget,
      mergeIntoExisting,
      mergeIntoBatch,
    ]);
    const { status, json } = await postCommit({
      studySetId: SET_ID,
      importSessionId: "bbbbbbbb-4444-4444-8444-bbbbbbbb0004",
      questions: chunks[0]!.items,
    });

    expect(status, JSON.stringify(json)).toBe(200);
    expect(json.data.sessionAccounting.consolidated).toBe(2);

    const updatedExisting = sim.questions.find((q) => q.id === existingTargetId)!;
    expect(updatedExisting.explanation).toBe("Merged explanation from duplicate #2");
    expect(updatedExisting.hint).toBe("Merged hint from duplicate #2");
    expect(
      sim.question_tags.some((qt) => qt.question_id === existingTargetId),
    ).toBe(true);

    const insertedBatchRow = sim.questions.find(
      (q) => q.prompt === "In-batch target question?",
    )!;
    expect(insertedBatchRow.explanation).toBe(
      "Merged explanation for in-batch target",
    );
  });

  it("Req 4: populates rich per-occurrence outcome metadata (sourceIndex, promptSnippet, reasonDetail, duplicateOf*) for all unimported occurrences", async () => {
    const existingQId = nextUuid("83000000");
    sim.questions.push({
      id: existingQId,
      study_set_id: SET_ID,
      question_type: "single_choice",
      prompt: "Existing runway threshold lights colour question?",
      position: 0,
      source_metadata: { source_question_index: 385 },
    });
    sim.question_options.push(
      { id: nextUuid("o"), question_id: existingQId, study_set_id: SET_ID, position: 0, label: "A", content: "green.", is_correct: true },
      { id: nextUuid("o"), question_id: existingQId, study_set_id: SET_ID, position: 1, label: "B", content: "white.", is_correct: false },
    );

    const tempPathFail = `${OWNER_ID}/import-media/img-badc0ffeebadc0ffeebadc0ffeebadc0.png`;
    sim.storageObjects.set(`study-temp/${tempPathFail}`, createSyntheticPngBytes(99));
    sim.failUploadSeedMatch = "badc0ffee";

    const q1Anchor = makeChoiceQ("occ-1", 52, "SSR transponder emergency Mode A code?", [
      { content: "Code 7000", isCorrect: false },
      { content: "Code 7700", isCorrect: true },
    ]);
    const q2ManualExcluded = withUserDecision(
      makeChoiceQ("occ-2", 60, "Manually excluded question prompt snippet?", [
        { content: "Yes", isCorrect: true },
        { content: "No", isCorrect: false },
      ]),
      { action: "exclude", reason: "manual" },
    );
    const q3DupInBatch = makeChoiceQ("occ-3", 85, "SSR transponder emergency Mode A code?", [
      { content: "Code 7000", isCorrect: false },
      { content: "Code 7700", isCorrect: true },
    ]);
    const q4DupExisting = makeChoiceQ(
      "occ-4",
      457,
      "Existing runway threshold lights colour question?",
      [
        { content: "green.", isCorrect: true },
        { content: "white.", isCorrect: false },
      ],
    );
    const q5MissingAns: ParsedQuestion = {
      ...makeChoiceQ("occ-5", 480, "Question missing marked correct answer?", [
        { content: "Option 1", isCorrect: false },
        { content: "Option 2", isCorrect: false },
      ]),
      validationStatus: "error",
      issues: [
        {
          id: "iss-no-ans",
          code: "NO_CORRECT_ANSWER",
          severity: "error",
          message: "Question #480 has no correct answer marked.",
        },
      ],
    };
    const q6MediaFail: ParsedQuestion = {
      ...makeChoiceQ("occ-6", 499, "Question whose staged diagram fails upload?", [
        { content: "Diagram A", isCorrect: true },
        { content: "Diagram B", isCorrect: false },
      ]),
      promptMedia: [
        {
          id: "m-fail",
          rId: "r-fail",
          fileName: "broken.png",
          mimeType: "image/png",
          ext: "png",
          byteLength: 120,
          previewPath: "/docx-media/broken.png",
          tempStoragePath: tempPathFail,
          anchorType: "inline",
          status: "valid",
        },
      ],
    };

    const chunks = buildLosslessCommitChunks([
      q1Anchor,
      q2ManualExcluded,
      q3DupInBatch,
      q4DupExisting,
      q5MissingAns,
      q6MediaFail,
    ]);

    const { status, json } = await postCommit({
      studySetId: SET_ID,
      importSessionId: "bbbbbbbb-5555-4555-8555-bbbbbbbb0005",
      duplicatePolicy: "skip",
      questions: chunks[0]!.items,
    });

    expect(status, JSON.stringify(json)).toBe(200);
    const outcomes = (json.data as ImportCommitResponse).outcomes;
    const byId = new Map(outcomes.map((o) => [o.occurrenceId, o]));

    const outManual = byId.get("occ-2")!;
    expect(outManual.persistenceResult).toBe("excluded");
    expect(outManual.sourceIndex).toBe(60);
    expect(outManual.promptSnippet).toContain("Manually excluded question");
    expect(outManual.reasonKind).toBe("manual_excluded");
    expect(outManual.reasonDetail).toBeTruthy();

    const outDupBatch = byId.get("occ-3")!;
    expect(outDupBatch.persistenceResult).toBe("excluded");
    expect(outDupBatch.sourceIndex).toBe(85);
    expect(outDupBatch.promptSnippet).toContain("SSR transponder");
    expect(outDupBatch.reasonKind).toBe("duplicate_policy_skip");
    expect(outDupBatch.duplicateOfSourceIndex).toBe(52);
    expect(outDupBatch.duplicateOfPromptSnippet).toContain("SSR transponder");

    const outDupEx = byId.get("occ-4")!;
    expect(outDupEx.persistenceResult).toBe("excluded");
    expect(outDupEx.sourceIndex).toBe(457);
    expect(outDupEx.reasonKind).toBe("duplicate_policy_skip");
    expect(outDupEx.duplicateOfQuestionId).toBe(existingQId);
    expect(outDupEx.duplicateOfSourceIndex).toBe(385);
    expect(outDupEx.duplicateOfPromptSnippet).toContain("runway threshold lights");

    const outMissing = byId.get("occ-5")!;
    expect(outMissing.persistenceResult).toBe("pending_correction");
    expect(outMissing.sourceIndex).toBe(480);
    expect(outMissing.promptSnippet).toContain("missing marked correct answer");
    expect(outMissing.reasonKind).toBe("missing_correct_answer");
    expect(outMissing.reasonDetail).toContain("no correct answer");

    const outMedia = byId.get("occ-6")!;
    expect(outMedia.persistenceResult).toBe("failed");
    expect(outMedia.sourceIndex).toBe(499);
    expect(outMedia.promptSnippet).toContain("staged diagram fails upload");
    expect(outMedia.reasonKind).toBe("media_upload_failed");
    expect(outMedia.reasonDetail).toBeTruthy();
  });

  it("Req 5: supports Markdown (.md) direct file upload with UTF-8/null-byte/15MB security checks and chapter extraction", async () => {
    expect(getImportFormatGroup("METEOROLOGY_900_StudyHub.md")).toBe("txt");

    const mdContent = [
      "# Chapter 1: Wind & Pressure",
      "1. Which constant pressure chart is standard for FL 100?",
      "A. 850 hPa",
      "*B. 700 hPa.",
      "C. 300 hPa",
      "D. 500 hPa",
      "",
      "## Chapter 2: Monsoon",
      "2. In which month does the humid monsoon in India start?",
      "A. In October.",
      "*B. In June",
      "C. In December.",
      "D. In March.",
    ].join("\n");
    const mdBytes = new TextEncoder().encode(mdContent);

    // 1. upload.ts security check
    const secOk = await validateImportFile(mdBytes, "METEOROLOGY_900_StudyHub.md");
    expect(secOk).toMatchObject({
      valid: true,
      extension: ".md",
      sanitizedFileName: "METEOROLOGY_900_StudyHub.md",
    });

    // Null byte & >15MB rejected on .md
    expect(
      await validateImportFile(new Uint8Array([0x23, 0x00, 0x41]), "bad.md"),
    ).toMatchObject({ valid: false, code: "INVALID_UTF8", status: 400 });
    const hugeMd = new Uint8Array(MAX_IMPORT_FILE_BYTES + 1).fill(0x41);
    expect(await validateImportFile(hugeMd, "huge.md")).toMatchObject({
      valid: false,
      code: "FILE_TOO_LARGE",
      status: 413,
    });

    // 2. Client batch queue accepts .md alongside .txt in "txt" group
    const mdFile = new File([mdBytes], "METEOROLOGY_900_StudyHub.md", {
      type: "text/markdown",
    });
    const txtFile = new File(
      [new TextEncoder().encode("3. Extra Q?\n*A. Yes\nB. No")],
      "extra.txt",
      { type: "text/plain" },
    );
    const queued = await validateQueuedFiles([mdFile, txtFile]);
    expect(queued.rejected).toHaveLength(0);
    expect(queued.accepted).toHaveLength(2);
    expect(queued.activeGroup).toBe("txt");

    // 3. parseImportInput parses binary fileBytes for .md directly
    const parsed = await parseImportInput({
      fileName: "METEOROLOGY_900_StudyHub.md",
      fileBytes: mdBytes,
    });
    expect(parsed.questions).toHaveLength(2);
    expect(parsed.questions[0]?.chapter).toBe("Chapter 1: Wind & Pressure");
    expect(parsed.questions[1]?.chapter).toBe("Chapter 2: Monsoon");
    expect(parsed.summary.errorCount).toBe(0);
  });

  it("Real-Dataset Proof (when staged locally): METEOROLOGY (900Q .txt & .md -> 900/900 kept even on skip) & AIRLAW (500Q -> 500/500 kept on default, 493+7 rich outcomes on explicit skip)", async () => {
    const stagedDir =
      "C:\\Users\\Admin\\.gemini\\antigravity\\brain\\b254e966-cfd6-4c0a-a67e-f42217736d59\\scratch\\real-datasets";
    const metTxtPath = path.join(stagedDir, "METEOROLOGY_900_StudyHub.txt");
    const metMdPath = path.join(stagedDir, "METEOROLOGY_900_StudyHub.md");
    const airTxtPath = path.join(stagedDir, "AIRLAW_500_StudyHub.txt");

    if (
      !fs.existsSync(metTxtPath) ||
      !fs.existsSync(metMdPath) ||
      !fs.existsSync(airTxtPath)
    ) {
      return;
    }

    // 1. METEOROLOGY .txt & .md (900Q): 0 exact duplicates, 66 near duplicates (incl. #535 & #893 reordered options)
    const metBytes = new Uint8Array(fs.readFileSync(metTxtPath));
    const metMdBytes = new Uint8Array(fs.readFileSync(metMdPath));

    const metParsed = await parseImportInput({
      fileName: "METEOROLOGY_900_StudyHub.txt",
      fileBytes: metBytes,
    });
    const metMdParsed = await parseImportInput({
      fileName: "METEOROLOGY_900_StudyHub.md",
      fileBytes: metMdBytes,
    });
    expect(metParsed.questions).toHaveLength(900);
    expect(metMdParsed.questions).toHaveLength(900);

    const metDup = detectBatchDuplicates(metParsed.questions);
    expect(metDup.exactCount).toBe(0);
    expect(metDup.nearDuplicateCount).toBe(66);
    expect(metDup.questions[534]?.duplicateMeta?.subReason).toBe("reordered_options");
    expect(metDup.questions[892]?.duplicateMeta?.subReason).toBe("reordered_options");

    // Commit METEOROLOGY with default policy AND even with explicit "skip" -> 900/900 persisted!
    const metChunks = buildLosslessCommitChunks(metDup.questions);
    expect(metChunks).toHaveLength(2);
    const metSession = "cccccccc-1111-4111-8111-cccccccc0001";
    let metJobId: string | undefined;
    let metLast!: ImportCommitResponse;
    for (let i = 0; i < metChunks.length; i += 1) {
      const r = await postCommit({
        studySetId: SET_ID,
        importSessionId: metSession,
        ...(metJobId ? { importJobId: metJobId } : {}),
        duplicatePolicy: "skip",
        idempotencyKey: `${metSession}-chunk-${i}`,
        isFirstChunk: i === 0,
        isFinalChunk: i === metChunks.length - 1,
        chunkIndex: i,
        totalChunks: metChunks.length,
        totalDetectedOverall: 900,
        questions: metChunks[i]!.items,
      });
      expect(r.status).toBe(200);
      metLast = r.json.data as ImportCommitResponse;
      metJobId = metLast.importJobId ?? metJobId;
    }
    expect(metLast.sessionAccounting.persisted).toBe(900);
    expect(metLast.sessionAccounting.excluded).toBe(0);
    expect(sim.questions).toHaveLength(900);

    // 2. AIR LAW .txt (500Q): 7 exact verbatim duplicates, 17 near duplicates
    sim = createSimState(false);
    const airBytes = new Uint8Array(fs.readFileSync(airTxtPath));
    const airParsed = await parseImportInput({
      fileName: "AIRLAW_500_StudyHub.txt",
      fileBytes: airBytes,
    });
    expect(airParsed.questions).toHaveLength(500);

    const airDup = detectBatchDuplicates(airParsed.questions);
    expect(airDup.exactCount).toBe(7);
    expect(airDup.nearDuplicateCount).toBe(17);

    // 2a. Default policy ("keep_both") -> ALL 500/500 persisted!
    const airChunks = buildLosslessCommitChunks(airDup.questions);
    const airDefaultRes = await postCommit({
      studySetId: SET_ID,
      importSessionId: "cccccccc-2222-4222-8222-cccccccc0002",
      questions: airChunks[0]!.items,
    });
    expect(airDefaultRes.status).toBe(200);
    expect(airDefaultRes.json.data.sessionAccounting.persisted).toBe(500);
    expect(sim.questions).toHaveLength(500);

    // 2b. Explicit user opt-in "skip" -> 493 persisted + 7 rich unimported outcomes (#85, #456..#460, #462)
    sim = createSimState(false);
    const airSkipRes = await postCommit({
      studySetId: SET_ID,
      importSessionId: "cccccccc-3333-4333-8333-cccccccc0003",
      duplicatePolicy: "skip",
      questions: airChunks[0]!.items,
    });
    expect(airSkipRes.status).toBe(200);
    const airSkipData = airSkipRes.json.data as ImportCommitResponse;
    expect(airSkipData.sessionAccounting.persisted).toBe(493);
    expect(airSkipData.sessionAccounting.excluded).toBe(7);
    const skippedSourceIndices = airSkipData.outcomes
      .filter((o) => o.persistenceResult === "excluded")
      .map((o) => o.sourceIndex);
    expect(skippedSourceIndices).toEqual([85, 456, 457, 458, 459, 460, 462]);
  });

  // =========================================================================
  // 9. Direct Temp-Storage Signed Upload URL + Parse Flow for >3.5MB..15MB .md
  // =========================================================================
  it("Req 5b: POST /api/storage/upload-url mints study-temp signed URLs for .md (>3.5MB up to 15MB), rejects >15MB & HTML/SVG, and parses staged .md via /api/import/parse", async () => {
    const { POST: postUploadUrl } = await import("@/app/api/storage/upload-url/route");
    const { POST: postParse } = await import("@/app/api/import/parse/route");

    // 1. 5 MB .md (> 3.5 MB direct threshold) with text/markdown succeeds (201)
    const sign5MbReq = new NextRequest("http://localhost:3000/api/storage/upload-url", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        purpose: "import",
        fileName: "METEOROLOGY_large.md",
        fileSize: 5 * 1024 * 1024,
        contentType: "text/markdown",
        studySetId: SET_ID,
      }),
    });
    const sign5MbRes = await postUploadUrl(sign5MbReq);
    expect(sign5MbRes.status).toBe(201);
    const sign5MbJson = await sign5MbRes.json();
    expect(sign5MbJson.data.bucket).toBe("study-temp");
    expect(sign5MbJson.data.maxBytes).toBe(MAX_IMPORT_FILE_BYTES);
    expect(sign5MbJson.data.storagePath).toMatch(
      new RegExp(`^${OWNER_ID}/import/[0-9a-f-]+\\.md$`, "i"),
    );

    // 2. Exact 15 MB ceiling .md succeeds (201)
    const sign15MbReq = new NextRequest("http://localhost:3000/api/storage/upload-url", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        purpose: "import",
        fileName: "MAX_15MB_BANK.md",
        fileSize: MAX_IMPORT_FILE_BYTES,
        contentType: "text/x-markdown",
        studySetId: SET_ID,
      }),
    });
    const sign15MbRes = await postUploadUrl(sign15MbReq);
    expect(sign15MbRes.status).toBe(201);

    // 3. > 15 MB .md rejected with 413 PAYLOAD_TOO_LARGE
    const signOverReq = new NextRequest("http://localhost:3000/api/storage/upload-url", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        purpose: "import",
        fileName: "TOO_BIG.md",
        fileSize: MAX_IMPORT_FILE_BYTES + 1,
        contentType: "text/markdown",
      }),
    });
    const signOverRes = await postUploadUrl(signOverReq);
    expect(signOverRes.status).toBe(413);

    // 4. Spoofed HTML/SVG contentType on .md rejected with 415 UNSUPPORTED_MEDIA_TYPE
    const signHtmlReq = new NextRequest("http://localhost:3000/api/storage/upload-url", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        purpose: "import",
        fileName: "spoof.md",
        fileSize: 4 * 1024 * 1024,
        contentType: "text/html",
      }),
    });
    expect((await postUploadUrl(signHtmlReq)).status).toBe(415);

    // 5. Stage .md bytes into study-temp at minted storagePath -> POST /api/import/parse consumes & cleans up
    const stagedPath = sign5MbJson.data.storagePath as string;
    const mdPayload = new TextEncoder().encode(
      [
        "Câu 1: Staged Markdown question #1?",
        "*A. Option Alpha",
        "B. Option Beta",
        "C. Option Gamma",
        "D. Option Delta",
        "",
        "Câu 2: Staged Markdown question #2?",
        "A. Option One",
        "*B. Option Two",
        "C. Option Three",
        "D. Option Four",
      ].join("\n"),
    );
    sim.storageObjects.set(`study-temp/${stagedPath}`, mdPayload);

    const parseReq = new NextRequest("http://localhost:3000/api/import/parse", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        storagePath: stagedPath,
        fileName: "METEOROLOGY_large.md",
        fileSizeBytes: mdPayload.byteLength,
        studySetId: SET_ID,
      }),
    });
    const parseRes = await postParse(parseReq);
    expect(parseRes.status).toBe(200);
    const parseJson = await parseRes.json();
    expect(parseJson.data.questions).toHaveLength(2);
    expect(parseJson.data.fileName).toBe("METEOROLOGY_large.md");
    // Temp object is cleaned up in finally block after parse
    expect(sim.storageObjects.has(`study-temp/${stagedPath}`)).toBe(false);
  });

  // =========================================================================
  // 10. Bug B1 (Scenario 9): Per-Occurrence DB Write Isolation + Single Retry
  // =========================================================================
  it("Bug B1 (Scenario 9): !usedRpc isolates single-question DB FK failure (4/5 persisted, 1 failed with db_write_error) and updates cumulative sessionAccounting to 5/5 on single-item retry", async () => {
    const delayedPassageId = "dddddddd-1111-4111-8111-dddddddd0001";
    sim.failQuestionPassageId = delayedPassageId;

    const batch5: ParsedQuestion[] = Array.from({ length: 5 }, (_, idx) =>
      makeChoiceQ(
        `b1-occ-${idx + 1}`,
        idx + 1,
        `Question #${idx + 1} isolation check?`,
        [
          { content: `Correct ${idx + 1}`, isCorrect: true },
          { content: `Wrong ${idx + 1}`, isCorrect: false },
        ],
        idx === 2 ? { passageId: delayedPassageId } : {},
      ),
    );

    const sessionId = "eeeeeeee-1111-4111-8111-eeeeeeee0001";
    const chunks = buildLosslessCommitChunks(batch5);
    const firstRes = await postCommit({
      studySetId: SET_ID,
      importSessionId: sessionId,
      idempotencyKey: `${sessionId}-chunk-0`,
      isFirstChunk: true,
      isFinalChunk: true,
      chunkIndex: 0,
      totalChunks: 1,
      totalDetectedOverall: 5,
      questions: chunks[0]!.items,
    });

    expect(firstRes.status).toBe(200);
    const firstData = firstRes.json.data as ImportCommitResponse;
    expect(firstData.sessionAccounting.persisted).toBe(4);
    expect(firstData.sessionAccounting.failed).toBe(1);
    expect(firstData.reconciliation.isBalanced).toBe(false);
    expect(sim.questions).toHaveLength(4);
    expect(sim.question_options).toHaveLength(8);

    const failedOutcomes = firstData.outcomes.filter(
      (o) => o.persistenceResult === "failed",
    );
    expect(failedOutcomes).toHaveLength(1);
    expect(failedOutcomes[0]?.sourceIndex).toBe(3);
    expect(failedOutcomes[0]?.reasonKind).toBe("db_write_error");
    expect(failedOutcomes[0]?.errorCode).toBe("23503");

    // Passage now exists -> retry ONLY Question #3 on the same session
    sim.failQuestionPassageId = null;
    const retryChunks = buildLosslessCommitChunks([batch5[2]!]);
    const retryRes = await postCommit({
      studySetId: SET_ID,
      importSessionId: sessionId,
      importJobId: firstData.importJobId ?? undefined,
      idempotencyKey: `${sessionId}-retry-q3-chunk-0`,
      isFirstChunk: false,
      isFinalChunk: true,
      chunkIndex: 0,
      totalChunks: 1,
      mode: "append",
      totalDetectedOverall: 5,
      questions: retryChunks[0]!.items,
    });

    expect(retryRes.status).toBe(200);
    const retryData = retryRes.json.data as ImportCommitResponse;
    expect(retryData.importedCount).toBe(1);
    expect(retryData.sessionAccounting.persisted).toBe(5);
    expect(retryData.sessionAccounting.failed).toBe(0);
    expect(retryData.reconciliation.isBalanced).toBe(true);
    expect(sim.questions).toHaveLength(5);
    expect(sim.question_options).toHaveLength(10);
  });

  // =========================================================================
  // 11. Bug B2 (Scenario 10B): Retry & Double-Click Idempotency Under 'skip'
  // =========================================================================
  it("Bug B2 (Scenario 10B): concurrent double-click & sequential retry under duplicatePolicy='skip' return idempotentReplay=true with persisted=20, excluded=0", async () => {
    sim.insertDelayMs = 15;
    const batch20: ParsedQuestion[] = Array.from({ length: 20 }, (_, idx) =>
      makeChoiceQ(
        `b2-occ-${idx + 1}`,
        idx + 1,
        `Idempotency skip question #${idx + 1}?`,
        [
          { content: "Option Alpha", isCorrect: true },
          { content: "Option Beta", isCorrect: false },
          { content: "Option Gamma", isCorrect: false },
          { content: "Option Delta", isCorrect: false },
        ],
      ),
    );

    const sessionSkip = "ffffffff-1111-4111-8111-ffffffff0001";
    const chunksSkip = buildLosslessCommitChunks(batch20);
    const bodySkip = {
      studySetId: SET_ID,
      importSessionId: sessionSkip,
      idempotencyKey: `${sessionSkip}-chunk-0`,
      duplicatePolicy: "skip",
      isFirstChunk: true,
      isFinalChunk: true,
      chunkIndex: 0,
      totalChunks: 1,
      totalDetectedOverall: 20,
      questions: chunksSkip[0]!.items,
    };

    const [skipClickA, skipClickB] = await Promise.all([
      postCommit(bodySkip),
      postCommit(bodySkip),
    ]);
    expect(skipClickA.status).toBe(200);
    expect(skipClickB.status).toBe(200);
    expect(skipClickB.json.data.idempotentReplay).toBe(true);
    expect(skipClickB.json.data.sessionAccounting.persisted).toBe(20);
    expect(skipClickB.json.data.sessionAccounting.excluded).toBe(0);

    const seqRetrySkip = await postCommit(bodySkip);
    expect(seqRetrySkip.status).toBe(200);
    expect(seqRetrySkip.json.data.idempotentReplay).toBe(true);
    expect(seqRetrySkip.json.data.replayedCount).toBe(20);
    expect(seqRetrySkip.json.data.importedCount).toBe(0);
    expect(seqRetrySkip.json.data.sessionAccounting.persisted).toBe(20);
    expect(seqRetrySkip.json.data.sessionAccounting.excluded).toBe(0);
    expect(sim.questions).toHaveLength(20);
  });
});
