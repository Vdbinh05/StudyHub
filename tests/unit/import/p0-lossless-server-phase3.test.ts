// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import JSZip from "jszip";
import { parseImportInput } from "@/lib/import/index";
import { buildLosslessCommitChunks } from "@/lib/import/commit-chunker";
import {
  buildMinimalSyntheticDocxBuffer,
  buildParserSilentDropFixtures,
  buildSyntheticVolumeBatch,
  createSyntheticMediaAttachment,
  createSyntheticPngBytes,
  makeSyntheticParsedOption,
  SYNTHETIC_FIXTURE_NOTICE,
} from "../../fixtures/lossless-import-900";
import type {
  ImportCommitResponse,
  ParsedQuestion,
} from "@/types/import";

// ---------------------------------------------------------------------------
// Stateful Supabase Simulator (Supports both 0022 RPC path and Table Fallback)
// ---------------------------------------------------------------------------

type DbRow = Record<string, unknown>;

interface SimState {
  currentUserId: string;
  enableRpc0022: boolean;
  failUploadSeedMatch: string | null;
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
  removedStoragePaths: string[];
  idSeq: number;
}

const OWNER_ID = "22222222-2222-4222-8222-222222222222";
const EDITOR_ID = "44444444-4444-4222-8222-444444444444";
const SET_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_SET_ID = "99999999-9999-4999-8999-999999999999";

let sim: SimState;

function nextUuid(prefix = "aa000000"): string {
  sim.idSeq += 1;
  return `${prefix}-0000-4000-8000-${sim.idSeq.toString(16).padStart(12, "0")}`;
}

