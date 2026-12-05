// @vitest-environment node
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createServerClient } from "@supabase/ssr";
import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import ExcelJS from "exceljs";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { POST as postImportCommit } from "@/app/api/import/commit/route";
import { POST as postImportParse } from "@/app/api/import/parse/route";
import { buildLosslessCommitChunks } from "@/lib/import/commit-chunker";
import { detectBatchDuplicates } from "@/lib/import/duplicate-detector";
import type { ExtendedImportPreviewResult } from "@/lib/import/index";
import { withUserDecision } from "@/lib/import/occurrence-utils";
import * as authz from "@/lib/security/authz";
import { resetRateLimitStore } from "@/lib/security/rate-limit";
import type { Database } from "@/types/database";
import type { ImportCommitResponse, ParsedQuestion } from "@/types/import";

interface LiveSupabaseConfig {
  url: string;
  publishableKey: string;
  secretKey: string;
}

interface PreExistingSetSnapshot {
  id: string;
  owner_id: string;
  question_count: number;
  content_version: number;
  updated_at: string;
}

interface PersistedQuestionWithOptions {
  id: string;
  study_set_id: string;
  question_type: string;
  position: number;
  chapter: string | null;
  prompt: string;
  prompt_image_url: string | null;
  explanation: string | null;
  hint: string | null;
  source_metadata: Record<string, unknown> | null;
  options: Array<{
    id: string;
    question_id: string;
    position: number;
    label: string;
    content: string;
    image_url: string | null;
    media_id: string | null;
    is_correct: boolean;
  }>;
}

const PLACEHOLDER_MARKERS = [
  "your-project-ref",
  "your-supabase-",
  "your-publishable-key",
  "your-anon-key",
  "your-secret-key",
  "your-service-role-key",
  "placeholder",
  "example.supabase.co",
];

function isRealValue(val: string | undefined): val is string {
  if (!val) return false;
  const trimmed = val.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  return !PLACEHOLDER_MARKERS.some((m) => lower.includes(m));
}

/**
 * Loads `.env.local` into memory WITHOUT printing or logging any secret.
 */
function loadLiveSupabaseConfig(): LiveSupabaseConfig | null {
  const envMap: Record<string, string> = {};
  const envPath = path.resolve(process.cwd(), ".env.local");

  if (fs.existsSync(envPath)) {
    const raw = fs.readFileSync(envPath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let val = trimmed.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      envMap[key] = val;
      if (!process.env[key]) {
        process.env[key] = val;
      }
    }
  }

  const pick = (k: string): string | undefined => process.env[k] ?? envMap[k];
  const url = pick("NEXT_PUBLIC_SUPABASE_URL");
  const publishableKey =
    pick("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY") ||
    pick("NEXT_PUBLIC_SUPABASE_ANON_KEY");
  const secretKey =
    pick("SUPABASE_SECRET_KEY") || pick("SUPABASE_SERVICE_ROLE_KEY");

  if (!isRealValue(url) || !isRealValue(publishableKey) || !isRealValue(secretKey)) {
    return null;
  }

  return {
    url: url.trim(),
    publishableKey: publishableKey.trim(),
    secretKey: secretKey.trim(),
  };
}

const LIVE_CONFIG = loadLiveSupabaseConfig();
const LIVE_API_BASE_URL = (process.env.LIVE_API_BASE_URL ?? "")
  .trim()
  .replace(/\/+$/, "");

const STAGED_REAL_DATASETS_DIR =
  process.env.STUDYHUB_REAL_DATASETS_DIR ??
  "C:\\Users\\Admin\\.gemini\\antigravity\\brain\\b254e966-cfd6-4c0a-a67e-f42217736d59\\scratch\\real-datasets";
const RECOVERY_KIT_DIR = path.resolve(
  process.cwd(),
  "docs/audit/import-lossless-recovery",
);

const REAL_FILES_AVAILABLE =
  fs.existsSync(path.join(STAGED_REAL_DATASETS_DIR, "METEOROLOGY_900_StudyHub.txt")) &&
  fs.existsSync(path.join(STAGED_REAL_DATASETS_DIR, "METEOROLOGY_900_StudyHub.md")) &&
  fs.existsSync(path.join(STAGED_REAL_DATASETS_DIR, "METEOROLOGY_900_StudyHub.docx")) &&
  fs.existsSync(path.join(STAGED_REAL_DATASETS_DIR, "AIRLAW_500_StudyHub.txt")) &&
  fs.existsSync(path.join(RECOVERY_KIT_DIR, "METEOROLOGY_missing_2_StudyHub.txt")) &&
  fs.existsSync(path.join(RECOVERY_KIT_DIR, "AIRLAW_missing_7_StudyHub.txt"));

function makeDistinctPngBytes(seedByte: number): Uint8Array {
  // Valid 1x1 PNG with a custom tEXt ancillary chunk so SHA-256 differs deterministically
  const basePng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
    "base64",
  );
  // Build valid PNG tEXt chunk before IEND (last 12 bytes of basePng)
  const payload = Buffer.from(`Comment\0seed-${seedByte}`, "latin1");
  const chunkType = Buffer.from("tEXt", "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(payload.length, 0);

  // Compute standard CRC-32 over chunkType + payload
  let crc = 0xffffffff;
  for (const b of Buffer.concat([chunkType, payload])) {
    crc ^= b;
    for (let k = 0; k < 8; k += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 0);

  const iendOffset = basePng.length - 12;
  const combined = Buffer.concat([
    basePng.subarray(0, iendOffset),
    lenBuf,
    chunkType,
    payload,
    crcBuf,
    basePng.subarray(iendOffset),
  ]);
  return new Uint8Array(combined);
}

async function mintSsrCookieHeader(
  cfg: LiveSupabaseConfig,
  email: string,
  password: string,
): Promise<string> {
  const jar = new Map<string, string>();
  const ssrClient = createServerClient(cfg.url, cfg.publishableKey, {
    cookies: {
      getAll() {
        return Array.from(jar.entries()).map(([name, value]) => ({ name, value }));
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          if (!value) jar.delete(name);
          else jar.set(name, value);
        }
      },
    },
  });
  const { error } = await ssrClient.auth.signInWithPassword({ email, password });
  if (error) {
    throw new Error(`SSR cookie sign-in failed: ${error.message}`);
  }
  return Array.from(jar.entries())
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}

