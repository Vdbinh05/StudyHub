// @vitest-environment node
/**
 * Lossless Import — REAL RPC PATH proof (Migration 0022 `commit_import_occurrences`).
 *
 * Runs ONLY against an ISOLATED local Supabase stack (Docker + Supabase CLI) and a real
 * `next start` server pointed at that stack. It NEVER reads `.env.local` and refuses to run
 * against any non-loopback Supabase URL or the production project ref.
 *
 * Required env (all explicit, no fallbacks to production config):
 *   RPC_STAGING_SUPABASE_URL          e.g. http://127.0.0.1:56321
 *   RPC_STAGING_PUBLISHABLE_KEY       local anon/publishable key
 *   RPC_STAGING_SECRET_KEY            local service-role/secret key
 *   RPC_STAGING_API_BASE_URL          e.g. http://localhost:3031 (next start on isolated env)
 *   RPC_STAGING_DB_CONTAINER          e.g. supabase_db_studyhub-rpc-staging (psql via docker exec)
 * Optional:
 *   STUDYHUB_REAL_DATASETS_DIR        folder with METEOROLOGY_900 / AIRLAW_500 datasets
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createServerClient } from "@supabase/ssr";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildLosslessCommitChunks } from "@/lib/import/commit-chunker";
import { detectBatchDuplicates } from "@/lib/import/duplicate-detector";
import type { ExtendedImportPreviewResult } from "@/lib/import/index";
import type { ImportCommitResponse, ParsedQuestion } from "@/types/import";

const PRODUCTION_PROJECT_REF = "cuoaifyupfmkstqhcjwy";

interface StagingConfig {
  url: string;
  publishableKey: string;
  secretKey: string;
  apiBaseUrl: string;
  dbContainer: string;
}

function loadStagingConfig(): StagingConfig | null {
  const url = process.env.RPC_STAGING_SUPABASE_URL?.trim();
  const publishableKey = process.env.RPC_STAGING_PUBLISHABLE_KEY?.trim();
  const secretKey = process.env.RPC_STAGING_SECRET_KEY?.trim();
  const apiBaseUrl = process.env.RPC_STAGING_API_BASE_URL?.trim().replace(/\/+$/, "");
  const dbContainer = process.env.RPC_STAGING_DB_CONTAINER?.trim();
  if (!url || !publishableKey || !secretKey || !apiBaseUrl || !dbContainer) {
    return null;
  }
  const loopback = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
  const supaHost = new URL(url).hostname;
  const apiHost = new URL(apiBaseUrl).hostname;
  if (
    !loopback.has(supaHost) ||
    !loopback.has(apiHost) ||
    url.includes(PRODUCTION_PROJECT_REF) ||
    apiBaseUrl.includes(PRODUCTION_PROJECT_REF)
  ) {
    throw new Error(
      "Refusing to run lossless-import-rpc: RPC_STAGING_* must point at an isolated loopback stack.",
    );
  }
  return { url, publishableKey, secretKey, apiBaseUrl, dbContainer };
}

const CFG = loadStagingConfig();

const DATASETS_DIR =
  process.env.STUDYHUB_REAL_DATASETS_DIR ??
  "C:\\Users\\Admin\\.gemini\\antigravity\\brain\\b254e966-cfd6-4c0a-a67e-f42217736d59\\scratch\\real-datasets";
const MET_FILE = path.join(DATASETS_DIR, "METEOROLOGY_900_StudyHub.txt");
const AIR_FILE = path.join(DATASETS_DIR, "AIRLAW_500_StudyHub.txt");
const REAL_FILES_AVAILABLE = fs.existsSync(MET_FILE) && fs.existsSync(AIR_FILE);

/** Runs SQL inside the isolated Postgres container (never production). */
function psql(sql: string): string {
  if (!CFG) throw new Error("No staging config");
  return execFileSync(
    "docker",
    [
      "exec",
      "-i",
      CFG.dbContainer,
      "psql",
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-At",
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      sql,
    ],
    { encoding: "utf8" },
  ).trim();
}

function rpcCallCount(): number {
  const out = psql(
    "SELECT COALESCE((SELECT calls FROM pg_stat_user_functions WHERE schemaname = 'public' AND funcname = 'commit_import_occurrences'), 0);",
  );
  return Number(out);
}

async function waitForRpcCallsAtLeast(expected: number, timeoutMs = 20_000): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  let current = rpcCallCount();
  while (current < expected && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 500));
    current = rpcCallCount();
  }
  return current;
}

function sessionLedger(studySetId: string, importSessionId: string): {
  sessions: number;
  occurrences: number;
  persisted: number;
  excluded: number;
  failed: number;
} {
  const out = psql(
    `SELECT
       (SELECT count(*) FROM public.import_sessions WHERE study_set_id = '${studySetId}' AND import_session_id = '${importSessionId}'),
       count(*),
       count(*) FILTER (WHERE persistence_result = 'persisted'),
       count(*) FILTER (WHERE persistence_result = 'excluded'),
       count(*) FILTER (WHERE persistence_result = 'failed')
     FROM public.import_session_occurrences
     WHERE study_set_id = '${studySetId}' AND import_session_id = '${importSessionId}';`,
  );
  const [sessions, occurrences, persisted, excluded, failed] = out.split("|").map(Number);
  return {
    sessions: sessions!,
    occurrences: occurrences!,
    persisted: persisted!,
    excluded: excluded!,
    failed: failed!,
  };
}

