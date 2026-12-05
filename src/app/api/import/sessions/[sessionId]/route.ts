import { z } from "zod";
import { requireAuth, requireStudySetAccess } from "@/lib/security/authz";
import {
  apiError,
  apiSuccess,
  handleApiError,
  parseJsonBody,
} from "@/lib/security/errors";
import {
  enforceDistributedRateLimit,
  RATE_LIMITS,
} from "@/lib/security/rate-limit";
import {
  isMissingRpcError,
  rpcGetImportSessionStatus,
} from "@/lib/supabase/rpc";
import {
  cleanupTempObjects,
  isOwnedTempStoragePath,
} from "@/lib/supabase/temp-storage";

export const runtime = "nodejs";
export const maxDuration = 60;

const SessionQuerySchema = z.object({
  sessionId: z.string().uuid(),
  studySetId: z.string().uuid(),
});

const DeleteSessionTempSchema = z.object({
  studySetId: z.string().uuid(),
  retainedTempPaths: z.array(z.string().max(320)).max(2000).optional(),
});

export async function GET(
  request: Request,
  context: { params: Promise<{ sessionId: string }> },
) {
  try {
    const { supabase, user } = await requireAuth();
    const rateLimited = await enforceDistributedRateLimit(
      request,
      RATE_LIMITS.IMPORT_DUP_CHECK,
      user.id,
    );
    if (rateLimited) return rateLimited;

    const { sessionId } = await context.params;
    const url = new URL(request.url);
    const parsed = SessionQuerySchema.parse({
      sessionId,
      studySetId: url.searchParams.get("studySetId"),
    });

    await requireStudySetAccess(supabase, parsed.studySetId, user.id, "edit");

    const { data, error } = await rpcGetImportSessionStatus(supabase, {
      p_study_set_id: parsed.studySetId,
      p_import_session_id: parsed.sessionId,
    });

    if (error && !isMissingRpcError(error)) {
      throw error;
    }

    if (!data) {
      return apiError(
        "NOT_FOUND",
        "Import session ledger was not found for this study set.",
        404,
      );
    }

    return apiSuccess(data);
  } catch (err) {
    return handleApiError(err);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ sessionId: string }> },
) {
  try {
    const { supabase, user } = await requireAuth();
    const rateLimited = await enforceDistributedRateLimit(
      request,
      RATE_LIMITS.IMPORT_CLEANUP,
      user.id,
    );
    if (rateLimited) return rateLimited;

    const { sessionId } = await context.params;
    const url = new URL(request.url);
    const rawBody = await parseJsonBody(request, 256 * 1024).catch(() => ({}));
    const body = DeleteSessionTempSchema.parse({
      studySetId:
        (rawBody as { studySetId?: unknown })?.studySetId ??
        url.searchParams.get("studySetId"),
      retainedTempPaths: (rawBody as { retainedTempPaths?: unknown })
        ?.retainedTempPaths,
    });

    SessionQuerySchema.parse({
      sessionId,
      studySetId: body.studySetId,
    });

    await requireStudySetAccess(supabase, body.studySetId, user.id, "edit");

    const candidatePaths = new Set<string>();
    for (const p of body.retainedTempPaths ?? []) {
      if (isOwnedTempStoragePath(p, user.id, "import-media")) {
        candidatePaths.add(p.trim());
      }
    }

    if (typeof supabase.rpc === "function") {
      const { data } = await rpcGetImportSessionStatus(supabase, {
        p_study_set_id: body.studySetId,
        p_import_session_id: sessionId,
      });
      const dbPaths =
        data && Array.isArray((data as { retainedTempPaths?: unknown }).retainedTempPaths)
          ? ((data as { retainedTempPaths: unknown[] }).retainedTempPaths as unknown[])
          : [];
      for (const p of dbPaths) {
        if (
          typeof p === "string" &&
          isOwnedTempStoragePath(p, user.id, "import-media")
        ) {
          candidatePaths.add(p.trim());
        }
      }
    }

    const toDelete = Array.from(candidatePaths);
    if (toDelete.length > 0) {
      await cleanupTempObjects(supabase, toDelete);
    }

    return apiSuccess({
      importSessionId: sessionId,
      cleanedCount: toDelete.length,
    });
  } catch (err) {
    return handleApiError(err);
  }
}