async function fetchAllStudySetSnapshots(
  admin: SupabaseClient<Database>,
  createdBeforeIso: string,
): Promise<PreExistingSetSnapshot[]> {
  const rows: PreExistingSetSnapshot[] = [];
  const pageSize = 1000;
  let offset = 0;
  while (true) {
    const { data, error } = await admin
      .from("study_sets")
      .select("id, owner_id, question_count, content_version, updated_at")
      .lt("created_at", createdBeforeIso)
      .order("id", { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (error) throw error;
    const batch = (data ?? []) as PreExistingSetSnapshot[];
    rows.push(...batch);
    if (batch.length < pageSize) break;
    offset += pageSize;
  }
  return rows;
}

async function fetchPersistedSetQuestionsAndOptions(
  admin: SupabaseClient<Database>,
  studySetId: string,
): Promise<{
  studySetQuestionCount: number;
  totalQuestions: number;
  totalOptions: number;
  questions: PersistedQuestionWithOptions[];
}> {
  const { data: setRow, error: setErr } = await admin
    .from("study_sets")
    .select("id, question_count")
    .eq("id", studySetId)
    .single();
  if (setErr || !setRow) {
    throw setErr ?? new Error(`Study set ${studySetId} not found`);
  }

  const rawQuestions: Array<{
    id: string;
    study_set_id: string;
    question_type: string;
    position: number;
    chapter: string | null;
    prompt: string;
    prompt_image_url: string | null;
    explanation: string | null;
    hint: string | null;
    source_metadata: unknown;
  }> = [];
  let qOffset = 0;
  while (true) {
    const { data, error } = await admin
      .from("questions")
      .select(
        "id, study_set_id, question_type, position, chapter, prompt, prompt_image_url, explanation, hint, source_metadata",
      )
      .eq("study_set_id", studySetId)
      .order("position", { ascending: true })
      .order("id", { ascending: true })
      .range(qOffset, qOffset + 999);
    if (error) throw error;
    const batch = data ?? [];
    rawQuestions.push(...batch);
    if (batch.length < 1000) break;
    qOffset += 1000;
  }

  const rawOptions: Array<{
    id: string;
    question_id: string;
    position: number;
    label: string;
    content: string;
    image_url: string | null;
    media_id: string | null;
    is_correct: boolean;
  }> = [];
  let oOffset = 0;
  while (true) {
    const { data, error } = await admin
      .from("question_options")
      .select(
        "id, question_id, position, label, content, image_url, media_id, is_correct",
      )
      .eq("study_set_id", studySetId)
      .order("question_id", { ascending: true })
      .order("position", { ascending: true })
      .order("id", { ascending: true })
      .range(oOffset, oOffset + 999);
    if (error) throw error;
    const batch = data ?? [];
    rawOptions.push(...batch);
    if (batch.length < 1000) break;
    oOffset += 1000;
  }

  const optsByQuestionId = new Map<
    string,
    PersistedQuestionWithOptions["options"]
  >();
  for (const opt of rawOptions) {
    const list = optsByQuestionId.get(opt.question_id) ?? [];
    list.push(opt);
    optsByQuestionId.set(opt.question_id, list);
  }
  for (const list of optsByQuestionId.values()) {
    list.sort((a, b) => a.position - b.position);
  }

  const questions: PersistedQuestionWithOptions[] = rawQuestions.map((q) => ({
    ...q,
    source_metadata:
      q.source_metadata && typeof q.source_metadata === "object" && !Array.isArray(q.source_metadata)
        ? (q.source_metadata as Record<string, unknown>)
        : null,
    options: optsByQuestionId.get(q.id) ?? [],
  }));

  return {
    studySetQuestionCount: setRow.question_count,
    totalQuestions: questions.length,
    totalOptions: rawOptions.length,
    questions,
  };
}

describe.skipIf(!LIVE_CONFIG)(
  "Lossless Import Live PostgreSQL 12-Scenario Regression Matrix (Zero Touch to Real User Data)",
  () => {
    let admin: SupabaseClient<Database>;
    let userClient: SupabaseClient<Database>;
    let ephemeralUser: User;
    let ephemeralUserId = "";
    let ephemeralEmail = "";
    let ssrCookieHeader = "";
    const runToken = randomUUID();
    const ephemeralPassword = `LosslessQA!${randomUUID().slice(0, 12)}9a`;

    const preRunCutoffIso = new Date(Date.now() - 120_000).toISOString();
    let preExistingSnapshots: PreExistingSetSnapshot[] = [];
    const createdSetIds = new Set<string>();
    const stagedTempObjects = new Set<string>();
    const uploadedStudyMediaObjects = new Set<string>();

    async function clearEphemeralRateLimits(): Promise<void> {
      resetRateLimitStore();
      if (!ephemeralUserId) return;
      await admin
        .from("api_rate_limits")
        .delete()
        .like("bucket_key", `%user:${ephemeralUserId}`);
    }

    async function createEphemeralStudySet(title: string): Promise<string> {
      const { data, error } = await userClient
        .from("study_sets")
        .insert({
          owner_id: ephemeralUserId,
          title,
          set_type: "multiple_choice",
          visibility: "private",
        })
        .select("id")
        .single();
      if (error || !data) {
        throw new Error(`Failed to create ephemeral study set: ${error?.message ?? "unknown"}`);
      }
      createdSetIds.add(data.id);
      return data.id;
    }

    async function parseFileViaApi(params: {
      fileName: string;
      mimeType: string;
      bytes: Uint8Array;
      studySetId?: string;
    }): Promise<ExtendedImportPreviewResult> {
      await clearEphemeralRateLimits();
      const formData = new FormData();
      const ab = params.bytes.buffer.slice(
        params.bytes.byteOffset,
        params.bytes.byteOffset + params.bytes.byteLength,
      ) as ArrayBuffer;
      formData.append(
        "file",
        new File([ab], params.fileName, { type: params.mimeType }),
      );
      if (params.studySetId) {
        formData.append("studySetId", params.studySetId);
      }

      let res: Response;
      if (LIVE_API_BASE_URL) {
        res = await fetch(`${LIVE_API_BASE_URL}/api/import/parse`, {
          method: "POST",
          headers: { Cookie: ssrCookieHeader },
          body: formData,
        });
      } else {
        const req = new Request("http://localhost:3000/api/import/parse", {
          method: "POST",
          body: formData,
        });
        res = await postImportParse(req);
      }

      expect(res.status, `parseFileViaApi(${params.fileName}) HTTP status`).toBe(200);
      const json = (await res.json()) as { data: ExtendedImportPreviewResult };
      return json.data;
    }

    async function parsePasteViaApi(
      rawText: string,
      studySetId?: string,
    ): Promise<ExtendedImportPreviewResult> {
      await clearEphemeralRateLimits();
      const bodyStr = JSON.stringify({
        rawText,
        fileName: "pasted-input.txt",
        ...(studySetId ? { studySetId } : {}),
      });

      let res: Response;
      if (LIVE_API_BASE_URL) {
        res = await fetch(`${LIVE_API_BASE_URL}/api/import/parse`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            Cookie: ssrCookieHeader,
          },
          body: bodyStr,
        });
      } else {
        const req = new Request("http://localhost:3000/api/import/parse", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: bodyStr,
        });
        res = await postImportParse(req);
      }

      expect(res.status, "parsePasteViaApi HTTP status").toBe(200);
      const json = (await res.json()) as { data: ExtendedImportPreviewResult };
      return json.data;
    }

    async function sendCommitRaw(
      payload: Record<string, unknown>,
    ): Promise<{ status: number; body: { data?: ImportCommitResponse; error?: { code: string; message: string } } }> {
      const bodyStr = JSON.stringify(payload);
      let res: Response;
      if (LIVE_API_BASE_URL) {
        res = await fetch(`${LIVE_API_BASE_URL}/api/import/commit`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            Cookie: ssrCookieHeader,
          },
          body: bodyStr,
        });
      } else {
        const req = new NextRequest("http://localhost:3000/api/import/commit", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: bodyStr,
        });
        res = await postImportCommit(req);
      }
      const json = (await res.json()) as {
        data?: ImportCommitResponse;
        error?: { code: string; message: string };
      };
      return { status: res.status, body: json };
    }

    async function commitQuestionsViaChunks(params: {
      studySetId: string;
      questions: ParsedQuestion[];
      mode?: "append" | "replace";
      duplicatePolicy?: "keep_both" | "skip" | "replace";
      importSessionId?: string;
      fileName?: string;
      sourceFormat?: string;
      totalDetectedOverall?: number;
    }): Promise<{
      importSessionId: string;
      chunkResponses: ImportCommitResponse[];
      lastResponse: ImportCommitResponse;
      allOutcomes: ImportCommitResponse["outcomes"];
    }> {
      await clearEphemeralRateLimits();
      const chunks = buildLosslessCommitChunks(params.questions);
      const sessionId = params.importSessionId ?? randomUUID();
      let importJobId: string | undefined;
      const chunkResponses: ImportCommitResponse[] = [];
      const allOutcomes: ImportCommitResponse["outcomes"] = [];

      for (let i = 0; i < chunks.length; i += 1) {
        const chunk = chunks[i]!;
        const payload: Record<string, unknown> = {
          studySetId: params.studySetId,
          importSessionId: sessionId,
          idempotencyKey: `${sessionId}-chunk-${i}`,
          ...(importJobId ? { importJobId } : {}),
          isFirstChunk: i === 0,
          isFinalChunk: i === chunks.length - 1,
          chunkIndex: chunk.chunkIndex,
          totalChunks: chunks.length,
          ...(params.mode ? { mode: params.mode } : {}),
          ...(params.duplicatePolicy ? { duplicatePolicy: params.duplicatePolicy } : {}),
          ...(params.fileName ? { fileName: params.fileName } : {}),
          ...(params.sourceFormat ? { sourceFormat: params.sourceFormat } : {}),
          totalDetectedOverall: params.totalDetectedOverall ?? params.questions.length,
          questions: chunk.items,
        };

        const { status, body } = await sendCommitRaw(payload);
        expect(status, `Commit chunk ${i} failed: ${JSON.stringify(body)}`).toBe(200);
        expect(body.data).toBeDefined();
        const data = body.data!;
        importJobId = data.importJobId ?? importJobId;
        chunkResponses.push(data);
        allOutcomes.push(...data.outcomes);
      }

      return {
        importSessionId: sessionId,
        chunkResponses,
        lastResponse: chunkResponses[chunkResponses.length - 1]!,
        allOutcomes,
      };
    }

    beforeAll(async () => {
      if (!LIVE_CONFIG) return;

      admin = createClient<Database>(LIVE_CONFIG.url, LIVE_CONFIG.secretKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });

      // 1. Snapshot ALL pre-existing user study_sets BEFORE creating any test state
      preExistingSnapshots = await fetchAllStudySetSnapshots(
        admin,
        preRunCutoffIso,
      );

      // 2. Provision strictly isolated ephemeral QA user
      ephemeralEmail = `qa-lossless-${runToken}@studyhub-ephemeral.test`;
      const { data: created, error: createErr } = await admin.auth.admin.createUser({
        email: ephemeralEmail,
        password: ephemeralPassword,
        email_confirm: true,
        user_metadata: {
          display_name: "QA Lossless Ephemeral Verifier",
          qa_lossless_ephemeral: runToken,
        },
      });
      if (createErr || !created.user) {
        throw new Error(`Failed to create ephemeral QA user: ${createErr?.message ?? "unknown"}`);
      }
      ephemeralUser = created.user;
      ephemeralUserId = created.user.id;

      userClient = createClient<Database>(
        LIVE_CONFIG.url,
        LIVE_CONFIG.publishableKey,
        { auth: { persistSession: false, autoRefreshToken: false } },
      );
      const { error: signInErr } = await userClient.auth.signInWithPassword({
        email: ephemeralEmail,
        password: ephemeralPassword,
      });
      if (signInErr) {
        throw new Error(`Failed to sign in ephemeral QA user: ${signInErr.message}`);
      }

      if (LIVE_API_BASE_URL) {
        ssrCookieHeader = await mintSsrCookieHeader(
          LIVE_CONFIG,
          ephemeralEmail,
          ephemeralPassword,
        );
      } else {
        vi.spyOn(authz, "requireAuth").mockImplementation(async () => ({
          supabase: userClient,
          user: ephemeralUser,
        }));
      }
    }, 90_000);

    afterEach(async () => {
      if (!LIVE_CONFIG || !admin || !ephemeralUserId || createdSetIds.size === 0) {
        return;
      }
      const ids = Array.from(createdSetIds);
      createdSetIds.clear();
      await admin
        .from("exam_attempts")
        .delete()
        .eq("user_id", ephemeralUserId)
        .in("study_set_id", ids);
      await admin
        .from("user_question_progress")
        .delete()
        .eq("user_id", ephemeralUserId)
        .in("study_set_id", ids);
      const { data: setMedia } = await admin
        .from("media_assets")
        .select("id, storage_bucket, storage_path")
        .eq("owner_id", ephemeralUserId)
        .in("study_set_id", ids);
      const mIds = (setMedia ?? []).map((m) => m.id);
      for (const m of setMedia ?? []) {
        if (m.storage_bucket === "study-media" && m.storage_path) {
          uploadedStudyMediaObjects.add(m.storage_path);
        }
      }
      if (mIds.length > 0) {
        await admin
          .from("content_media_relations")
          .delete()
          .in("media_id", mIds);
      }
      await admin
        .from("study_sets")
        .delete()
        .eq("owner_id", ephemeralUserId)
        .in("id", ids);
    }, 30_000);

    afterAll(async () => {
      vi.restoreAllMocks();
      if (!LIVE_CONFIG || !admin || !ephemeralUserId) return;

      try {
        // Strict identity verification before destructive cleanup
        const { data: verifyUser, error: verifyErr } =
          await admin.auth.admin.getUserById(ephemeralUserId);
        if (verifyErr || !verifyUser.user) {
          throw new Error("Refused cleanup: could not verify ephemeral QA user.");
        }
        if (
          verifyUser.user.email !== ephemeralEmail ||
          verifyUser.user.user_metadata?.qa_lossless_ephemeral !== runToken
        ) {
          throw new Error("Refused cleanup: ephemeral QA user metadata mismatch.");
        }

        const { data: ownedMediaRows } = await admin
          .from("media_assets")
          .select("id, storage_bucket, storage_path")
          .eq("owner_id", ephemeralUserId);
        const ownedMediaIds = (ownedMediaRows ?? []).map((m) => m.id);
        const ownedStudyMediaPaths = (ownedMediaRows ?? [])
          .filter((m) => m.storage_bucket === "study-media" && m.storage_path)
          .map((m) => m.storage_path);
        for (const p of ownedStudyMediaPaths) {
          uploadedStudyMediaObjects.add(p);
        }

        // Clean up any storage objects under ephemeral user prefix
        if (stagedTempObjects.size > 0) {
          await admin.storage
            .from("study-temp")
            .remove(Array.from(stagedTempObjects))
            .catch(() => null);
        }
        if (uploadedStudyMediaObjects.size > 0) {
          await admin.storage
            .from("study-media")
            .remove(Array.from(uploadedStudyMediaObjects))
            .catch(() => null);
        }

        // Clean up ephemeral DB rows (strictly scoped to ephemeralUserId)
        await admin.from("exam_attempts").delete().eq("user_id", ephemeralUserId);
        await admin
          .from("user_question_progress")
          .delete()
          .eq("user_id", ephemeralUserId);
        if (ownedMediaIds.length > 0) {
          await admin
            .from("content_media_relations")
            .delete()
            .in("media_id", ownedMediaIds);
        }
        await admin.from("study_sets").delete().eq("owner_id", ephemeralUserId);
        await admin.from("media_assets").delete().eq("owner_id", ephemeralUserId);
        await admin.from("import_jobs").delete().eq("user_id", ephemeralUserId);
        await admin.from("tags").delete().eq("owner_id", ephemeralUserId);
        await admin
          .from("api_rate_limits")
          .delete()
          .like("bucket_key", `%user:${ephemeralUserId}`);
      } finally {
        await admin.auth.admin.deleteUser(ephemeralUserId);
      }

      // Mandatory P0 Proof: 0 leftover ephemeral rows AND 0 changes to pre-existing user sets!
      const { count: leftoverSets } = await admin
        .from("study_sets")
        .select("id", { count: "exact", head: true })
        .eq("owner_id", ephemeralUserId);
      expect(leftoverSets).toBe(0);

      const { count: leftoverJobs } = await admin
        .from("import_jobs")
        .select("id", { count: "exact", head: true })
        .eq("user_id", ephemeralUserId);
      expect(leftoverJobs).toBe(0);

      const { count: leftoverMedia } = await admin
        .from("media_assets")
        .select("id", { count: "exact", head: true })
        .eq("owner_id", ephemeralUserId);
      expect(leftoverMedia).toBe(0);

      const postSnapshots = await fetchAllStudySetSnapshots(
        admin,
        preRunCutoffIso,
      );
      expect(postSnapshots).toEqual(preExistingSnapshots);
    }, 120_000);

    it.skipIf(!REAL_FILES_AVAILABLE)(
      "Scenario 1: METEOROLOGY_900_StudyHub.txt Keep All (Default) -> 900/900 questions & 3,600/3,600 options in PostgreSQL with 100% prompt, option order & is_correct parity (#530 vs #535 & #37 vs #893 intact)",
      async () => {
        const setId = await createEphemeralStudySet("QA Scenario 1 METEOROLOGY 900");
        const metBytes = new Uint8Array(
          fs.readFileSync(
            path.join(STAGED_REAL_DATASETS_DIR, "METEOROLOGY_900_StudyHub.txt"),
          ),
        );

        const parsed = await parseFileViaApi({
          fileName: "METEOROLOGY_900_StudyHub.txt",
          mimeType: "text/plain",
          bytes: metBytes,
          studySetId: setId,
        });
        expect(parsed.questions).toHaveLength(900);
        expect(parsed.summary.errorCount).toBe(0);

        const committed = await commitQuestionsViaChunks({
          studySetId: setId,
          questions: parsed.questions,
          fileName: "METEOROLOGY_900_StudyHub.txt",
          sourceFormat: parsed.format,
        });
        expect(committed.chunkResponses).toHaveLength(2);
        expect(committed.lastResponse.sessionAccounting.persisted).toBe(900);
        expect(committed.lastResponse.sessionAccounting.excluded).toBe(0);
        expect(committed.lastResponse.sessionAccounting.failed).toBe(0);
        expect(committed.lastResponse.reconciliation.isBalanced).toBe(true);

        const db = await fetchPersistedSetQuestionsAndOptions(admin, setId);
        expect(db.studySetQuestionCount).toBe(900);
        expect(db.totalQuestions).toBe(900);
        expect(db.totalOptions).toBe(3600);

        // Full 900-row source-to-PostgreSQL verification
        for (let i = 0; i < 900; i += 1) {
          const srcQ = parsed.questions[i]!;
          const dbQ = db.questions[i]!;
          expect(dbQ.prompt, `Q#${i + 1} prompt`).toBe(srcQ.prompt.trim());
          expect(dbQ.options, `Q#${i + 1} option count`).toHaveLength(4);
          expect(
            dbQ.options.map((o) => o.position),
            `Q#${i + 1} option positions`,
          ).toEqual([0, 1, 2, 3]);
          expect(
            dbQ.options.map((o) => o.content),
            `Q#${i + 1} option order`,
          ).toEqual(srcQ.options.map((o) => o.content.trim()));
          expect(
            dbQ.options.map((o) => o.is_correct),
            `Q#${i + 1} is_correct booleans`,
          ).toEqual(srcQ.options.map((o) => o.isCorrect));
        }

        // Explicit verification of #530 (*D. In June) vs #535 (*B. In June)
        const db530 = db.questions[529]!;
        const db535 = db.questions[534]!;
        expect(db530.prompt).toBe("In which month does the humid monsoon in India start?");
        expect(db530.options.map((o) => o.content)).toEqual([
          "In December.",
          "In October.",
          "In March.",
          "In June",
        ]);
        expect(db530.options.map((o) => o.is_correct)).toEqual([false, false, false, true]);

        expect(db535.prompt).toBe("In which month does the humid monsoon in India start?");
        expect(db535.options.map((o) => o.content)).toEqual([
          "In October.",
          "In June",
          "In December.",
          "In March.",
        ]);
        expect(db535.options.map((o) => o.is_correct)).toEqual([false, true, false, false]);

        // Explicit verification of #37 (A. 850 hPa, *B. 700 hPa.) vs #893 (A. 300 hPa, *B. 700 hPa.)
        const db37 = db.questions[36]!;
        const db893 = db.questions[892]!;
        expect(db37.prompt).toBe("Which constant pressure chart is standard for FL 100?");
        expect(db37.options.map((o) => o.content)).toEqual([
          "850 hPa",
          "700 hPa.",
          "300 hPa",
          "500 hPa",
        ]);
        expect(db37.options.map((o) => o.is_correct)).toEqual([false, true, false, false]);

        expect(db893.prompt).toBe("Which constant pressure chart is standard for FL 100?");
        expect(db893.options.map((o) => o.content)).toEqual([
          "300 hPa",
          "700 hPa.",
          "500 hPa",
          "850 hPa",
        ]);
        expect(db893.options.map((o) => o.is_correct)).toEqual([false, true, false, false]);
      },
      120_000,
    );

    it.skipIf(!REAL_FILES_AVAILABLE)(
      "Scenario 2: AIRLAW_500_StudyHub.txt Keep All (Default) -> 500/500 questions & 2,000/2,000 options in PostgreSQL with multiplicity 2 on all 7 verbatim duplicate pairs",
      async () => {
        const setId = await createEphemeralStudySet("QA Scenario 2 AIRLAW 500");
        const airBytes = new Uint8Array(
          fs.readFileSync(
            path.join(STAGED_REAL_DATASETS_DIR, "AIRLAW_500_StudyHub.txt"),
          ),
        );

        const parsed = await parseFileViaApi({
          fileName: "AIRLAW_500_StudyHub.txt",
          mimeType: "text/plain",
          bytes: airBytes,
          studySetId: setId,
        });
        expect(parsed.questions).toHaveLength(500);
        expect(parsed.summary.errorCount).toBe(0);

        const committed = await commitQuestionsViaChunks({
          studySetId: setId,
          questions: parsed.questions,
          fileName: "AIRLAW_500_StudyHub.txt",
          sourceFormat: parsed.format,
        });
        expect(committed.lastResponse.sessionAccounting.persisted).toBe(500);
        expect(committed.lastResponse.sessionAccounting.excluded).toBe(0);
        expect(committed.lastResponse.reconciliation.isBalanced).toBe(true);

        const db = await fetchPersistedSetQuestionsAndOptions(admin, setId);
        expect(db.studySetQuestionCount).toBe(500);
        expect(db.totalQuestions).toBe(500);
        expect(db.totalOptions).toBe(2000);

        for (let i = 0; i < 500; i += 1) {
          const srcQ = parsed.questions[i]!;
          const dbQ = db.questions[i]!;
          expect(dbQ.prompt, `Q#${i + 1} prompt`).toBe(srcQ.prompt.trim());
          expect(dbQ.options.map((o) => o.position)).toEqual([0, 1, 2, 3]);
          expect(dbQ.options.map((o) => o.content)).toEqual(
            srcQ.options.map((o) => o.content.trim()),
          );
          expect(dbQ.options.map((o) => o.is_correct)).toEqual(
            srcQ.options.map((o) => o.isCorrect),
          );
        }

        // Verify all 7 verbatim duplicate pairs have multiplicity 2 in PostgreSQL
        const duplicatePairs: Array<[number, number]> = [
          [52, 85],
          [382, 456],
          [385, 457],
          [386, 458],
          [387, 459],
          [388, 460],
          [393, 462],
        ];
        const rowSignature = (q: PersistedQuestionWithOptions): string =>
          JSON.stringify({
            prompt: q.prompt,
            options: q.options.map((o) => [o.position, o.content, o.is_correct]),
          });
        const multiplicityMap = new Map<string, number>();
        for (const q of db.questions) {
          const sig = rowSignature(q);
          multiplicityMap.set(sig, (multiplicityMap.get(sig) ?? 0) + 1);
        }
        for (const [firstIdx, secondIdx] of duplicatePairs) {
          const qFirst = db.questions[firstIdx - 1]!;
          const qSecond = db.questions[secondIdx - 1]!;
          expect(qFirst.id).not.toBe(qSecond.id);
          expect(rowSignature(qFirst)).toBe(rowSignature(qSecond));
          expect(
            multiplicityMap.get(rowSignature(qFirst)),
            `Multiplicity for pair #${firstIdx}&#${secondIdx}`,
          ).toBe(2);
        }
      },
      90_000,
    );

    it(
      "Scenario 3: 100 Verbatim Identical Questions -> 100/100 rows in public.questions & 400/400 options",
      async () => {
        const setId = await createEphemeralStudySet("QA Scenario 3 100 Verbatim");
        const rawTxt = Array.from({ length: 100 }, (_, i) =>
          [
            `${i + 1}. What colour are runway markings?`,
            "A. Blue.",
            "*B. White.",
            "C. Red.",
            "D. Yellow.",
            "",
          ].join("\n"),
        ).join("\n");

        const parsed = await parsePasteViaApi(rawTxt, setId);
        expect(parsed.questions).toHaveLength(100);

        const committed = await commitQuestionsViaChunks({
          studySetId: setId,
          questions: parsed.questions,
        });
        expect(committed.lastResponse.sessionAccounting.persisted).toBe(100);

        const db = await fetchPersistedSetQuestionsAndOptions(admin, setId);
        expect(db.studySetQuestionCount).toBe(100);
        expect(db.totalQuestions).toBe(100);
        expect(db.totalOptions).toBe(400);
      },
      60_000,
    );

    it(
      "Scenario 4 & Scenario 5: Shuffled Option Order AND Different Correct Answer -> keeps 100% of rows in PostgreSQL under BOTH default ('keep_both') and explicit 'skip' with exact option positions & is_correct preserved",
      async () => {
        const rawTxt = [
          "1. In which month does the humid monsoon in India start?",
          "A. In December.",
          "B. In October.",
          "C. In March.",
          "*D. In June",
          "",
          "2. In which month does the humid monsoon in India start?",
          "A. In October.",
          "*B. In June",
          "C. In December.",
          "D. In March.",
          "",
          "3. Which of the following statements is true regarding altimetry?",
          "*A. QNH can be equal to QFE.",
          "B. QNH is always equal to QFE.",
          "C. QFE is always higher than QNH.",
          "D. QNE equals QFE at all elevations.",
          "",
          "4. Which of the following statements is true regarding altimetry?",
          "A. QNH can be equal to QFE.",
          "*B. QNH is always equal to QFE.",
          "C. QFE is always higher than QNH.",
          "D. QNE equals QFE at all elevations.",
        ].join("\n");

        // Test under BOTH keep_both (default) and skip!
        for (const policy of [undefined, "skip"] as const) {
          const setId = await createEphemeralStudySet(
            `QA Scenario 4-5 Policy ${policy ?? "default"}`,
          );
          const parsed = await parsePasteViaApi(rawTxt, setId);
          expect(parsed.questions).toHaveLength(4);

          const detected = detectBatchDuplicates(parsed.questions);
          expect(detected.exactCount).toBe(0);
          expect(detected.questions[1]?.duplicateMeta?.subReason).toBe(
            "reordered_options",
          );
          expect(detected.questions[3]?.duplicateMeta?.subReason).toBe(
            "different_correct_answer",
          );

          const committed = await commitQuestionsViaChunks({
            studySetId: setId,
            questions: detected.questions,
            ...(policy ? { duplicatePolicy: policy } : {}),
          });
          expect(committed.lastResponse.sessionAccounting.persisted).toBe(4);
          expect(committed.lastResponse.sessionAccounting.excluded).toBe(0);

          const db = await fetchPersistedSetQuestionsAndOptions(admin, setId);
          expect(db.totalQuestions).toBe(4);
          expect(db.questions[0]!.options.map((o) => o.content)).toEqual([
            "In December.",
            "In October.",
            "In March.",
            "In June",
          ]);
          expect(db.questions[0]!.options.map((o) => o.is_correct)).toEqual([
            false,
            false,
            false,
            true,
          ]);
          expect(db.questions[1]!.options.map((o) => o.content)).toEqual([
            "In October.",
            "In June",
            "In December.",
            "In March.",
          ]);
          expect(db.questions[1]!.options.map((o) => o.is_correct)).toEqual([
            false,
            true,
            false,
            false,
          ]);
          expect(db.questions[2]!.options.map((o) => o.is_correct)).toEqual([
            true,
            false,
            false,
            false,
          ]);
          expect(db.questions[3]!.options.map((o) => o.is_correct)).toEqual([
            false,
            true,
            false,
            false,
          ]);
        }
      },
      60_000,
    );

    it(
      "Scenario 6: Same Question, Different Image -> flagged as same_text_different_image and NEVER auto-skipped in PostgreSQL even under duplicatePolicy='skip'",
      async () => {
        const setId = await createEphemeralStudySet("QA Scenario 6 Different Image");
        const pngA = makeDistinctPngBytes(11);
        const pngB = makeDistinctPngBytes(22);
        const hashA = createHash("sha256").update(pngA).digest("hex");
        const hashB = createHash("sha256").update(pngB).digest("hex");
        expect(hashA).not.toBe(hashB);

        const tempPathA = `${ephemeralUserId}/import-media/img-${hashA.slice(0, 32)}.png`;
        const tempPathB = `${ephemeralUserId}/import-media/img-${hashB.slice(0, 32)}.png`;
        stagedTempObjects.add(tempPathA);
        stagedTempObjects.add(tempPathB);
        uploadedStudyMediaObjects.add(`${ephemeralUserId}/import/${hashA}.png`);
        uploadedStudyMediaObjects.add(`${ephemeralUserId}/import/${hashB}.png`);

        const upA = await userClient.storage
          .from("study-temp")
          .upload(tempPathA, pngA, { contentType: "image/png", upsert: true });
        expect(upA.error).toBeNull();
        const upB = await userClient.storage
          .from("study-temp")
          .upload(tempPathB, pngB, { contentType: "image/png", upsert: true });
        expect(upB.error).toBeNull();

        const parsed = await parsePasteViaApi(
          [
            "1. Identify the ICAO aerodrome visual ground signal shown in the figure:",
            "*A. Right-hand circuit in force",
            "B. Glider flying in progress",
            "C. Land on paved surfaces only",
            "D. Prohibitions on landing",
            "",
            "2. Identify the ICAO aerodrome visual ground signal shown in the figure:",
            "*A. Right-hand circuit in force",
            "B. Glider flying in progress",
            "C. Land on paved surfaces only",
            "D. Prohibitions on landing",
          ].join("\n"),
          setId,
        );
        expect(parsed.questions).toHaveLength(2);

        const withMedia: ParsedQuestion[] = [
          {
            ...parsed.questions[0]!,
            promptMedia: [
              {
                id: "img-a",
                rId: "rId1",
                fileName: "signal_a.png",
                mimeType: "image/png",
                ext: "png",
                byteLength: pngA.byteLength,
                previewPath: "/docx-media/signal_a.png",
                contentHash: hashA,
                tempStoragePath: tempPathA,
                anchorType: "inline",
                status: "valid",
              },
            ],
          },
          {
            ...parsed.questions[1]!,
            promptMedia: [
              {
                id: "img-b",
                rId: "rId2",
                fileName: "signal_b.png",
                mimeType: "image/png",
                ext: "png",
                byteLength: pngB.byteLength,
                previewPath: "/docx-media/signal_b.png",
                contentHash: hashB,
                tempStoragePath: tempPathB,
                anchorType: "inline",
                status: "valid",
              },
            ],
          },
        ];

        const detected = detectBatchDuplicates(withMedia);
        expect(detected.exactCount).toBe(0);
        expect(detected.sameTextDifferentImageCount).toBe(1);
        expect(detected.questions[1]?.duplicateMeta?.kind).toBe(
          "same_text_different_image",
        );

        const committed = await commitQuestionsViaChunks({
          studySetId: setId,
          questions: detected.questions,
          duplicatePolicy: "skip",
        });
        expect(committed.lastResponse.sessionAccounting.persisted).toBe(2);
        expect(committed.lastResponse.sessionAccounting.excluded).toBe(0);

        const db = await fetchPersistedSetQuestionsAndOptions(admin, setId);
        expect(db.totalQuestions).toBe(2);
        expect(db.questions[0]!.prompt_image_url).toContain(hashA.slice(0, 24));
        expect(db.questions[1]!.prompt_image_url).toContain(hashB.slice(0, 24));
        expect(db.questions[0]!.prompt_image_url).not.toBe(
          db.questions[1]!.prompt_image_url,
        );
      },
      60_000,
    );

    it(
      "Scenario 7: Duplicate With Existing Question in Study Set -> verifies keep_both (appends), skip (skips & reports colliding DB question), and replace (overwrites accurately)",
      async () => {
        const seedRaw = [
          "1. Existing Question Alpha: What colour are runway markings?",
          "A. Blue.",
          "*B. White.",
          "C. Red.",
          "D. Yellow.",
          "Giải thích: Original explanation Alpha",
          "",
          "2. Existing Question Beta: Standard sea-level pressure in hPa?",
          "*A. 1013.25 hPa",
          "B. 1000.00 hPa",
          "C. 995.00 hPa",
          "D. 1025.00 hPa",
          "Giải thích: Original explanation Beta",
        ].join("\n");

        const incomingRaw = [
          "1. Existing Question Alpha: What colour are runway markings?",
          "A. Blue.",
          "*B. White.",
          "C. Red.",
          "D. Yellow.",
          "Giải thích: Updated explanation from new import",
          "",
          "2. Brand New Question Gamma: Which cloud produces hail?",
          "*A. Cumulonimbus",
          "B. Cirrus",
          "C. Stratus",
          "D. Altocumulus",
        ].join("\n");

        // 7A. keep_both -> appends duplicate (2 + 2 = 4 rows)
        const setKeep = await createEphemeralStudySet("QA Scenario 7A Keep Both");
        const parsedSeedA = await parsePasteViaApi(seedRaw, setKeep);
        await commitQuestionsViaChunks({
          studySetId: setKeep,
          questions: parsedSeedA.questions,
        });
        const parsedIncA = await parsePasteViaApi(incomingRaw, setKeep);
        const commitKeep = await commitQuestionsViaChunks({
          studySetId: setKeep,
          questions: parsedIncA.questions,
          duplicatePolicy: "keep_both",
        });
        expect(commitKeep.lastResponse.sessionAccounting.persisted).toBe(2);
        const dbKeep = await fetchPersistedSetQuestionsAndOptions(admin, setKeep);
        expect(dbKeep.totalQuestions).toBe(4);

        // 7B. skip -> skips exact match against existing question & reports colliding DB question ID
        const setSkip = await createEphemeralStudySet("QA Scenario 7B Skip Existing");
        const parsedSeedB = await parsePasteViaApi(seedRaw, setSkip);
        await commitQuestionsViaChunks({
          studySetId: setSkip,
          questions: parsedSeedB.questions,
        });
        const beforeSkipDb = await fetchPersistedSetQuestionsAndOptions(admin, setSkip);
        const existingAlphaId = beforeSkipDb.questions[0]!.id;

        const parsedIncB = await parsePasteViaApi(incomingRaw, setSkip);
        const commitSkip = await commitQuestionsViaChunks({
          studySetId: setSkip,
          questions: parsedIncB.questions,
          duplicatePolicy: "skip",
        });
        expect(commitSkip.lastResponse.sessionAccounting.persisted).toBe(1);
        expect(commitSkip.lastResponse.sessionAccounting.excluded).toBe(1);
        const skippedOutcome = commitSkip.allOutcomes.find(
          (o) => o.persistenceResult === "excluded",
        );
        expect(skippedOutcome).toBeDefined();
        expect(skippedOutcome?.sourceIndex).toBe(1);
        expect(skippedOutcome?.reasonKind).toBe("duplicate_policy_skip");
        expect(skippedOutcome?.duplicateOfQuestionId).toBe(existingAlphaId);
        expect(skippedOutcome?.duplicateOfPromptSnippet).toContain(
          "Existing Question Alpha",
        );
        const dbSkip = await fetchPersistedSetQuestionsAndOptions(admin, setSkip);
        expect(dbSkip.totalQuestions).toBe(3);

        // 7C. replace -> overwrites existing Alpha accurately while keeping Beta untouched (2 - 1 + 2 = 3 rows)
        const setReplace = await createEphemeralStudySet(
          "QA Scenario 7C Replace Existing",
        );
        const parsedSeedC = await parsePasteViaApi(seedRaw, setReplace);
        await commitQuestionsViaChunks({
          studySetId: setReplace,
          questions: parsedSeedC.questions,
        });
        const beforeRepDb = await fetchPersistedSetQuestionsAndOptions(admin, setReplace);
        const existingBetaId = beforeRepDb.questions[1]!.id;

        const parsedIncC = await parsePasteViaApi(incomingRaw, setReplace);
        const commitReplace = await commitQuestionsViaChunks({
          studySetId: setReplace,
          questions: parsedIncC.questions,
          duplicatePolicy: "replace",
        });
        expect(commitReplace.lastResponse.replacedCount).toBe(1);
        expect(commitReplace.lastResponse.sessionAccounting.persisted).toBe(2);
        expect(commitReplace.lastResponse.reconciliation.isBalanced).toBe(true);

        const dbRep = await fetchPersistedSetQuestionsAndOptions(admin, setReplace);
        expect(dbRep.totalQuestions).toBe(3);
        const betaAfter = dbRep.questions.find((q) => q.id === existingBetaId);
        expect(betaAfter?.explanation).toBe("Original explanation Beta");
        const alphaAfter = dbRep.questions.find((q) =>
          q.prompt.includes("Existing Question Alpha"),
        );
        expect(alphaAfter?.explanation).toBe(
          "Updated explanation from new import",
        );
      },
      90_000,
    );

    it.skipIf(!REAL_FILES_AVAILABLE)(
      "Scenario 8: User Explicitly Skips 2 Questions in the 900-Question Set -> 898 rows in PostgreSQL & exact 2 skipped questions (#10 & #600) reported with sourceIndex, prompt & reason",
      async () => {
        const setId = await createEphemeralStudySet("QA Scenario 8 Skip 2 of 900");
        const metBytes = new Uint8Array(
          fs.readFileSync(
            path.join(STAGED_REAL_DATASETS_DIR, "METEOROLOGY_900_StudyHub.txt"),
          ),
        );
        const parsed = await parseFileViaApi({
          fileName: "METEOROLOGY_900_StudyHub.txt",
          mimeType: "text/plain",
          bytes: metBytes,
          studySetId: setId,
        });
        expect(parsed.questions).toHaveLength(900);

        const withTwoSkipped = parsed.questions.map((q, idx) =>
          idx === 9 || idx === 599
            ? withUserDecision(q, { action: "exclude", reason: "manual" })
            : q,
        );

        const committed = await commitQuestionsViaChunks({
          studySetId: setId,
          questions: withTwoSkipped,
          fileName: "METEOROLOGY_900_StudyHub.txt",
          sourceFormat: parsed.format,
        });
        expect(committed.lastResponse.sessionAccounting).toEqual({
          detected: 900,
          persisted: 898,
          excluded: 2,
          consolidated: 0,
          pendingCorrection: 0,
          failed: 0,
        });
        expect(committed.lastResponse.reconciliation.isBalanced).toBe(true);

        const excludedOutcomes = committed.allOutcomes.filter(
          (o) => o.persistenceResult === "excluded",
        );
        expect(excludedOutcomes).toHaveLength(2);
        expect(excludedOutcomes.map((o) => o.sourceIndex)).toEqual([10, 600]);
        expect(excludedOutcomes[0]?.reasonKind).toBe("manual_excluded");
        expect(excludedOutcomes[0]?.promptSnippet).toBeTruthy();
        expect(excludedOutcomes[1]?.reasonKind).toBe("manual_excluded");
        expect(excludedOutcomes[1]?.promptSnippet).toBeTruthy();

        const db = await fetchPersistedSetQuestionsAndOptions(admin, setId);
        expect(db.studySetQuestionCount).toBe(898);
        expect(db.totalQuestions).toBe(898);
        expect(db.totalOptions).toBe(3592);
      },
      90_000,
    );

    it(
      "Scenario 9: Database Fails to Save 1 Question -> isolates single failed question (#3 FK constraint / DB write error), saves the other 4 questions, reports exact failed #sourceIndex + reason, and retries ONLY #3 to reach 5/5",
      async () => {
        const setId = await createEphemeralStudySet(
          "QA Scenario 9 Single DB Write Failure",
        );
        const parsed = await parsePasteViaApi(
          [
            "1. Question One healthy?",
            "*A. Correct 1",
            "B. Wrong 1",
            "",
            "2. Question Two healthy?",
            "*A. Correct 2",
            "B. Wrong 2",
            "",
            "3. Question Three fails DB FK on first attempt?",
            "*A. Correct 3",
            "B. Wrong 3",
            "",
            "4. Question Four healthy?",
            "*A. Correct 4",
            "B. Wrong 4",
            "",
            "5. Question Five healthy?",
            "*A. Correct 5",
            "B. Wrong 5",
          ].join("\n"),
          setId,
        );
        expect(parsed.questions).toHaveLength(5);

        // Attach a not-yet-created passage UUID on Question #3 -> triggers real Postgres 23503 FK error on INSERT!
        const delayedPassageId = randomUUID();
        const questionsWithBrokenQ3: ParsedQuestion[] = parsed.questions.map((q, idx) =>
          idx === 2 ? { ...q, passageId: delayedPassageId } : q,
        );

        const sessionId = randomUUID();
        const chunks = buildLosslessCommitChunks(questionsWithBrokenQ3);
        await clearEphemeralRateLimits();
        const firstAttempt = await sendCommitRaw({
          studySetId: setId,
          importSessionId: sessionId,
          idempotencyKey: `${sessionId}-chunk-0`,
          isFirstChunk: true,
          isFinalChunk: true,
          chunkIndex: 0,
          totalChunks: 1,
          totalDetectedOverall: 5,
          questions: chunks[0]!.items,
        });

        expect(
          firstAttempt.status,
          `Expected 200 partial commit isolating Q#3 failure, got ${firstAttempt.status}: ${JSON.stringify(firstAttempt.body)}`,
        ).toBe(200);
        const firstData = firstAttempt.body.data!;
        expect(firstData.sessionAccounting.persisted).toBe(4);
        expect(firstData.sessionAccounting.failed).toBe(1);
        expect(firstData.reconciliation.isBalanced).toBe(false);

        const failedOutcomes = firstData.outcomes.filter(
          (o) => o.persistenceResult === "failed",
        );
        expect(failedOutcomes).toHaveLength(1);
        expect(failedOutcomes[0]?.sourceIndex).toBe(3);
        expect(failedOutcomes[0]?.reasonKind).toBe("db_write_error");
        expect(failedOutcomes[0]?.errorCode).toBeTruthy();

        const dbAfterFirst = await fetchPersistedSetQuestionsAndOptions(admin, setId);
        expect(dbAfterFirst.totalQuestions).toBe(4);

        // Now create the missing shared_passages row in PostgreSQL so retrying ONLY Question #3 succeeds!
        const { error: passageErr } = await userClient
          .from("shared_passages")
          .insert({
            id: delayedPassageId,
            study_set_id: setId,
            owner_id: ephemeralUserId,
            title: "Recovered Passage for Question #3",
            content_text: "Passage text content created before single-item retry.",
          });
        expect(passageErr).toBeNull();

        const retryChunks = buildLosslessCommitChunks([questionsWithBrokenQ3[2]!]);
        const retryAttempt = await sendCommitRaw({
          studySetId: setId,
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
        expect(retryAttempt.status, JSON.stringify(retryAttempt.body)).toBe(200);
        expect(retryAttempt.body.data?.importedCount).toBe(1);
        expect(retryAttempt.body.data?.sessionAccounting.persisted).toBe(5);
        expect(retryAttempt.body.data?.sessionAccounting.failed).toBe(0);

        const dbAfterRetry = await fetchPersistedSetQuestionsAndOptions(admin, setId);
        expect(dbAfterRetry.totalQuestions).toBe(5);
        expect(dbAfterRetry.totalOptions).toBe(10);
      },
      60_000,
    );

    it(
      "Scenario 10: Double-Click or Retry Request (Idempotency) -> concurrent & sequential duplicate commit requests produce ZERO unintended duplicate rows under both 'keep_both' and 'skip'",
      async () => {
        const raw20 = Array.from({ length: 20 }, (_, i) =>
          [
            `${i + 1}. Idempotency verification question #${i + 1}?`,
            "*A. Option Alpha",
            "B. Option Beta",
            "C. Option Gamma",
            "D. Option Delta",
            "",
          ].join("\n"),
        ).join("\n");

        // 10A. Concurrent double-click + sequential retry under default keep_both
        const setKeep = await createEphemeralStudySet(
          "QA Scenario 10A Idempotency KeepAll",
        );
        const parsedKeep = await parsePasteViaApi(raw20, setKeep);
        const chunksKeep = buildLosslessCommitChunks(parsedKeep.questions);
        const sessionKeep = randomUUID();
        const bodyKeep = {
          studySetId: setKeep,
          importSessionId: sessionKeep,
          idempotencyKey: `${sessionKeep}-chunk-0`,
          isFirstChunk: true,
          isFinalChunk: true,
          chunkIndex: 0,
          totalChunks: 1,
          totalDetectedOverall: 20,
          questions: chunksKeep[0]!.items,
        };

        await clearEphemeralRateLimits();
        const [clickA, clickB] = await Promise.all([
          sendCommitRaw(bodyKeep),
          sendCommitRaw(bodyKeep),
        ]);
        expect(clickA.status).toBe(200);
        expect(clickB.status).toBe(200);

        const seqRetryKeep = await sendCommitRaw(bodyKeep);
        expect(seqRetryKeep.status).toBe(200);
        expect(seqRetryKeep.body.data?.idempotentReplay).toBe(true);
        expect(seqRetryKeep.body.data?.importedCount).toBe(0);
        expect(seqRetryKeep.body.data?.replayedCount).toBe(20);

        const dbKeep = await fetchPersistedSetQuestionsAndOptions(admin, setKeep);
        expect(dbKeep.totalQuestions).toBe(20);
        expect(dbKeep.totalOptions).toBe(80);

        // 10B. Concurrent double-click + sequential retry under explicit duplicatePolicy='skip'
        // Must replay as persisted (replayed=true), NEVER misclassify Request 1's own rows as excluded duplicates!
        const setSkip = await createEphemeralStudySet(
          "QA Scenario 10B Idempotency Skip",
        );
        const parsedSkip = await parsePasteViaApi(raw20, setSkip);
        const chunksSkip = buildLosslessCommitChunks(parsedSkip.questions);
        const sessionSkip = randomUUID();
        const bodySkip = {
          studySetId: setSkip,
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

        await clearEphemeralRateLimits();
        const [skipClickA, skipClickB] = await Promise.all([
          sendCommitRaw(bodySkip),
          sendCommitRaw(bodySkip),
        ]);
        expect(skipClickA.status).toBe(200);
        expect(skipClickB.status).toBe(200);

        const seqRetrySkip = await sendCommitRaw(bodySkip);
        expect(seqRetrySkip.status).toBe(200);
        expect(seqRetrySkip.body.data?.idempotentReplay).toBe(true);
        expect(seqRetrySkip.body.data?.sessionAccounting.persisted).toBe(20);
        expect(seqRetrySkip.body.data?.sessionAccounting.excluded).toBe(0);

        const dbSkip = await fetchPersistedSetQuestionsAndOptions(admin, setSkip);
        expect(dbSkip.totalQuestions).toBe(20);
      },
      60_000,
    );

    it.skipIf(!REAL_FILES_AVAILABLE)(
      "Scenario 11: Multi-Format End-to-End Check -> MD (METEOROLOGY_900.md -> 900/900), DOCX (METEOROLOGY_900.docx -> 900/900), XLSX (with duplicates), CSV (with duplicates), and Clipboard Paste",
      async () => {
        // 11A. Markdown (.md) — METEOROLOGY_900_StudyHub.md -> 900/900
        const setMd = await createEphemeralStudySet("QA Scenario 11A Markdown 900");
        const mdBytes = new Uint8Array(
          fs.readFileSync(
            path.join(STAGED_REAL_DATASETS_DIR, "METEOROLOGY_900_StudyHub.md"),
          ),
        );
        const parsedMd = await parseFileViaApi({
          fileName: "METEOROLOGY_900_StudyHub.md",
          mimeType: "text/markdown",
          bytes: mdBytes,
          studySetId: setMd,
        });
        expect(parsedMd.questions).toHaveLength(900);
        const commitMd = await commitQuestionsViaChunks({
          studySetId: setMd,
          questions: parsedMd.questions,
          fileName: "METEOROLOGY_900_StudyHub.md",
          sourceFormat: parsedMd.format,
        });
        expect(commitMd.lastResponse.sessionAccounting.persisted).toBe(900);
        const dbMd = await fetchPersistedSetQuestionsAndOptions(admin, setMd);
        expect(dbMd.totalQuestions).toBe(900);
        expect(dbMd.totalOptions).toBe(3600);

        // 11B. Word OOXML (.docx) — METEOROLOGY_900_StudyHub.docx -> 900/900
        const setDocx = await createEphemeralStudySet("QA Scenario 11B DOCX 900");
        const docxBytes = new Uint8Array(
          fs.readFileSync(
            path.join(STAGED_REAL_DATASETS_DIR, "METEOROLOGY_900_StudyHub.docx"),
          ),
        );
        const parsedDocx = await parseFileViaApi({
          fileName: "METEOROLOGY_900_StudyHub.docx",
          mimeType:
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          bytes: docxBytes,
          studySetId: setDocx,
        });
        expect(parsedDocx.questions).toHaveLength(900);
        const commitDocx = await commitQuestionsViaChunks({
          studySetId: setDocx,
          questions: parsedDocx.questions,
          fileName: "METEOROLOGY_900_StudyHub.docx",
          sourceFormat: parsedDocx.format,
        });
        expect(commitDocx.lastResponse.sessionAccounting.persisted).toBe(900);
        const dbDocx = await fetchPersistedSetQuestionsAndOptions(admin, setDocx);
        expect(dbDocx.totalQuestions).toBe(900);
        expect(dbDocx.totalOptions).toBe(3600);
        expect(dbDocx.questions[529]!.options.map((o) => o.is_correct)).toEqual([
          false,
          false,
          false,
          true,
        ]);
        expect(dbDocx.questions[534]!.options.map((o) => o.is_correct)).toEqual([
          false,
          true,
          false,
          false,
        ]);

        // 11C. Excel (.xlsx) with verbatim duplicates + shuffled options -> 12/12
        const wb = new ExcelJS.Workbook();
        const ws = wb.addWorksheet("Questions");
        ws.addRow([
          "Question",
          "Option A",
          "Option B",
          "Option C",
          "Option D",
          "Correct Answer",
        ]);
        for (let i = 1; i <= 9; i += 1) {
          ws.addRow([
            `Excel Question #${i <= 3 ? 1 : i}?`, // #1, #2, #3 are verbatim identical!
            "Alpha",
            "Beta",
            "Gamma",
            "Delta",
            "B",
          ]);
        }
        ws.addRow(["Shuffled Excel Q?", "One", "Two", "Three", "Four", "B"]);
        ws.addRow(["Shuffled Excel Q?", "Three", "Two", "Four", "One", "B"]);
        ws.addRow(["Final Excel Q #12?", "North", "South", "East", "West", "A"]);

        const xlsxBuf = await wb.xlsx.writeBuffer();
        const setXlsx = await createEphemeralStudySet("QA Scenario 11C XLSX 12");
        const parsedXlsx = await parseFileViaApi({
          fileName: "duplicate-matrix.xlsx",
          mimeType:
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          bytes: new Uint8Array(xlsxBuf as ArrayBuffer),
          studySetId: setXlsx,
        });
        expect(parsedXlsx.questions).toHaveLength(12);
        await commitQuestionsViaChunks({
          studySetId: setXlsx,
          questions: parsedXlsx.questions,
          fileName: "duplicate-matrix.xlsx",
          sourceFormat: parsedXlsx.format,
        });
        const dbXlsx = await fetchPersistedSetQuestionsAndOptions(admin, setXlsx);
        expect(dbXlsx.totalQuestions).toBe(12);
        expect(dbXlsx.totalOptions).toBe(48);

        // 11D. CSV (.csv) with duplicate rows preserved -> 10/10
        const csvLines = [
          "Question,Option A,Option B,Option C,Option D,Correct Answer",
          ...Array.from({ length: 10 }, (_, idx) => {
            const qLabel = idx < 4 ? "Repeated CSV Runway Question?" : `Unique CSV Question #${idx + 1}?`;
            return `"${qLabel}","Blue","White","Red","Yellow","B"`;
          }),
        ].join("\n");
        const setCsv = await createEphemeralStudySet("QA Scenario 11D CSV 10");
        const parsedCsv = await parseFileViaApi({
          fileName: "duplicate-matrix.csv",
          mimeType: "text/csv",
          bytes: new TextEncoder().encode(csvLines),
          studySetId: setCsv,
        });
        expect(parsedCsv.questions).toHaveLength(10);
        await commitQuestionsViaChunks({
          studySetId: setCsv,
          questions: parsedCsv.questions,
          fileName: "duplicate-matrix.csv",
          sourceFormat: parsedCsv.format,
        });
        const dbCsv = await fetchPersistedSetQuestionsAndOptions(admin, setCsv);
        expect(dbCsv.totalQuestions).toBe(10);
        expect(dbCsv.totalOptions).toBe(40);

        // 11E. Clipboard Paste (rawText) with duplicate rows preserved -> 15/15
        const pasteText = Array.from({ length: 15 }, (_, idx) =>
          [
            `${idx + 1}. ${idx < 5 ? "Clipboard repeated stem?" : `Clipboard unique stem #${idx + 1}?`}`,
            "*A. True choice",
            "B. Distractor 1",
            "C. Distractor 2",
            "D. Distractor 3",
            "",
          ].join("\n"),
        ).join("\n");
        const setPaste = await createEphemeralStudySet("QA Scenario 11E Paste 15");
        const parsedPaste = await parsePasteViaApi(pasteText, setPaste);
        expect(parsedPaste.questions).toHaveLength(15);
        await commitQuestionsViaChunks({
          studySetId: setPaste,
          questions: parsedPaste.questions,
        });
        const dbPaste = await fetchPersistedSetQuestionsAndOptions(admin, setPaste);
        expect(dbPaste.totalQuestions).toBe(15);
        expect(dbPaste.totalOptions).toBe(60);
      },
      180_000,
    );

    it.skipIf(!REAL_FILES_AVAILABLE)(
      "Scenario 12: Non-Destructive Recovery Kit Verification -> 898 + METEOROLOGY_missing_2.txt = 900/900 AND 493 + AIRLAW_missing_7.txt = 500/500 with 100% of user_question_progress & exam_attempts intact",
      async () => {
        // =====================================================================
        // 12A. METEOROLOGY: 898 -> 900 non-destructive append
        // =====================================================================
        const setMet = await createEphemeralStudySet(
          "QA Scenario 12A METEOROLOGY Recovery 898->900",
        );
        const metFullBytes = new Uint8Array(
          fs.readFileSync(
            path.join(STAGED_REAL_DATASETS_DIR, "METEOROLOGY_900_StudyHub.txt"),
          ),
        );
        const parsedMet900 = await parseFileViaApi({
          fileName: "METEOROLOGY_900_StudyHub.txt",
          mimeType: "text/plain",
          bytes: metFullBytes,
          studySetId: setMet,
        });
        // Simulate exact pre-fix 898-question state (missing #535 and #893)
        const preFix898 = parsedMet900.questions.map((q, idx) =>
          idx === 534 || idx === 892
            ? withUserDecision(q, { action: "exclude", reason: "duplicate_skip" })
            : q,
        );
        await commitQuestionsViaChunks({
          studySetId: setMet,
          questions: preFix898,
        });

        const dbMetBefore = await fetchPersistedSetQuestionsAndOptions(admin, setMet);
        expect(dbMetBefore.totalQuestions).toBe(898);
        const preQuestionIdsMet = dbMetBefore.questions.map((q) => q.id);

        // Seed real SM-2 user_question_progress & exam_attempts on existing questions (incl. #37 & #530)
        const trackedMetQs = [
          dbMetBefore.questions[0]!,
          dbMetBefore.questions[36]!, // #37 anchor
          dbMetBefore.questions[529]!, // #530 anchor
        ];
        const progressRowsMet = trackedMetQs.map((q, idx) => ({
          user_id: ephemeralUserId,
          study_set_id: setMet,
          question_id: q.id,
          repetitions: idx + 2,
          interval_days: (idx + 1) * 6,
          ease_factor: 2.6,
          correct_count: 4 + idx,
          wrong_count: 1,
          consecutive_correct: 3,
          mastery_level: "learning" as const,
        }));
        const { error: progInsErr } = await userClient
          .from("user_question_progress")
          .insert(progressRowsMet);
        expect(progInsErr).toBeNull();

        const { data: metAttempt, error: attInsErr } = await admin
          .from("exam_attempts")
          .insert({
            user_id: ephemeralUserId,
            study_set_id: setMet,
            study_set_title_snapshot: "METEOROLOGY Pre-Recovery Attempt",
            status: "submitted",
            total_questions: 3,
            answered_count: 3,
            correct_count: 3,
            wrong_count: 0,
            unanswered_count: 0,
            score_percent: 100,
            passed: true,
            submitted_at: new Date().toISOString(),
          })
          .select("id, score_percent, correct_count")
          .single();
        expect(attInsErr).toBeNull();

        // Append METEOROLOGY_missing_2_StudyHub.txt via default lossless settings
        const metRecBytes = new Uint8Array(
          fs.readFileSync(
            path.join(RECOVERY_KIT_DIR, "METEOROLOGY_missing_2_StudyHub.txt"),
          ),
        );
        const parsedMetRec = await parseFileViaApi({
          fileName: "METEOROLOGY_missing_2_StudyHub.txt",
          mimeType: "text/plain",
          bytes: metRecBytes,
          studySetId: setMet,
        });
        expect(parsedMetRec.questions).toHaveLength(2);

        const recMetCommit = await commitQuestionsViaChunks({
          studySetId: setMet,
          questions: parsedMetRec.questions,
          mode: "append",
          fileName: "METEOROLOGY_missing_2_StudyHub.txt",
        });
        expect(recMetCommit.lastResponse.sessionAccounting.persisted).toBe(2);

        const dbMetAfter = await fetchPersistedSetQuestionsAndOptions(admin, setMet);
        expect(dbMetAfter.studySetQuestionCount).toBe(900);
        expect(dbMetAfter.totalQuestions).toBe(900);
        expect(dbMetAfter.totalOptions).toBe(3600);
        // First 898 question UUIDs are 100% preserved in place!
        expect(dbMetAfter.questions.slice(0, 898).map((q) => q.id)).toEqual(
          preQuestionIdsMet,
        );
        // Appended #535 and #893 have exact option order & correct answers
        expect(dbMetAfter.questions[898]!.options.map((o) => o.content)).toEqual([
          "In October.",
          "In June",
          "In December.",
          "In March.",
        ]);
        expect(dbMetAfter.questions[898]!.options.map((o) => o.is_correct)).toEqual([
          false,
          true,
          false,
          false,
        ]);
        expect(dbMetAfter.questions[899]!.options.map((o) => o.content)).toEqual([
          "300 hPa",
          "700 hPa.",
          "500 hPa",
          "850 hPa",
        ]);
        expect(dbMetAfter.questions[899]!.options.map((o) => o.is_correct)).toEqual([
          false,
          true,
          false,
          false,
        ]);

        // Verify 100% of user_question_progress & exam_attempts intact
        const { data: metProgAfter } = await userClient
          .from("user_question_progress")
          .select("question_id, repetitions, interval_days, correct_count")
          .eq("study_set_id", setMet)
          .order("repetitions", { ascending: true });
        expect(metProgAfter).toEqual(
          progressRowsMet.map((r) => ({
            question_id: r.question_id,
            repetitions: r.repetitions,
            interval_days: r.interval_days,
            correct_count: r.correct_count,
          })),
        );
        const { data: metAttAfter } = await userClient
          .from("exam_attempts")
          .select("id, score_percent, correct_count")
          .eq("id", metAttempt!.id)
          .single();
        expect(metAttAfter).toEqual(metAttempt);

        // =====================================================================
        // 12B. AIR LAW: 493 -> 500 non-destructive append
        // =====================================================================
        const setAir = await createEphemeralStudySet(
          "QA Scenario 12B AIRLAW Recovery 493->500",
        );
        const airFullBytes = new Uint8Array(
          fs.readFileSync(
            path.join(STAGED_REAL_DATASETS_DIR, "AIRLAW_500_StudyHub.txt"),
          ),
        );
        const parsedAir500 = await parseFileViaApi({
          fileName: "AIRLAW_500_StudyHub.txt",
          mimeType: "text/plain",
          bytes: airFullBytes,
          studySetId: setAir,
        });
        await commitQuestionsViaChunks({
          studySetId: setAir,
          questions: parsedAir500.questions,
          duplicatePolicy: "skip", // Reproduces exact pre-fix 493-question state
        });

        const dbAirBefore = await fetchPersistedSetQuestionsAndOptions(admin, setAir);
        expect(dbAirBefore.totalQuestions).toBe(493);
        const preQuestionIdsAir = dbAirBefore.questions.map((q) => q.id);

        const trackedAirQs = [
          dbAirBefore.questions[51]!, // #52 anchor
          dbAirBefore.questions[380]!, // #382 anchor
        ];
        const { error: airProgErr } = await userClient
          .from("user_question_progress")
          .insert(
            trackedAirQs.map((q, idx) => ({
              user_id: ephemeralUserId,
              study_set_id: setAir,
              question_id: q.id,
              repetitions: 3 + idx,
              interval_days: 10,
              ease_factor: 2.5,
              correct_count: 5,
              wrong_count: 0,
              consecutive_correct: 5,
              mastery_level: "mastered" as const,
            })),
          );
        expect(airProgErr).toBeNull();

        const { data: airAttempt, error: airAttErr } = await admin
          .from("exam_attempts")
          .insert({
            user_id: ephemeralUserId,
            study_set_id: setAir,
            study_set_title_snapshot: "AIR LAW Pre-Recovery Attempt",
            status: "submitted",
            total_questions: 2,
            answered_count: 2,
            correct_count: 2,
            wrong_count: 0,
            unanswered_count: 0,
            score_percent: 100,
            passed: true,
            submitted_at: new Date().toISOString(),
          })
          .select("id, score_percent, correct_count")
          .single();
        expect(airAttErr).toBeNull();

        // Append AIRLAW_missing_7_StudyHub.txt via default lossless settings
        const airRecBytes = new Uint8Array(
          fs.readFileSync(
            path.join(RECOVERY_KIT_DIR, "AIRLAW_missing_7_StudyHub.txt"),
          ),
        );
        const parsedAirRec = await parseFileViaApi({
          fileName: "AIRLAW_missing_7_StudyHub.txt",
          mimeType: "text/plain",
          bytes: airRecBytes,
          studySetId: setAir,
        });
        expect(parsedAirRec.questions).toHaveLength(7);

        const recAirCommit = await commitQuestionsViaChunks({
          studySetId: setAir,
          questions: parsedAirRec.questions,
          mode: "append",
          fileName: "AIRLAW_missing_7_StudyHub.txt",
        });
        expect(recAirCommit.lastResponse.sessionAccounting.persisted).toBe(7);

        const dbAirAfter = await fetchPersistedSetQuestionsAndOptions(admin, setAir);
        expect(dbAirAfter.studySetQuestionCount).toBe(500);
        expect(dbAirAfter.totalQuestions).toBe(500);
        expect(dbAirAfter.totalOptions).toBe(2000);
        expect(dbAirAfter.questions.slice(0, 493).map((q) => q.id)).toEqual(
          preQuestionIdsAir,
        );

        // Verify all 7 recovered prompts now have multiplicity 2 in PostgreSQL
        const airSigCounts = new Map<string, number>();
        for (const q of dbAirAfter.questions) {
          const sig = JSON.stringify({
            prompt: q.prompt,
            options: q.options.map((o) => [o.position, o.content, o.is_correct]),
          });
          airSigCounts.set(sig, (airSigCounts.get(sig) ?? 0) + 1);
        }
        const multiTwoCount = Array.from(airSigCounts.values()).filter(
          (c) => c === 2,
        ).length;
        expect(multiTwoCount).toBe(7);

        const { count: airProgCountAfter } = await userClient
          .from("user_question_progress")
          .select("question_id", { count: "exact", head: true })
          .eq("study_set_id", setAir);
        expect(airProgCountAfter).toBe(2);

        const { data: airAttAfter } = await userClient
          .from("exam_attempts")
          .select("id, score_percent, correct_count")
          .eq("id", airAttempt!.id)
          .single();
        expect(airAttAfter).toEqual(airAttempt);
      },
      150_000,
    );
  },
);