function integrity(studySetId: string): {
  cachedCount: number;
  realCount: number;
  minPos: number;
  maxPos: number;
  distinctPos: number;
  orphanOptions: number;
  mismatchedOptionSet: number;
  questionsWithoutOptions: number;
} {
  const out = psql(
    `SELECT
       (SELECT question_count FROM public.study_sets WHERE id = '${studySetId}'),
       (SELECT count(*) FROM public.questions WHERE study_set_id = '${studySetId}'),
       (SELECT COALESCE(min(position), 0) FROM public.questions WHERE study_set_id = '${studySetId}'),
       (SELECT COALESCE(max(position), -1) FROM public.questions WHERE study_set_id = '${studySetId}'),
       (SELECT count(DISTINCT position) FROM public.questions WHERE study_set_id = '${studySetId}'),
       (SELECT count(*) FROM public.question_options o LEFT JOIN public.questions q ON q.id = o.question_id WHERE o.study_set_id = '${studySetId}' AND q.id IS NULL),
       (SELECT count(*) FROM public.question_options o JOIN public.questions q ON q.id = o.question_id WHERE q.study_set_id = '${studySetId}' AND o.study_set_id IS DISTINCT FROM q.study_set_id),
       (SELECT count(*) FROM public.questions q WHERE q.study_set_id = '${studySetId}' AND NOT EXISTS (SELECT 1 FROM public.question_options o WHERE o.question_id = q.id));`,
  );
  const v = out.split("|").map(Number);
  return {
    cachedCount: v[0]!,
    realCount: v[1]!,
    minPos: v[2]!,
    maxPos: v[3]!,
    distinctPos: v[4]!,
    orphanOptions: v[5]!,
    mismatchedOptionSet: v[6]!,
    questionsWithoutOptions: v[7]!,
  };
}

function expectIntegrity(studySetId: string, expectedRows: number): void {
  const i = integrity(studySetId);
  expect(i.realCount, "real question rows").toBe(expectedRows);
  expect(i.cachedCount, "study_sets.question_count == real rows").toBe(i.realCount);
  expect(i.distinctPos, "positions unique").toBe(i.realCount);
  if (expectedRows > 0) {
    expect(i.maxPos - i.minPos + 1, "positions contiguous").toBe(i.realCount);
  }
  expect(i.orphanOptions, "orphan options").toBe(0);
  expect(i.mismatchedOptionSet, "options study_set_id mismatch").toBe(0);
  expect(i.questionsWithoutOptions, "questions without options").toBe(0);
}

interface DbQuestion {
  id: string;
  position: number;
  prompt: string;
  options: Array<{ position: number; content: string; is_correct: boolean }>;
}

async function fetchDbQuestions(
  admin: SupabaseClient,
  studySetId: string,
): Promise<DbQuestion[]> {
  const qs: Array<{ id: string; position: number; prompt: string }> = [];
  for (let off = 0; ; off += 1000) {
    const { data, error } = await admin
      .from("questions")
      .select("id, position, prompt")
      .eq("study_set_id", studySetId)
      .order("position", { ascending: true })
      .order("id", { ascending: true })
      .range(off, off + 999);
    if (error) throw error;
    qs.push(...(data ?? []));
    if ((data ?? []).length < 1000) break;
  }
  const opts: Array<{ question_id: string; position: number; content: string; is_correct: boolean }> = [];
  for (let off = 0; ; off += 1000) {
    const { data, error } = await admin
      .from("question_options")
      .select("question_id, position, content, is_correct")
      .eq("study_set_id", studySetId)
      .order("question_id", { ascending: true })
      .order("position", { ascending: true })
      .range(off, off + 999);
    if (error) throw error;
    opts.push(...(data ?? []));
    if ((data ?? []).length < 1000) break;
  }
  const byQ = new Map<string, DbQuestion["options"]>();
  for (const o of opts) {
    const list = byQ.get(o.question_id) ?? [];
    list.push({ position: o.position, content: o.content, is_correct: o.is_correct });
    byQ.set(o.question_id, list);
  }
  return qs.map((q) => ({
    ...q,
    options: (byQ.get(q.id) ?? []).sort((a, b) => a.position - b.position),
  }));
}

