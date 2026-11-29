import { z } from "zod";
import { requireAuth } from "@/lib/security/authz";
import { apiSuccess, handleApiError, parseJsonBody } from "@/lib/security/errors";
import {
  enforceDistributedRateLimit,
  RATE_LIMITS,
} from "@/lib/security/rate-limit";
import {
  cleanupTempObjects,
  isOwnedTempStoragePath,
} from "@/lib/supabase/temp-storage";

export const runtime = "nodejs";
export const maxDuration = 60;

const CleanupTempBodySchema = z.object({
  paths: z.array(z.string().max(320)).max(2000),
});

export async function POST(request: Request) {
  try {
    const { supabase, user } = await requireAuth();

    const rateLimited = await enforceDistributedRateLimit(
      request,
      RATE_LIMITS.IMPORT_CLEANUP,
      user.id,
    );
    if (rateLimited) return rateLimited;

    const rawBody = await parseJsonBody(request, 256 * 1024);
    const body = CleanupTempBodySchema.parse(rawBody);

    const ownedPaths = Array.from(
      new Set(
        body.paths
          .map((p) => p.trim())
          .filter((p) => isOwnedTempStoragePath(p, user.id, "import-media")),
      ),
    );

    if (ownedPaths.length > 0) {
      await cleanupTempObjects(supabase, ownedPaths);
    }

    return apiSuccess({ cleanedCount: ownedPaths.length });
  } catch (err) {
    return handleApiError(err);
  }
}