function createSimState(userId = OWNER_ID): SimState {
  return {
    currentUserId: userId,
    enableRpc0022: true,
    failUploadSeedMatch: null,
    study_sets: [
      {
        id: SET_ID,
        owner_id: OWNER_ID,
        title: "Phase 3 Regression Set",
        visibility: "private",
        question_count: 0,
        content_version: 1,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      {
        id: OTHER_SET_ID,
        owner_id: "55555555-5555-4555-8555-555555555555",
        title: "Foreign Study Set",
        visibility: "private",
        question_count: 1,
        content_version: 1,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ],
    study_set_members: [
      {
        id: "mem-editor-1",
        study_set_id: SET_ID,
        user_id: EDITOR_ID,
        role: "editor",
      },
    ],
    questions: [
      {
        id: "77777777-7777-4777-8777-777777777001",
        study_set_id: OTHER_SET_ID,
        question_type: "single_choice",
        prompt: "Foreign question owned by another set",
        position: 0,
        deleted_at: null,
        source_metadata: {},
      },
    ],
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
    removedStoragePaths: [],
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
    let payload: unknown = null;
    const filters: Array<(r: DbRow) => boolean> = [];
    let orderSpec: { col: string; ascending: boolean } | null = null;
    let rangeSpec: { from: number; to: number } | null = null;
    let limitCount: number | null = null;
    let singleMode: "none" | "maybe" | "single" = "none";
    let upsertOnConflict = "";
    let wantReturn = false;

    const getArr = (): DbRow[] => {
      if (!(table in sim)) {
        (sim as unknown as Record<string, DbRow[]>)[table] = [];
      }
      return sim[table];
    };

    const hydrateQuestions = (rows: DbRow[]): DbRow[] => {
      if (table !== "questions") return rows.map((r) => ({ ...r }));
      const withOpts = selectCols.includes("question_options");
      const withAcc = selectCols.includes("question_accepted_answers");
      const withMedia = selectCols.includes("content_media_relations");
      return rows.map((q) => {
        const copy = { ...q };
        if (withOpts) {
          copy.question_options = sim.question_options
            .filter((o) => o.question_id === q.id)
            .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0));
        }
        if (withAcc) {
          copy.question_accepted_answers = sim.question_accepted_answers.filter(
            (a) => a.question_id === q.id,
          );
        }
        if (withMedia) {
          copy.content_media_relations = sim.content_media_relations
            .filter((m) => m.question_id === q.id)
            .map((rel) => ({
              ...rel,
              media_assets:
                sim.media_assets.find((a) => a.id === rel.media_asset_id) ?? null,
            }));
        }
        return copy;
      });
    };

    const execute = async () => {
      const tbl = getArr();

      if (op === "select") {
        let matched = tbl.filter((r) => filters.every((fn) => fn(r)));
        if (orderSpec) {
          const { col, ascending } = orderSpec;
          matched = [...matched].sort((a, b) => {
            const av = getCol(a, col);
            const bv = getCol(b, col);
            if (av === bv) return 0;
            const cmp = Number.isFinite(Number(av)) && Number.isFinite(Number(bv))
              ? Number(av) - Number(bv)
              : String(av ?? "").localeCompare(String(bv ?? ""));
            return ascending ? cmp : -cmp;
          });
        }
        if (rangeSpec) matched = matched.slice(rangeSpec.from, rangeSpec.to + 1);
        else if (limitCount !== null) matched = matched.slice(0, limitCount);
        const hydrated = hydrateQuestions(matched);
        if (singleMode === "maybe") return { data: hydrated[0] ?? null, error: null };
        if (singleMode === "single") {
          return hydrated[0]
            ? { data: hydrated[0], error: null }
            : { data: null, error: { code: "PGRST116", message: "Not found" } };
        }
        return { data: hydrated, error: null };
      }

      if (op === "insert" || op === "upsert") {
        const rows = Array.isArray(payload) ? (payload as DbRow[]) : [payload as DbRow];
        const written: DbRow[] = [];

        if (table === "tags") {
          for (const r of rows) {
            const name = String(r.name ?? "").trim();
            if (name.length < 1 || name.length > 50) {
              return {
                data: null,
                error: { code: "23514", message: "tags_name_check violation" },
              };
            }
          }
        }

        if (table === "media_assets" && op === "insert") {
          for (const r of rows) {
            const dup = sim.media_assets.find(
              (a) =>
                a.storage_bucket === r.storage_bucket &&
                a.storage_path === r.storage_path,
            );
            if (dup) {
              return {
                data: null,
                error: {
                  code: "23505",
                  message: "duplicate key value violates unique constraint uq_media_assets_bucket_path",
                },
              };
            }
          }
        }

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
          sim.question_options = sim.question_options.filter((o) => !ids.has(o.question_id));
        }
        return { data: wantReturn ? removed : null, error: null };
      }

      return { data: null, error: null };
    };

    const b: Record<string, unknown> = {
      select(cols = "*") {
        if (op === "insert" || op === "update" || op === "upsert" || op === "delete") {
          wantReturn = true;
        } else op = "select";
        selectCols = cols;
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
      neq(col: string, val: unknown) {
        filters.push((r) => getCol(r, col) !== val);
        return b;
      },
      in(col: string, vals: unknown[]) {
        const s = new Set(vals);
        filters.push((r) => s.has(getCol(r, col)));
        return b;
      },
      is(col: string, val: unknown) {
        filters.push((r) => (getCol(r, col) ?? null) === val);
        return b;
      },
      not(col: string, _op: string, val: unknown) {
        if (val === null) filters.push((r) => getCol(r, col) != null);
        return b;
      },
      contains(col: string, val: Record<string, unknown>) {
        filters.push((r) => {
          const obj = (r[col] ?? {}) as Record<string, unknown>;
          return Object.entries(val).every(([k, v]) => obj[k] === v);
        });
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
          data: {
            user: {
              id: sim.currentUserId,
              email: "phase3-qa@studyhub.local",
            },
          },
          error: null,
        };
      },
    },
    from(table: string) {
      return makeBuilder(table as TKey);
    },
    async rpc(fnName: string, params: Record<string, unknown> = {}) {
      if (fnName === "recalculate_study_set_question_count") {
        const sid = params.p_study_set_id ?? params.study_set_id;
        const count = sim.questions.filter(
          (q) => q.study_set_id === sid && !q.deleted_at,
        ).length;
        const target = sim.study_sets.find((s) => s.id === sid);
        if (target) target.question_count = count;
        return { data: count, error: null };
      }

      if (fnName === "consume_temp_upload_bytes") {
        return { data: true, error: null };
      }

      if (fnName === "bump_study_set_content_version") {
        const sid = params.p_set_id;
        const s = sim.study_sets.find((row) => row.id === sid);
        if (s) s.content_version = Number(s.content_version ?? 1) + 1;
        return { data: s?.content_version ?? 1, error: null };
      }

      if (fnName === "commit_import_occurrences") {
        if (!sim.enableRpc0022) {
          return {
            data: null,
            error: {
              code: "PGRST202",
              message: "Could not find the function public.commit_import_occurrences",
            },
          };
        }

        const setId = String(params.p_study_set_id);
        const sessionId = String(params.p_import_session_id);
        const mode = (params.p_mode as "append" | "replace") ?? "append";
        const totalDetected = Number(params.p_total_detected ?? 0);
        const chunkIndex = Number(params.p_chunk_index ?? 0);
        const occurrences = (params.p_occurrences as Array<Record<string, unknown>>) ?? [];

        let session = sim.import_sessions.find(
          (s) => s.study_set_id === setId && s.import_session_id === sessionId,
        );
        if (!session) {
          const initialCount = sim.questions.filter(
            (q) => q.study_set_id === setId && !q.deleted_at,
          ).length;
          session = {
            id: nextUuid("cc000000"),
            study_set_id: setId,
            import_session_id: sessionId,
            user_id: sim.currentUserId,
            mode,
            initial_study_set_count: initialCount,
            deleted_existing_records: 0,
            replace_applied_at: null,
            total_detected: totalDetected,
            updated_existing_records: 0,
            status: "active",
          };
          sim.import_sessions.push(session);
        }

        let deletedInChunk = 0;
        if (session.mode === "replace" && !session.replace_applied_at) {
          const before = sim.questions.length;
          sim.questions = sim.questions.filter((q) => q.study_set_id !== setId);
          deletedInChunk = before - sim.questions.length;
          session.deleted_existing_records = deletedInChunk;
          session.replace_applied_at = new Date().toISOString();
        }

        const outcomes: Array<Record<string, unknown>> = [];
        let newPersistedCount = 0;
        let replayedCount = 0;

        for (const occ of occurrences) {
          const occId = String(occ.occurrence_id ?? occ.occurrenceId ?? "");
          const occIdx = Number(occ.occurrence_index ?? occ.occurrenceIndex ?? 0);
          const action = String(occ.action_type ?? "persist");
          const retainedPaths = Array.isArray(occ.retained_temp_paths)
            ? (occ.retained_temp_paths as string[])
            : [];

          const existingOcc = sim.import_session_occurrences.find(
            (o) =>
              o.study_set_id === setId &&
              o.import_session_id === sessionId &&
              o.occurrence_id === occId,
          );
          if (existingOcc && existingOcc.persistence_result !== "failed") {
            replayedCount += 1;
            outcomes.push({
              occurrenceId: occId,
              occurrenceIndex: occIdx,
              persistenceResult: existingOcc.persistence_result,
              committedQuestionId: existingOcc.committed_question_id,
              mergedIntoQuestionId: existingOcc.merged_into_question_id,
              errorCode: existingOcc.error_code,
              replayed: true,
            });
            continue;
          }

          if (action === "exclude" || action === "pending_correction" || action === "failed") {
            const pRes =
              action === "exclude"
                ? "excluded"
                : action === "failed"
                  ? "failed"
                  : "pending_correction";
            const errCode = (occ.error_code as string | null) ?? null;
            const ledgerRow = {
              study_set_id: setId,
              import_session_id: sessionId,
              occurrence_id: occId,
              occurrence_index: occIdx,
              chunk_index: chunkIndex,
              persistence_result: pRes,
              committed_question_id: null,
              merged_into_question_id: null,
              error_code: errCode,
              retained_temp_paths: retainedPaths,
            };
            if (existingOcc) Object.assign(existingOcc, ledgerRow);
            else sim.import_session_occurrences.push(ledgerRow);
            outcomes.push({
              occurrenceId: occId,
              occurrenceIndex: occIdx,
              persistenceResult: pRes,
              errorCode: errCode,
            });
            continue;
          }

          if (action === "merge_into") {
            let targetQId = (occ.target_question_id as string | null) ?? null;
            const targetOccId = (occ.target_occurrence_id as string | null) ?? null;
            if (!targetQId && targetOccId) {
              targetQId =
                (sim.import_session_occurrences.find(
                  (o) =>
                    o.study_set_id === setId &&
                    o.import_session_id === sessionId &&
                    o.occurrence_id === targetOccId,
                )?.committed_question_id as string | null) ?? null;
            }
            const targetRow = targetQId
              ? sim.questions.find(
                  (q) => q.id === targetQId && q.study_set_id === setId && !q.deleted_at,
                )
              : null;

            if (!targetRow) {
              const failRow = {
                study_set_id: setId,
                import_session_id: sessionId,
                occurrence_id: occId,
                occurrence_index: occIdx,
                chunk_index: chunkIndex,
                persistence_result: "failed",
                committed_question_id: null,
                merged_into_question_id: null,
                error_code: "MERGE_TARGET_NOT_FOUND",
                retained_temp_paths: retainedPaths,
              };
              sim.import_session_occurrences.push(failRow);
              outcomes.push({
                occurrenceId: occId,
                occurrenceIndex: occIdx,
                persistenceResult: "failed",
                errorCode: "MERGE_TARGET_NOT_FOUND",
              });
              continue;
            }

            session.updated_existing_records =
              Number(session.updated_existing_records ?? 0) + 1;
            sim.import_session_occurrences.push({
              study_set_id: setId,
              import_session_id: sessionId,
              occurrence_id: occId,
              occurrence_index: occIdx,
              chunk_index: chunkIndex,
              persistence_result: "consolidated",
              committed_question_id: targetRow.id,
              merged_into_question_id: targetRow.id,
              error_code: null,
              retained_temp_paths: [],
            });
            outcomes.push({
              occurrenceId: occId,
              occurrenceIndex: occIdx,
              persistenceResult: "consolidated",
              mergedIntoQuestionId: targetRow.id,
            });
            continue;
          }

          // Action: persist
          const newQId = nextUuid("dd000000");
          const qData = (occ.question ?? occ) as Record<string, unknown>;
          const qPos = sim.questions.filter((q) => q.study_set_id === setId).length;
          sim.questions.push({
            id: newQId,
            study_set_id: setId,
            question_type: qData.question_type ?? qData.questionType ?? "single_choice",
            prompt: String(qData.prompt ?? ""),
            explanation: qData.explanation ?? null,
            chapter: qData.chapter ?? null,
            difficulty: qData.difficulty ?? "medium",
            position: qPos,
            deleted_at: null,
            type_payload: qData.type_payload ?? qData.typePayload ?? null,
            audio_url: qData.audio_url ?? qData.audioUrl ?? null,
            passage_id: qData.passage_id ?? qData.passageId ?? null,
            diagram_id: qData.diagram_id ?? qData.diagramId ?? null,
            source_metadata: qData.source_metadata ?? {},
          });

          const opts = Array.isArray(qData.options)
            ? (qData.options as Array<Record<string, unknown>>)
            : [];
          opts.forEach((opt, optIdx) => {
            sim.question_options.push({
              id: nextUuid("ee000000"),
              question_id: newQId,
              study_set_id: setId,
              sort_order: optIdx,
              label: opt.label ?? "A",
              content: String(opt.content ?? ""),
              is_correct: Boolean(opt.is_correct ?? opt.isCorrect),
              image_url: opt.image_url ?? opt.imageUrl ?? null,
            });
          });

          newPersistedCount += 1;
          sim.import_session_occurrences.push({
            study_set_id: setId,
            import_session_id: sessionId,
            occurrence_id: occId,
            occurrence_index: occIdx,
            chunk_index: chunkIndex,
            persistence_result: "persisted",
            committed_question_id: newQId,
            merged_into_question_id: null,
            error_code: null,
            retained_temp_paths: [],
          });
          outcomes.push({
            occurrenceId: occId,
            occurrenceIndex: occIdx,
            persistenceResult: "persisted",
            committedQuestionId: newQId,
          });
        }

        const setDbCount = sim.questions.filter(
          (q) => q.study_set_id === setId && !q.deleted_at,
        ).length;
        const setRow = sim.study_sets.find((s) => s.id === setId);
        if (setRow) setRow.question_count = setDbCount;

        const sessionOccs = sim.import_session_occurrences.filter(
          (o) => o.study_set_id === setId && o.import_session_id === sessionId,
        );
        const persisted = sessionOccs.filter((o) => o.persistence_result === "persisted").length;
        const excluded = sessionOccs.filter((o) => o.persistence_result === "excluded").length;
        const consolidated = sessionOccs.filter((o) => o.persistence_result === "consolidated").length;
        const pendingCorrection = sessionOccs.filter((o) => o.persistence_result === "pending_correction").length;
        const failed = sessionOccs.filter((o) => o.persistence_result === "failed").length;
        const retainedTempPaths = Array.from(
          new Set(
            sessionOccs
              .filter(
                (o) =>
                  o.persistence_result === "failed" ||
                  o.persistence_result === "pending_correction",
              )
              .flatMap((o) => (o.retained_temp_paths as string[]) ?? []),
          ),
        );
        const initialCount = Number(session.initial_study_set_count ?? 0);
        const deletedTotal = Number(session.deleted_existing_records ?? 0);

        return {
          data: {
            importSessionId: sessionId,
            outcomes,
            newPersistedCount,
            deletedInChunk,
            replayedCount,
            retainedTempPaths,
            sessionAccounting: {
              detected: Math.max(Number(session.total_detected ?? 0), sessionOccs.length),
              persisted,
              excluded,
              consolidated,
              pendingCorrection,
              failed,
            },
            reconciliation: {
              importSessionId: sessionId,
              initialStudySetCount: initialCount,
              deletedExistingRecords: deletedTotal,
              expectedNewRecords: persisted,
              actualCommittedNewRecords: persisted,
              updatedExistingRecords: Number(session.updated_existing_records ?? 0),
              finalVisibleStudySetCount: setDbCount,
              dbQuestionCount: setDbCount,
              countTriggerSynced: Number(setRow?.question_count ?? 0) === setDbCount,
              isReconciled:
                setDbCount === initialCount - deletedTotal + persisted &&
                Number(setRow?.question_count ?? 0) === setDbCount,
            },
          },
          error: null,
        };
      }

      if (fnName === "get_import_session_status") {
        const setId = String(params.p_study_set_id);
        const sessionId = String(params.p_import_session_id);
        const session = sim.import_sessions.find(
          (s) => s.study_set_id === setId && s.import_session_id === sessionId,
        );
        if (!session) return { data: null, error: null };
        const sessionOccs = sim.import_session_occurrences.filter(
          (o) => o.study_set_id === setId && o.import_session_id === sessionId,
        );
        const setDbCount = sim.questions.filter(
          (q) => q.study_set_id === setId && !q.deleted_at,
        ).length;
        const persisted = sessionOccs.filter((o) => o.persistence_result === "persisted").length;
        return {
          data: {
            importSessionId: sessionId,
            studySetId: setId,
            mode: session.mode,
            status: session.status,
            sessionAccounting: {
              detected: Math.max(Number(session.total_detected ?? 0), sessionOccs.length),
              persisted,
              excluded: sessionOccs.filter((o) => o.persistence_result === "excluded").length,
              consolidated: sessionOccs.filter((o) => o.persistence_result === "consolidated").length,
              pendingCorrection: sessionOccs.filter((o) => o.persistence_result === "pending_correction").length,
              failed: sessionOccs.filter((o) => o.persistence_result === "failed").length,
            },
            reconciliation: {
              importSessionId: sessionId,
              initialStudySetCount: Number(session.initial_study_set_count ?? 0),
              deletedExistingRecords: Number(session.deleted_existing_records ?? 0),
              expectedNewRecords: persisted,
              actualCommittedNewRecords: persisted,
              updatedExistingRecords: Number(session.updated_existing_records ?? 0),
              finalVisibleStudySetCount: setDbCount,
              dbQuestionCount: setDbCount,
              countTriggerSynced: true,
              isReconciled: true,
            },
            outcomes: sessionOccs.map((o) => ({
              occurrenceId: o.occurrence_id,
              occurrenceIndex: o.occurrence_index,
              persistenceResult: o.persistence_result,
              committedQuestionId: o.committed_question_id,
              mergedIntoQuestionId: o.merged_into_question_id,
              errorCode: o.error_code,
            })),
            retainedTempPaths: Array.from(
              new Set(sessionOccs.flatMap((o) => (o.retained_temp_paths as string[]) ?? [])),
            ),
            diagnostics: [],
          },
          error: null,
        };
      }

      return { data: null, error: null };
    },
    storage: {
      from(bucket: string) {
        return {
          async upload(path: string, data: Uint8Array) {
            if (sim.failUploadSeedMatch && path.includes(sim.failUploadSeedMatch)) {
              return { data: null, error: { message: "Simulated storage upload error" } };
            }
            sim.storageObjects.set(`${bucket}/${path}`, data);
            return { data: { path }, error: null };
          },
          async download(path: string) {
            if (sim.failUploadSeedMatch && path.includes(sim.failUploadSeedMatch)) {
              return { data: null, error: { message: "Simulated temp download failure" } };
            }
            const buf = sim.storageObjects.get(`${bucket}/${path}`);
            if (!buf) {
              return { data: null, error: { message: "Not found" } };
            }
            return { data: new Blob([Buffer.from(buf)]), error: null };
          },
          async remove(paths: string[]) {
            for (const p of paths) {
              sim.removedStoragePaths.push(`${bucket}/${p}`);
              sim.storageObjects.delete(`${bucket}/${p}`);
            }
            return { data: paths, error: null };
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

describe("Phase 3 Backend, Persistence RPC, Duplicate-Check, Session & Parser Regression", () => {
  beforeEach(() => {
    sim = createSimState(OWNER_ID);
  });

  it("commits 900Q via 0022 RPC path, survives final-chunk retry after job completion, and preserves replace across chunks", async () => {
    expect(SYNTHETIC_FIXTURE_NOTICE).toBeTruthy();
    const sessionId = "aaaaaaaa-1111-4111-8111-aaaaaaaa0001";

    // Pre-seed 25 pre-existing questions that should be wiped ONCE in replace mode
    for (let i = 0; i < 25; i += 1) {
      sim.questions.push({
        id: nextUuid("90000000"),
        study_set_id: SET_ID,
        question_type: "single_choice",
        prompt: `Old question #${i}`,
        position: i,
        deleted_at: null,
        source_metadata: {},
      });
    }

    const batch = buildSyntheticVolumeBatch(900, { exactDuplicateCount: 35 });
    const chunks = buildLosslessCommitChunks(batch.questions);
    expect(chunks.length).toBe(2);

    let activeJobId: string | undefined;
    let lastData!: ImportCommitResponse;
    for (let i = 0; i < chunks.length; i += 1) {
      const chunk = chunks[i]!;
      const { status, json } = await postCommit({
        studySetId: SET_ID,
        importSessionId: sessionId,
        ...(activeJobId ? { importJobId: activeJobId } : {}),
        mode: "replace",
        idempotencyKey: `${sessionId}-chunk-${i}`,
        isFirstChunk: i === 0,
        isFinalChunk: i === chunks.length - 1,
        chunkIndex: i,
        totalChunks: chunks.length,
        totalDetectedOverall: 900,
        questions: chunk.items,
      });
      expect(status, JSON.stringify(json)).toBe(200);
      lastData = json.data as ImportCommitResponse;
      if (lastData.importJobId) {
        activeJobId = lastData.importJobId;
      }
    }

    expect(activeJobId).toBeTruthy();
    expect(lastData.reconciliation.isReconciled).toBe(true);
    expect(lastData.reconciliation.deletedExistingRecords).toBe(25);
    expect(lastData.reconciliation.actualCommittedNewRecords).toBe(900);
    expect(lastData.reconciliation.dbQuestionCount).toBe(900);
    expect(sim.questions.filter((q) => q.study_set_id === SET_ID)).toHaveLength(900);

    // Retry final chunk AFTER import_jobs.status === 'completed' -> must replay idempotently without deleting or duplicating!
    const retryFinal = await postCommit({
      studySetId: SET_ID,
      importSessionId: sessionId,
      importJobId: activeJobId,
      mode: "replace",
      idempotencyKey: `${sessionId}-chunk-1`,
      isFirstChunk: false,
      isFinalChunk: true,
      chunkIndex: 1,
      totalChunks: chunks.length,
      totalDetectedOverall: 900,
      questions: chunks[1]!.items,
    });
    expect(retryFinal.status).toBe(200);
    expect(retryFinal.json.data.idempotentReplay).toBe(true);
    expect(sim.questions.filter((q) => q.study_set_id === SET_ID)).toHaveLength(900);
  });

  it("handles explicit Keep Selected / Exclude / Merge Into (with IDOR guard) and explicit Skip accounting cleanly", async () => {
    const existingTargetId = nextUuid("71000000");
    sim.questions.push({
      id: existingTargetId,
      study_set_id: SET_ID,
      question_type: "single_choice",
      prompt: "Existing target question inside SET_ID",
      position: 0,
      deleted_at: null,
      source_metadata: {},
    });

    const batch = buildSyntheticVolumeBatch(4, { exactDuplicateCount: 1 });
    const targetInBatchOcc = batch.questions[0]!.occurrenceId!;
    const configured: ParsedQuestion[] = [
      batch.questions[0]!, // Keep
      {
        ...batch.questions[1]!,
        userDecision: { action: "exclude", reason: "manual" },
      }, // Exclude (stub)
      {
        ...batch.questions[2]!,
        userDecision: {
          action: "merge_into",
          targetQuestionId: existingTargetId,
        },
      }, // Merge into existing own set
      {
        ...batch.questions[3]!,
        userDecision: {
          action: "merge_into",
          targetOccurrenceId: targetInBatchOcc,
        },
      }, // Merge into in-batch item
    ];

    const sessionId = "aaaaaaaa-2222-4222-8222-aaaaaaaa0002";
    const chunks = buildLosslessCommitChunks(configured);
    const { status, json } = await postCommit({
      studySetId: SET_ID,
      importSessionId: sessionId,
      mode: "append",
      idempotencyKey: `${sessionId}-chunk-0`,
      isFirstChunk: true,
      isFinalChunk: true,
      chunkIndex: 0,
      totalChunks: 1,
      totalDetectedOverall: 4,
      questions: chunks[0]!.items,
    });
    expect(status, JSON.stringify(json)).toBe(200);
    const res = json.data as ImportCommitResponse;
    expect(res.sessionAccounting).toEqual({
      detected: 4,
      persisted: 1,
      excluded: 1,
      consolidated: 2,
      pendingCorrection: 0,
      failed: 0,
    });
    expect(res.reconciliation.isReconciled).toBe(true);

    // Cross-set IDOR merge attempt into OTHER_SET_ID's question must fail cleanly, never mutate foreign set
    const idorOcc = nextUuid("aa990000");
    const idorAttempt = await postCommit({
      studySetId: SET_ID,
      importSessionId: "aaaaaaaa-3333-4333-8333-aaaaaaaa0003",
      mode: "append",
      idempotencyKey: "idor-chunk-0",
      isFirstChunk: true,
      isFinalChunk: true,
      chunkIndex: 0,
      totalChunks: 1,
      totalDetectedOverall: 1,
      questions: buildLosslessCommitChunks([
        {
          ...batch.questions[0]!,
          tempId: idorOcc,
          occurrenceId: idorOcc,
          userDecision: {
            action: "merge_into",
            targetQuestionId: "77777777-7777-4777-8777-777777777001",
          },
        },
      ])[0]!.items,
    });
    expect(idorAttempt.status).toBe(200);
    expect(idorAttempt.json.data.outcomes[0]?.persistenceResult).toBe("failed");
    expect(idorAttempt.json.data.outcomes[0]?.errorCode).toMatch(/MERGE_TARGET/);
  });

  it("isolates per-occurrence media failures (retaining temp path across retries) and allows collaborator editor media_assets reuse", async () => {
    // 1. Collaborator editor importing same storage path as set owner
    sim.currentUserId = EDITOR_ID;
    const batch = buildSyntheticVolumeBatch(2, { exactDuplicateCount: 0, imageEveryN: 1 });
    const sharedMedia = createSyntheticMediaAttachment({
      id: "collab-img-1",
      seed: 4242,
      fileName: "shared-diagram.png",
      contentHash: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    });
    batch.questions[0] = {
      ...batch.questions[0]!,
      promptMedia: [sharedMedia],
      promptImageUrl: sharedMedia.dataUrl,
    };

    const { status: editorStatus, json: editorJson } = await postCommit({
      studySetId: SET_ID,
      importSessionId: "aaaaaaaa-4444-4444-8444-aaaaaaaa0004",
      mode: "append",
      idempotencyKey: "editor-media-0",
      isFirstChunk: true,
      isFinalChunk: true,
      chunkIndex: 0,
      totalChunks: 1,
      totalDetectedOverall: 2,
      questions: buildLosslessCommitChunks(batch.questions)[0]!.items,
    });
    expect(editorStatus, JSON.stringify(editorJson)).toBe(200);
    expect(editorJson.data.importedCount).toBe(2);

    // 2. Temp download/media failure on occurrence #0 only -> isolates failure, retains temp path, saves occurrence #1!
    sim.currentUserId = OWNER_ID;
    const tempPathFail = `${OWNER_ID}/import-media/img-deadbeefdeadbeefdeadbeefdeadbeef.png`;
    sim.storageObjects.set(
      `study-temp/${tempPathFail}`,
      createSyntheticPngBytes(5151),
    );
    sim.failUploadSeedMatch = "deadbeef";

    const failMediaQ: ParsedQuestion = {
      ...batch.questions[0]!,
      tempId: nextUuid("f1000000"),
      occurrenceId: nextUuid("f1000000"),
      prompt: "", // Image-only question so broken temp download must NOT insert blank orphan
      promptImageUrl: undefined,
      promptMedia: [
        {
          id: "temp-only-1",
          rId: "r1",
          fileName: "staged.png",
          mimeType: "image/png",
          ext: "png",
          byteLength: 120,
          previewPath: "/docx-media/staged.png",
          tempStoragePath: tempPathFail,
          anchorType: "inline",
          status: "valid",
        },
      ],
    };
    const healthyQ: ParsedQuestion = {
      ...batch.questions[1]!,
      tempId: nextUuid("f2000000"),
      occurrenceId: nextUuid("f2000000"),
    };

    const isolatedRes = await postCommit({
      studySetId: SET_ID,
      importSessionId: "aaaaaaaa-5555-4555-8555-aaaaaaaa0005",
      mode: "append",
      idempotencyKey: "media-isolate-0",
      isFirstChunk: true,
      isFinalChunk: true,
      chunkIndex: 0,
      totalChunks: 1,
      totalDetectedOverall: 2,
      tempMediaPathsToCleanup: [tempPathFail],
      questions: buildLosslessCommitChunks([failMediaQ, healthyQ])[0]!.items,
    });
    expect(isolatedRes.status, JSON.stringify(isolatedRes.json)).toBe(200);
    expect(isolatedRes.json.data.outcomes.map((o: { persistenceResult: string }) => o.persistenceResult)).toEqual([
      "failed",
      "persisted",
    ]);
    // Temp file referenced by failed occurrence must NOT have been cleaned up yet!
    expect(sim.storageObjects.has(`study-temp/${tempPathFail}`)).toBe(true);
    expect(isolatedRes.json.data.retainedTempPaths).toContain(tempPathFail);
  });

  it("verifies POST /api/import/check-duplicates and GET/DELETE /api/import/sessions/[sessionId]", async () => {
    const { POST: checkDupesPost } = await import(
      "@/app/api/import/check-duplicates/route"
    );
    const { GET: sessionGet, DELETE: sessionDelete } = await import(
      "@/app/api/import/sessions/[sessionId]/route"
    );

    const existingPrompt = "Existing fingerprint prompt for check-duplicates";
    const existingQId = nextUuid("72000000");
    sim.questions.push({
      id: existingQId,
      study_set_id: SET_ID,
      question_type: "single_choice",
      prompt: existingPrompt,
      position: 0,
      deleted_at: null,
      source_metadata: {
        media_hashes: { prompt: ["abc123def456"] },
      },
    });
    sim.question_options.push(
      { id: nextUuid("o1"), question_id: existingQId, study_set_id: SET_ID, sort_order: 0, label: "A", content: "Opt1", is_correct: true },
      { id: nextUuid("o2"), question_id: existingQId, study_set_id: SET_ID, sort_order: 1, label: "B", content: "Opt2", is_correct: false },
    );

    const dupReq = new NextRequest("http://localhost:3000/api/import/check-duplicates", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        studySetId: SET_ID,
        candidates: [
          {
            tempId: "cand-unhashed",
            occurrenceId: "cand-unhashed",
            questionType: "ordering", // different type than single_choice existing
            prompt: existingPrompt,
            options: [],
          },
          {
            tempId: "cand-exact",
            occurrenceId: "cand-exact",
            questionType: "single_choice",
            prompt: existingPrompt,
            options: [
              { content: "Opt1", isCorrect: true },
              { content: "Opt2", isCorrect: false },
            ],
            promptMedia: [{ contentHash: "abc123def456", fileName: "fig.png" }],
          },
        ],
      }),
    });
    const dupRes = await checkDupesPost(dupReq);
    const dupJson = await dupRes.json();
    expect(dupRes.status, JSON.stringify(dupJson)).toBe(200);
    expect(dupJson.data.existingMatchesByTempId["cand-exact"]?.kind).toBe("exact_duplicate");
    expect(dupJson.data.existingMatchesByTempId["cand-unhashed"]?.kind).not.toBe("exact_duplicate");

    // Oversized check-duplicates request (> 2.5 MB) must reject with 413 PAYLOAD_TOO_LARGE
    const oversizedReq = new NextRequest("http://localhost:3000/api/import/check-duplicates", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        studySetId: SET_ID,
        candidates: [
          {
            tempId: "cand-huge",
            questionType: "single_choice",
            prompt: "X".repeat(2_600_000),
            options: [
              { content: "A", isCorrect: true },
              { content: "B", isCorrect: false },
            ],
          },
        ],
      }),
    });
    const oversizedRes = await checkDupesPost(oversizedReq);
    expect(oversizedRes.status).toBe(413);

    // Session GET + DELETE temp purge
    const sessionId = "aaaaaaaa-6666-4666-8666-aaaaaaaa0006";
    const batch = buildSyntheticVolumeBatch(1);
    await postCommit({
      studySetId: SET_ID,
      importSessionId: sessionId,
      mode: "append",
      idempotencyKey: `${sessionId}-0`,
      isFirstChunk: true,
      isFinalChunk: true,
      chunkIndex: 0,
      totalChunks: 1,
      totalDetectedOverall: 1,
      questions: buildLosslessCommitChunks(batch.questions)[0]!.items,
    });

    const getRes = await sessionGet(
      new NextRequest(
        `http://localhost:3000/api/import/sessions/${sessionId}?studySetId=${SET_ID}`,
      ),
      { params: Promise.resolve({ sessionId }) },
    );
    expect(getRes.status).toBe(200);
    const getJson = await getRes.json();
    expect(getJson.data.sessionAccounting.persisted).toBe(1);

    const ownedTempPath = `${OWNER_ID}/import-media/img-00001111222233334444555566667777.png`;
    sim.storageObjects.set(`study-temp/${ownedTempPath}`, createSyntheticPngBytes(1));

    const delRes = await sessionDelete(
      new NextRequest(
        `http://localhost:3000/api/import/sessions/${sessionId}?studySetId=${SET_ID}`,
        {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            studySetId: SET_ID,
            retainedTempPaths: [ownedTempPath],
          }),
        },
      ),
      { params: Promise.resolve({ sessionId }) },
    );
    expect(delRes.status).toBe(200);
    expect(sim.storageObjects.has(`study-temp/${ownedTempPath}`)).toBe(false);
  });

  it("verifies RC-6 parser lossless fixes across Word multi-chapter keys, DOCX <w:sdt>/10-option/image-only rows, and CSV 10-option mapping", async () => {
    const parserFixtures = buildParserSilentDropFixtures();
    const wordRes = await parseImportInput({
      rawText: parserFixtures.earlyAnswerKeyHeaderTxt,
      options: { formatOverride: "word_answer_key" },
    });
    expect(wordRes.questions).toHaveLength(3);

    // DOCX with body <w:sdt>, <2 opt numbered split, and 10 options (A..J)
    const zip = new JSZip();
    const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:sdt><w:sdtContent>
      <w:p><w:r><w:t>Câu 1: Nội dung nằm trong content control SDT và chỉ có 1 phương án trước mục 2?</w:t></w:r></w:p>
      <w:p><w:r><w:t>*A. Phương án duy nhất</w:t></w:r></w:p>
      <w:p><w:r><w:t>2. Câu hỏi số hai với 10 phương án A đến J?</w:t></w:r></w:p>
      <w:p><w:r><w:t>*A. Lựa chọn A</w:t></w:r></w:p>
      <w:p><w:r><w:t>B. Lựa chọn B</w:t></w:r></w:p>
      <w:p><w:r><w:t>C. Lựa chọn C</w:t></w:r></w:p>
      <w:p><w:r><w:t>D. Lựa chọn D</w:t></w:r></w:p>
      <w:p><w:r><w:t>E. Lựa chọn E</w:t></w:r></w:p>
      <w:p><w:r><w:t>F. Lựa chọn F</w:t></w:r></w:p>
      <w:p><w:r><w:t>G. Lựa chọn G</w:t></w:r></w:p>
      <w:p><w:r><w:t>H. Lựa chọn H</w:t></w:r></w:p>
      <w:p><w:r><w:t>I. Lựa chọn I</w:t></w:r></w:p>
      <w:p><w:r><w:t>J. Lựa chọn J</w:t></w:r></w:p>
    </w:sdtContent></w:sdt>
  </w:body>
</w:document>`;
    zip.file(
      "[Content_Types].xml",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    );
    zip.file(
      "_rels/.rels",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    );
    zip.file("word/document.xml", docXml);
    const docxBytes = await zip.generateAsync({ type: "uint8array" });

    const docxRes = await parseImportInput({
      fileName: "sdt-10opt.docx",
      fileBytes: docxBytes,
    });
    expect(docxRes.questions).toHaveLength(2);
    expect(docxRes.questions[1]?.options).toHaveLength(10);

    // Non-empty minimal docx smoke check
    const plainDocx = await buildMinimalSyntheticDocxBuffer(["Câu 1: Test\n*A. 1\nB. 2"]);
    const plainRes = await parseImportInput({
      fileName: "plain.docx",
      fileBytes: plainDocx,
    });
    expect(plainRes.questions).toHaveLength(1);

    // Spreadsheet CSV with optionG..optionJ (10 options)
    const csv10 = [
      "prompt,optionA,optionB,optionC,optionD,optionE,optionF,optionG,optionH,optionI,optionJ,correct",
      '"Câu 10 đáp án từ CSV",A1,B2,C3,D4,E5,F6,G7,H8,I9,J10,J',
    ].join("\n");
    const csvRes = await parseImportInput({
      fileName: "ten-options.csv",
      rawText: csv10,
    });
    expect(csvRes.questions).toHaveLength(1);
    expect(csvRes.questions[0]?.options).toHaveLength(10);
    expect(makeSyntheticParsedOption).toBeTruthy();
  });

  it("enforces occurrence-level idempotency under ambiguous retries (different idempotencyKey) and preserves existing questions in append mode", async () => {
    const existingId = nextUuid("73000000");
    sim.questions.push({
      id: existingId,
      study_set_id: SET_ID,
      question_type: "single_choice",
      prompt: "Pre-existing bank question that must survive append",
      position: 0,
      deleted_at: null,
      source_metadata: {},
    });

    const sessionId = "aaaaaaaa-7777-4777-8777-aaaaaaaa0007";
    const batch = buildSyntheticVolumeBatch(2);
    const items = buildLosslessCommitChunks(batch.questions)[0]!.items;

    const first = await postCommit({
      studySetId: SET_ID,
      importSessionId: sessionId,
      mode: "append",
      idempotencyKey: `${sessionId}-attempt-1`,
      isFirstChunk: true,
      isFinalChunk: true,
      chunkIndex: 0,
      totalChunks: 1,
      totalDetectedOverall: 2,
      questions: items,
    });
    expect(first.status).toBe(200);
    expect(sim.questions.filter((q) => q.study_set_id === SET_ID)).toHaveLength(3);

    // Ambiguous network timeout recovery: client retries SAME occurrences with a NEW idempotencyKey
    const ambiguousRetry = await postCommit({
      studySetId: SET_ID,
      importSessionId: sessionId,
      importJobId: first.json.data.importJobId ?? undefined,
      mode: "append",
      idempotencyKey: `${sessionId}-ambiguous-retry-2`,
      isFirstChunk: false,
      isFinalChunk: true,
      chunkIndex: 0,
      totalChunks: 1,
      totalDetectedOverall: 2,
      questions: items,
    });
    expect(ambiguousRetry.status).toBe(200);
    expect(ambiguousRetry.json.data.replayedCount).toBe(2);
    expect(ambiguousRetry.json.data.importedCount).toBe(0);
    expect(sim.questions.filter((q) => q.study_set_id === SET_ID)).toHaveLength(3);
  });
});