function expectExactSourceParity(db: DbQuestion[], src: ParsedQuestion[]): void {
  expect(db).toHaveLength(src.length);
  for (let i = 0; i < src.length; i += 1) {
    const s = src[i]!;
    const d = db[i]!;
    expect(d.prompt, `Q#${i + 1} prompt`).toBe(s.prompt.trim());
    expect(d.options.map((o) => o.position), `Q#${i + 1} positions`).toEqual(
      s.options.map((_, k) => k),
    );
    expect(d.options.map((o) => o.content), `Q#${i + 1} option order`).toEqual(
      s.options.map((o) => o.content.trim()),
    );
    expect(d.options.map((o) => o.is_correct), `Q#${i + 1} is_correct`).toEqual(
      s.options.map((o) => o.isCorrect),
    );
  }
}

async function mintSsrCookieHeader(email: string, password: string): Promise<string> {
  const jar = new Map<string, string>();
  const ssr = createServerClient(CFG!.url, CFG!.publishableKey, {
    cookies: {
      getAll: () => Array.from(jar.entries()).map(([name, value]) => ({ name, value })),
      setAll: (cookies) => {
        for (const { name, value } of cookies) {
          if (!value) jar.delete(name);
          else jar.set(name, value);
        }
      },
    },
  });
  const { error } = await ssr.auth.signInWithPassword({ email, password });
  if (error) throw new Error(`SSR sign-in failed: ${error.message}`);
  return Array.from(jar.entries())
    .map(([n, v]) => `${n}=${v}`)
    .join("; ");
}

interface Actor {
  id: string;
  email: string;
  client: SupabaseClient;
  cookie: string;
}

describe.skipIf(!CFG)(
  "Lossless Import — REAL commit_import_occurrences RPC path on ISOLATED local Supabase (0022 applied)",
  () => {
    let admin: SupabaseClient;
    const runToken = randomUUID().slice(0, 8);
    const password = `RpcStaging!${randomUUID().slice(0, 10)}9a`;
    let owner: Actor;
    let stranger: Actor;
    let viewer: Actor;
    let parsedMet: ExtendedImportPreviewResult | null = null;
    let parsedAir: ExtendedImportPreviewResult | null = null;

    async function makeActor(label: string): Promise<Actor> {
      const email = `rpc-staging-${label}-${runToken}@studyhub-ephemeral.test`;
      const { data, error } = await admin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { display_name: `RPC Staging ${label}` },
      });
      if (error || !data.user) throw new Error(`createUser ${label}: ${error?.message}`);
      const client = createClient(CFG!.url, CFG!.publishableKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { error: signErr } = await client.auth.signInWithPassword({ email, password });
      if (signErr) throw new Error(`signIn ${label}: ${signErr.message}`);
      const cookie = await mintSsrCookieHeader(email, password);
      return { id: data.user.id, email, client, cookie };
    }

    async function clearRateLimits(): Promise<void> {
      await admin.from("api_rate_limits").delete().like("bucket_key", "%user:%");
    }

    async function createSet(actor: Actor, title: string): Promise<string> {
      const { data, error } = await actor.client
        .from("study_sets")
        .insert({ owner_id: actor.id, title, set_type: "multiple_choice", visibility: "private" })
        .select("id")
        .single();
      if (error || !data) throw new Error(`createSet: ${error?.message}`);
      return data.id as string;
    }

    async function parseFile(actor: Actor, filePath: string): Promise<ExtendedImportPreviewResult> {
      await clearRateLimits();
      const bytes = fs.readFileSync(filePath);
      const form = new FormData();
      form.append(
        "file",
        new File([new Uint8Array(bytes)], path.basename(filePath), { type: "text/plain" }),
      );
      const res = await fetch(`${CFG!.apiBaseUrl}/api/import/parse`, {
        method: "POST",
        headers: { Cookie: actor.cookie },
        body: form,
      });
      expect(res.status, `parse ${path.basename(filePath)}`).toBe(200);
      return ((await res.json()) as { data: ExtendedImportPreviewResult }).data;
    }

    async function parsePaste(actor: Actor, rawText: string): Promise<ExtendedImportPreviewResult> {
      await clearRateLimits();
      const res = await fetch(`${CFG!.apiBaseUrl}/api/import/parse`, {
        method: "POST",
        headers: { "content-type": "application/json", Cookie: actor.cookie },
        body: JSON.stringify({ rawText, fileName: "pasted-input.txt" }),
      });
      expect(res.status, "parse paste").toBe(200);
      return ((await res.json()) as { data: ExtendedImportPreviewResult }).data;
    }

    async function commitRaw(
      actor: Actor,
      payload: Record<string, unknown>,
    ): Promise<{
      status: number;
      commitPath: string | null;
      body: { data?: ImportCommitResponse; error?: { code: string; message: string } };
    }> {
      const res = await fetch(`${CFG!.apiBaseUrl}/api/import/commit`, {
        method: "POST",
        headers: { "content-type": "application/json", Cookie: actor.cookie },
        body: JSON.stringify(payload),
      });
      return {
        status: res.status,
        commitPath: res.headers.get("x-studyhub-commit-path"),
        body: await res.json(),
      };
    }

    /** Mirrors ImportWizard: lossless chunks, one session, per-chunk idempotency key. */
    async function commitAll(params: {
      actor: Actor;
      studySetId: string;
      questions: ParsedQuestion[];
      duplicatePolicy?: "keep_both" | "skip" | "replace";
      fileName?: string;
      sourceFormat?: string;
    }): Promise<{
      sessionId: string;
      responses: ImportCommitResponse[];
      payloads: Record<string, unknown>[];
      last: ImportCommitResponse;
    }> {
      await clearRateLimits();
      const chunks = buildLosslessCommitChunks(params.questions);
      const sessionId = randomUUID();
      let importJobId: string | undefined;
      const responses: ImportCommitResponse[] = [];
      const payloads: Record<string, unknown>[] = [];
      for (let i = 0; i < chunks.length; i += 1) {
        const payload: Record<string, unknown> = {
          studySetId: params.studySetId,
          importSessionId: sessionId,
          idempotencyKey: `${sessionId}-chunk-${i}`,
          ...(importJobId ? { importJobId } : {}),
          isFirstChunk: i === 0,
          isFinalChunk: i === chunks.length - 1,
          chunkIndex: chunks[i]!.chunkIndex,
          totalChunks: chunks.length,
          ...(params.duplicatePolicy ? { duplicatePolicy: params.duplicatePolicy } : {}),
          ...(params.fileName ? { fileName: params.fileName } : {}),
          ...(params.sourceFormat ? { sourceFormat: params.sourceFormat } : {}),
          totalDetectedOverall: params.questions.length,
          questions: chunks[i]!.items,
        };
        const { status, commitPath, body } = await commitRaw(params.actor, payload);
        expect(status, `chunk ${i}: ${JSON.stringify(body).slice(0, 600)}`).toBe(200);
        expect(commitPath, `chunk ${i} X-StudyHub-Commit-Path header`).toBe("rpc");
        importJobId = body.data!.importJobId ?? importJobId;
        payloads.push({ ...payload, ...(importJobId ? { importJobId } : {}) });
        responses.push(body.data!);
      }
      return { sessionId, responses, payloads, last: responses[responses.length - 1]! };
    }

    beforeAll(async () => {
      admin = createClient(CFG!.url, CFG!.secretKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      // Isolation proof: the DB must report the 0022 RPC and function stats tracking.
      expect(psql("SELECT to_regprocedure('public.commit_import_occurrences(uuid,uuid,text,integer,integer,uuid,jsonb)') IS NOT NULL;")).toBe("t");
      expect(["pl", "all"]).toContain(psql("SHOW track_functions;"));
      owner = await makeActor("owner");
      stranger = await makeActor("stranger");
      viewer = await makeActor("viewer");
      if (REAL_FILES_AVAILABLE) {
        parsedMet = await parseFile(owner, MET_FILE);
        parsedAir = await parseFile(owner, AIR_FILE);
        expect(parsedMet.questions).toHaveLength(900);
        expect(parsedAir.questions).toHaveLength(500);
      }
    }, 120_000);

    afterAll(async () => {
      if (!admin) return;
      for (const a of [owner, stranger, viewer]) {
        if (!a) continue;
        await admin.from("study_sets").delete().eq("owner_id", a.id);
        await admin.from("import_jobs").delete().eq("user_id", a.id);
        await admin.auth.admin.deleteUser(a.id);
      }
    }, 60_000);

    it.skipIf(!REAL_FILES_AVAILABLE)(
      "1+2+4: METEOROLOGY 900 default (no policy) -> RPC used (pg_stat + ledger), 2 chunks 500+400, 900/900 exact order & is_correct; chunk retry + concurrent replay add 0 rows",
      async () => {
        const setId = await createSet(owner, "RPC METEOROLOGY 900 default");
        const callsBefore = rpcCallCount();
        const detected = detectBatchDuplicates(parsedMet!.questions);
        const run = await commitAll({
          actor: owner,
          studySetId: setId,
          questions: detected.questions,
          fileName: "METEOROLOGY_900_StudyHub.txt",
          sourceFormat: parsedMet!.format,
        });

        // RPC evidence: pg_stat_user_functions + 0022 ledger rows (only the RPC writes them)
        const callsAfter = await waitForRpcCallsAtLeast(callsBefore + 2);
        expect(callsAfter - callsBefore, "commit_import_occurrences calls").toBeGreaterThanOrEqual(2);
        const ledger = sessionLedger(setId, run.sessionId);
        expect(ledger).toEqual({ sessions: 1, occurrences: 900, persisted: 900, excluded: 0, failed: 0 });

        // Multi-chunk cumulative accounting
        expect(run.responses).toHaveLength(2);
        expect(run.responses[0]!.chunkAccounting.submitted).toBe(500);
        expect(run.responses[1]!.chunkAccounting.submitted).toBe(400);
        expect(run.responses[0]!.sessionAccounting.persisted).toBe(500);
        expect(run.responses[1]!.sessionAccounting.persisted).toBe(900);
        expect(run.responses[0]!.importedCount).toBe(500);
        expect(run.responses[1]!.importedCount).toBe(400);
        expect(run.last.sessionAccounting.excluded).toBe(0);
        expect(run.last.sessionAccounting.failed).toBe(0);
        expect(run.last.reconciliation.isBalanced).toBe(true);
        expect(run.last.reconciliation.dbQuestionCount).toBe(900);
        expect(run.last.totalSetQuestions).toBe(900);

        const db = await fetchDbQuestions(admin, setId);
        expectExactSourceParity(db, parsedMet!.questions);
        expect(db[529]!.options.map((o) => o.is_correct)).toEqual([false, false, false, true]);
        expect(db[534]!.options.map((o) => o.is_correct)).toEqual([false, true, false, false]);
        expectIntegrity(setId, 900);

        // Retry chunk 0 sequentially + concurrent double submit of chunk 1 -> 0 extra rows
        await clearRateLimits();
        const retry0 = await commitRaw(owner, run.payloads[0]!);
        expect(retry0.status).toBe(200);
        expect(retry0.commitPath, "retry0 X-StudyHub-Commit-Path").toBe("rpc");
        expect(retry0.body.data!.idempotentReplay).toBe(true);
        expect(retry0.body.data!.importedCount).toBe(0);
        expect(retry0.body.data!.replayedCount).toBe(500);
        const [c1, c2] = await Promise.all([
          commitRaw(owner, run.payloads[1]!),
          commitRaw(owner, run.payloads[1]!),
        ]);
        expect(c1.status).toBe(200);
        expect(c2.status).toBe(200);
        expect(c1.commitPath, "concurrent c1 X-StudyHub-Commit-Path").toBe("rpc");
        expect(c2.commitPath, "concurrent c2 X-StudyHub-Commit-Path").toBe("rpc");
        expect(c1.body.data!.importedCount + c2.body.data!.importedCount).toBe(0);
        expect(c1.body.data!.sessionAccounting.persisted).toBe(900);
        expect(c2.body.data!.sessionAccounting.persisted).toBe(900);
        expectIntegrity(setId, 900);
        expect(sessionLedger(setId, run.sessionId).occurrences).toBe(900);
      },
      240_000,
    );

    it.skipIf(!REAL_FILES_AVAILABLE)(
      "2: AIR LAW 500 UI default (keep_both) -> 500/500 exact; 3: explicit skip -> 493 rows + 7 exact duplicates reported",
      async () => {
        const detected = detectBatchDuplicates(parsedAir!.questions);

        const keepSet = await createSet(owner, "RPC AIRLAW keep_both");
        const keep = await commitAll({
          actor: owner,
          studySetId: keepSet,
          questions: detected.questions,
          duplicatePolicy: "keep_both",
          fileName: "AIRLAW_500_StudyHub.txt",
          sourceFormat: parsedAir!.format,
        });
        expect(keep.last.sessionAccounting.persisted).toBe(500);
        expect(sessionLedger(keepSet, keep.sessionId)).toEqual({
          sessions: 1, occurrences: 500, persisted: 500, excluded: 0, failed: 0,
        });
        expectExactSourceParity(await fetchDbQuestions(admin, keepSet), parsedAir!.questions);
        expectIntegrity(keepSet, 500);

        const skipSet = await createSet(owner, "RPC AIRLAW skip");
        const skip = await commitAll({
          actor: owner,
          studySetId: skipSet,
          questions: detected.questions,
          duplicatePolicy: "skip",
          fileName: "AIRLAW_500_StudyHub.txt",
          sourceFormat: parsedAir!.format,
        });
        expect(skip.last.sessionAccounting.persisted).toBe(493);
        expect(skip.last.sessionAccounting.excluded).toBe(7);
        expect(skip.last.sessionAccounting.failed).toBe(0);
        const excluded = skip.responses
          .flatMap((r) => r.outcomes)
          .filter((o) => o.persistenceResult === "excluded");
        expect(excluded.map((o) => o.sourceIndex).sort((a, b) => a! - b!)).toEqual([
          85, 456, 457, 458, 459, 460, 462,
        ]);
        for (const o of excluded) expect(o.reasonKind).toBe("duplicate_policy_skip");
        expect(sessionLedger(skipSet, skip.sessionId)).toEqual({
          sessions: 1, occurrences: 500, persisted: 493, excluded: 7, failed: 0,
        });
        const excludedIdx = new Set([85, 456, 457, 458, 459, 460, 462]);
        const expectedKept = parsedAir!.questions.filter((_, i) => !excludedIdx.has(i + 1));
        expectExactSourceParity(await fetchDbQuestions(admin, skipSet), expectedKept);
        expectIntegrity(skipSet, 493);
      },
      240_000,
    );

    it.skipIf(!REAL_FILES_AVAILABLE)(
      "3: METEOROLOGY explicit skip keeps reordered-option questions (#530/#535, #37/#893) and drops only exact duplicates",
      async () => {
        const detected = detectBatchDuplicates(parsedMet!.questions);
        const setId = await createSet(owner, "RPC METEOROLOGY skip");
        const run = await commitAll({
          actor: owner,
          studySetId: setId,
          questions: detected.questions,
          duplicatePolicy: "skip",
        });
        const excluded = run.responses
          .flatMap((r) => r.outcomes)
          .filter((o) => o.persistenceResult === "excluded");
        expect(excluded.length).toBe(detected.exactCount);
        expect(run.last.sessionAccounting.persisted).toBe(900 - detected.exactCount);
        const excludedIdx = new Set(excluded.map((o) => o.sourceIndex));
        for (const keepIdx of [37, 893, 530, 535]) expect(excludedIdx.has(keepIdx)).toBe(false);
        const expectedKept = parsedMet!.questions.filter((_, i) => !excludedIdx.has(i + 1));
        expectExactSourceParity(await fetchDbQuestions(admin, setId), expectedKept);
        expectIntegrity(setId, 900 - detected.exactCount);
      },
      240_000,
    );

    it("2: 100 identical questions, default (no policy) -> 100/100 via RPC", async () => {
      const raw = Array.from({ length: 100 }, (_, i) =>
        [`${i + 1}. What colour are runway markings?`, "A. Blue.", "*B. White.", "C. Red.", "D. Yellow.", ""].join("\n"),
      ).join("\n");
      const parsed = await parsePaste(owner, raw);
      expect(parsed.questions).toHaveLength(100);
      const setId = await createSet(owner, "RPC 100 identical");
      const run = await commitAll({
        actor: owner,
        studySetId: setId,
        questions: detectBatchDuplicates(parsed.questions).questions,
      });
      expect(run.last.sessionAccounting.persisted).toBe(100);
      expect(sessionLedger(setId, run.sessionId).persisted).toBe(100);
      expectExactSourceParity(await fetchDbQuestions(admin, setId), parsed.questions);
      expectIntegrity(setId, 100);
    }, 60_000);

    it("3: skip keeps reordered options + different correct answer; drops verbatim copy", async () => {
      const raw = [
        "1. In which month does the humid monsoon in India start?", "A. In December.", "B. In October.", "C. In March.", "*D. In June", "",
        "2. In which month does the humid monsoon in India start?", "A. In October.", "*B. In June", "C. In December.", "D. In March.", "",
        "3. In which month does the humid monsoon in India start?", "*A. In December.", "B. In October.", "C. In March.", "D. In June", "",
        "4. In which month does the humid monsoon in India start?", "A. In December.", "B. In October.", "C. In March.", "*D. In June", "",
      ].join("\n");
      const parsed = await parsePaste(owner, raw);
      const setId = await createSet(owner, "RPC skip reorder");
      const run = await commitAll({
        actor: owner,
        studySetId: setId,
        questions: detectBatchDuplicates(parsed.questions).questions,
        duplicatePolicy: "skip",
      });
      expect(run.last.sessionAccounting.persisted).toBe(3);
      expect(run.last.sessionAccounting.excluded).toBe(1);
      const ex = run.last.outcomes.filter((o) => o.persistenceResult === "excluded");
      expect(ex.map((o) => o.sourceIndex)).toEqual([4]);
      expectExactSourceParity(await fetchDbQuestions(admin, setId), parsed.questions.slice(0, 3));
      expectIntegrity(setId, 3);
    }, 60_000);

    it("4: partial failure (one bad item) -> others persist via RPC savepoint, failed reported, retry completes", async () => {
      const raw = Array.from({ length: 5 }, (_, i) =>
        [`${i + 1}. RPC partial failure question ${i + 1}?`, `*A. Correct ${i + 1}`, `B. Wrong ${i + 1}`, ""].join("\n"),
      ).join("\n");
      const parsed = await parsePaste(owner, raw);
      const setId = await createSet(owner, "RPC partial failure");
      const missingPassageId = randomUUID();
      const broken = parsed.questions.map((q, i) => (i === 2 ? { ...q, passageId: missingPassageId } : q));
      const callsBefore = rpcCallCount();
      const sessionId = randomUUID();
      const chunk = buildLosslessCommitChunks(broken)[0]!;
      await clearRateLimits();
      const first = await commitRaw(owner, {
        studySetId: setId,
        importSessionId: sessionId,
        idempotencyKey: `${sessionId}-chunk-0`,
        isFirstChunk: true,
        isFinalChunk: true,
        chunkIndex: 0,
        totalChunks: 1,
        totalDetectedOverall: 5,
        questions: chunk.items,
      });
      expect(first.status, JSON.stringify(first.body).slice(0, 600)).toBe(200);
      expect(first.commitPath, "partial failure X-StudyHub-Commit-Path").toBe("rpc");
      const d = first.body.data!;
      expect(d.sessionAccounting.persisted).toBe(4);
      expect(d.sessionAccounting.failed).toBe(1);
      expect(d.reconciliation.isBalanced).toBe(false);
      const failed = d.outcomes.filter((o) => o.persistenceResult === "failed");
      expect(failed).toHaveLength(1);
      expect(failed[0]!.sourceIndex).toBe(3);
      expect(failed[0]!.errorCode).toBeTruthy();
      expect(sessionLedger(setId, sessionId)).toEqual({
        sessions: 1, occurrences: 5, persisted: 4, excluded: 0, failed: 1,
      });
      expect(await waitForRpcCallsAtLeast(callsBefore + 1)).toBeGreaterThan(callsBefore);
      expectIntegrity(setId, 4);

      const { error: pErr } = await owner.client.from("shared_passages").insert({
        id: missingPassageId,
        study_set_id: setId,
        owner_id: owner.id,
        title: "Recovered passage",
        content_text: "Passage created before retry.",
      });
      expect(pErr).toBeNull();
      const retryChunk = buildLosslessCommitChunks([broken[2]!])[0]!;
      const retry = await commitRaw(owner, {
        studySetId: setId,
        importSessionId: sessionId,
        importJobId: d.importJobId ?? undefined,
        idempotencyKey: `${sessionId}-retry-q3`,
        isFirstChunk: false,
        isFinalChunk: true,
        chunkIndex: 0,
        totalChunks: 1,
        mode: "append",
        totalDetectedOverall: 5,
        questions: retryChunk.items,
      });
      expect(retry.status, JSON.stringify(retry.body).slice(0, 600)).toBe(200);
      expect(retry.commitPath, "retry X-StudyHub-Commit-Path").toBe("rpc");
      expect(retry.body.data!.importedCount).toBe(1);
      expect(retry.body.data!.sessionAccounting.persisted).toBe(5);
      expect(retry.body.data!.sessionAccounting.failed).toBe(0);
      expect(sessionLedger(setId, sessionId)).toEqual({
        sessions: 1, occurrences: 5, persisted: 5, excluded: 0, failed: 0,
      });
      expectIntegrity(setId, 5);
    }, 60_000);

    it("6: pre-drifted study_sets.question_count never blocks an RPC import (guard_study_set_owner_fields 42501)", async () => {
      const raw = [
        "1. Drift baseline A?", "*A. yes", "B. no", "",
        "2. Drift baseline B?", "*A. yes", "B. no", "",
      ].join("\n");
      const setId = await createSet(owner, "RPC drifted counter");
      const first = await commitAll({ actor: owner, studySetId: setId, questions: (await parsePaste(owner, raw)).questions });
      expect(first.last.sessionAccounting.persisted).toBe(2);
      expectIntegrity(setId, 2);

      // Simulate legacy drift (postgres session: auth.uid() IS NULL so the guard allows it)
      psql(`UPDATE public.study_sets SET question_count = question_count + 1 WHERE id = '${setId}';`);
      expect(integrity(setId).cachedCount).toBe(3);

      const more = await parsePaste(owner, ["1. Drift follow-up C?", "*A. yes", "B. no", ""].join("\n"));
      const second = await commitAll({ actor: owner, studySetId: setId, questions: more.questions });
      expect(second.last.sessionAccounting.persisted).toBe(1);
      expect(second.last.sessionAccounting.failed).toBe(0);
      expect(second.last.reconciliation.dbQuestionCount).toBe(3);
      expect(second.last.reconciliation.countTriggerSynced).toBe(false);
      expect(second.last.reconciliation.isBalanced).toBe(true);
      expect(sessionLedger(setId, second.sessionId).persisted).toBe(1);
      expect(integrity(setId).realCount).toBe(3);
    }, 60_000);

    it("5: RLS — stranger/viewer/anon cannot read/write owner's import ledger nor commit into owner's set", async () => {
      const raw = Array.from({ length: 3 }, (_, i) =>
        [`${i + 1}. RLS probe question ${i + 1}?`, `*A. Yes ${i + 1}`, `B. No ${i + 1}`, ""].join("\n"),
      ).join("\n");
      const parsed = await parsePaste(owner, raw);
      const setId = await createSet(owner, "RPC RLS target");
      const run = await commitAll({ actor: owner, studySetId: setId, questions: parsed.questions });
      expect(run.last.sessionAccounting.persisted).toBe(3);
      const { error: memErr } = await admin
        .from("study_set_members")
        .insert({ study_set_id: setId, user_id: viewer.id, role: "viewer", invited_by: owner.id });
      expect(memErr).toBeNull();

      // Owner sanity: can read own ledger through RLS and via GET /api/import/sessions/[sessionId] (get_import_session_status RPC)
      const ownSess = await owner.client.from("import_sessions").select("id").eq("study_set_id", setId);
      expect(ownSess.error).toBeNull();
      expect(ownSess.data).toHaveLength(1);
      const ownOcc = await owner.client.from("import_session_occurrences").select("id").eq("study_set_id", setId);
      expect(ownOcc.data).toHaveLength(3);
      const ownerStatusHttp = await fetch(
        `${CFG!.apiBaseUrl}/api/import/sessions/${run.sessionId}?studySetId=${setId}`,
        { headers: { Cookie: owner.cookie } },
      );
      expect(ownerStatusHttp.status, "owner session status HTTP").toBe(200);
      const ownerStatusJson = (await ownerStatusHttp.json()) as {
        data?: { sessionAccounting?: { persisted?: number }; reconciliation?: { dbQuestionCount?: number } };
      };
      expect(ownerStatusJson.data?.sessionAccounting?.persisted).toBe(3);
      expect(ownerStatusJson.data?.reconciliation?.dbQuestionCount).toBe(3);

      const before = sessionLedger(setId, run.sessionId);
      const rpcArgs = {
        p_study_set_id: setId,
        p_import_session_id: randomUUID(),
        p_mode: "append",
        p_total_detected: 1,
        p_chunk_index: 0,
        p_import_job_id: null,
        p_occurrences: [],
      };

      for (const actor of [stranger, viewer]) {
        const sel = await actor.client.from("import_sessions").select("id").eq("study_set_id", setId);
        expect(sel.error).toBeNull();
        expect(sel.data, "cannot read sessions").toHaveLength(0);
        const selOcc = await actor.client.from("import_session_occurrences").select("id").eq("study_set_id", setId);
        expect(selOcc.data, "cannot read occurrences").toHaveLength(0);

        const ins = await actor.client.from("import_sessions").insert({
          study_set_id: setId, import_session_id: randomUUID(), user_id: actor.id,
        });
        expect(ins.error, "insert session denied").not.toBeNull();
        const sessRow = psql(`SELECT id FROM public.import_sessions WHERE study_set_id = '${setId}' LIMIT 1;`);
        const insOcc = await actor.client.from("import_session_occurrences").insert({
          import_session_row_id: sessRow, study_set_id: setId, import_session_id: run.sessionId,
          occurrence_id: randomUUID(), persistence_result: "persisted",
        });
        expect(insOcc.error, "insert occurrence denied").not.toBeNull();
        const upd = await actor.client.from("import_sessions").update({ status: "completed" }).eq("study_set_id", setId).select("id");
        expect(upd.data ?? []).toHaveLength(0);
        const updOcc = await actor.client.from("import_session_occurrences").update({ persistence_result: "failed" }).eq("study_set_id", setId).select("id");
        expect(updOcc.data ?? []).toHaveLength(0);
        const del = await actor.client.from("import_session_occurrences").delete().eq("study_set_id", setId).select("id");
        expect(del.data ?? []).toHaveLength(0);
        const delS = await actor.client.from("import_sessions").delete().eq("study_set_id", setId).select("id");
        expect(delS.data ?? []).toHaveLength(0);

        const rpc = await actor.client.rpc("commit_import_occurrences", rpcArgs);
        expect(rpc.error, "direct RPC forbidden").not.toBeNull();
        expect(rpc.error!.code).toBe("42501");
        const status = await actor.client.rpc("get_import_session_status", {
          p_study_set_id: setId, p_import_session_id: run.sessionId,
        });
        expect(status.error, "status RPC forbidden").not.toBeNull();

        await clearRateLimits();
        const http = await commitRaw(actor, {
          studySetId: setId,
          importSessionId: randomUUID(),
          idempotencyKey: `${randomUUID()}-chunk-0`,
          isFirstChunk: true,
          isFinalChunk: true,
          chunkIndex: 0,
          totalChunks: 1,
          totalDetectedOverall: 3,
          questions: buildLosslessCommitChunks(parsed.questions)[0]!.items,
        });
        expect([403, 404], `HTTP commit as ${actor.email}`).toContain(http.status);
        const statusHttp = await fetch(
          `${CFG!.apiBaseUrl}/api/import/sessions/${run.sessionId}?studySetId=${setId}`,
          { headers: { Cookie: actor.cookie } },
        );
        expect([403, 404], `HTTP session status as ${actor.email}`).toContain(statusHttp.status);
      }

      const anon = createClient(CFG!.url, CFG!.publishableKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const anonSel = await anon.from("import_sessions").select("id");
      expect(anonSel.error ?? (anonSel.data?.length ? "leak" : null), "anon select denied/empty").not.toBe("leak");
      expect(anonSel.data ?? []).toHaveLength(0);
      const anonOcc = await anon.from("import_session_occurrences").select("id");
      expect(anonOcc.data ?? []).toHaveLength(0);
      const anonRpc = await anon.rpc("commit_import_occurrences", rpcArgs);
      expect(anonRpc.error, "anon RPC denied").not.toBeNull();
      const anonHttp = await fetch(`${CFG!.apiBaseUrl}/api/import/commit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ studySetId: setId, questions: [] }),
      });
      expect(anonHttp.status).toBe(401);
      const anonStatusHttp = await fetch(
        `${CFG!.apiBaseUrl}/api/import/sessions/${run.sessionId}?studySetId=${setId}`,
      );
      expect(anonStatusHttp.status).toBe(401);

      // Nothing changed
      expect(sessionLedger(setId, run.sessionId)).toEqual(before);
      expect(Number(psql(`SELECT count(*) FROM public.import_sessions WHERE study_set_id = '${setId}';`))).toBe(1);
      expectIntegrity(setId, 3);
    }, 90_000);
  },
);
