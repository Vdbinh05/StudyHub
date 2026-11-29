import type {
  ImportPreviewSummary,
  ParsedQuestion,
  SmartReviewCounts,
} from "@/types/import";
import type {
  DuplicateGroup,
  ExistingQuestionSummary,
} from "@/lib/import/duplicate-detector";
import {
  runBatchAnalysisDirect,
  type BatchAnalysisWorkerRequest,
  type BatchAnalysisWorkerResponse,
} from "./batch-analysis.worker";

export interface BatchAnalysisRequest {
  questions: ParsedQuestion[];
  existingBank?: ExistingQuestionSummary[];
}

export interface BatchAnalysisResponse {
  questions: ParsedQuestion[];
  duplicateGroups: DuplicateGroup[];
  counts: SmartReviewCounts;
  summary: ImportPreviewSummary;
  detectedChapters: string[];
  durationMs: number;
}

export interface BatchAnalysisRunner {
  /** Analyze batch using Web Worker (with automatic in-thread fallback) and race protection. */
  analyze: (request: BatchAnalysisRequest) => Promise<BatchAnalysisResponse>;
  /** Alias for `analyze` so callers using either naming convention work seamlessly. */
  run: (request: BatchAnalysisRequest) => Promise<BatchAnalysisResponse>;
  /** Abort all pending promises cleanly while keeping the runner reusable. */
  cancel: () => void;
  /** Abort pending promises and terminate any spawned Web Worker permanently. */
  dispose: () => void;
}

export class BatchAnalysisCancelledError extends Error {
  public readonly code:
    | "BATCH_ANALYSIS_CANCELLED"
    | "BATCH_ANALYSIS_SUPERSEDED";

  constructor(
    code: "BATCH_ANALYSIS_CANCELLED" | "BATCH_ANALYSIS_SUPERSEDED",
    message: string,
  ) {
    super(message);
    this.name = "AbortError";
    this.code = code;
  }
}

export { runBatchAnalysisDirect };

interface PendingAnalysisEntry {
  requestId: number;
  request: BatchAnalysisRequest;
  resolve: (value: BatchAnalysisResponse) => void;
  reject: (reason?: unknown) => void;
}

/**
 * Creates a lazy Web Worker runner for off-thread batch duplicate detection,
 * re-validation, and Smart Review count aggregation.
 *
 * - Lazily instantiates `new Worker(new URL("./batch-analysis.worker.ts", import.meta.url), { type: "module" })`
 *   when `typeof Worker !== "undefined"`.
 * - Enforces monotonic `requestId` race protection so stale/superseded runs are
 *   rejected/ignored and never overwrite newer results.
 * - Falls back automatically to `runBatchAnalysisDirect()` when `Worker` is
 *   unavailable (jsdom, Vitest, restricted browsers) or if Worker initialization fails.
 */
export function createBatchAnalysisRunner(): BatchAnalysisRunner {
  let worker: Worker | null = null;
  let workerUnavailable = typeof Worker === "undefined";
  let disposed = false;
  let nextRequestId = 0;
  let latestRequestId = 0;
  const pending = new Map<number, PendingAnalysisEntry>();

  const rejectPending = (
    excludeRequestId: number | null,
    code: "BATCH_ANALYSIS_CANCELLED" | "BATCH_ANALYSIS_SUPERSEDED",
    message: string,
  ): void => {
    for (const [id, entry] of pending.entries()) {
      if (excludeRequestId !== null && id === excludeRequestId) continue;
      pending.delete(id);
      entry.reject(new BatchAnalysisCancelledError(code, message));
    }
  };

  const terminateWorker = (): void => {
    if (!worker) return;
    try {
      worker.terminate();
    } catch {
      // Ignore termination failures during cleanup
    }
    worker = null;
  };

  const runFallback = async (
    entry: PendingAnalysisEntry,
  ): Promise<void> => {
    await Promise.resolve();
    if (disposed || entry.requestId !== latestRequestId) {
      if (pending.delete(entry.requestId)) {
        entry.reject(
          new BatchAnalysisCancelledError(
            disposed ? "BATCH_ANALYSIS_CANCELLED" : "BATCH_ANALYSIS_SUPERSEDED",
            disposed
              ? "Batch analysis cancelled."
              : "Superseded by a newer batch analysis request.",
          ),
        );
      }
      return;
    }

    try {
      const result = runBatchAnalysisDirect(entry.request);
      if (disposed || entry.requestId !== latestRequestId) {
        if (pending.delete(entry.requestId)) {
          entry.reject(
            new BatchAnalysisCancelledError(
              disposed
                ? "BATCH_ANALYSIS_CANCELLED"
                : "BATCH_ANALYSIS_SUPERSEDED",
              disposed
                ? "Batch analysis cancelled."
                : "Superseded by a newer batch analysis request.",
            ),
          );
        }
        return;
      }
      pending.delete(entry.requestId);
      entry.resolve(result);
    } catch (err) {
      pending.delete(entry.requestId);
      entry.reject(err);
    }
  };

  const ensureWorker = (): Worker | null => {
    if (disposed || workerUnavailable || typeof Worker === "undefined") {
      return null;
    }
    if (worker) return worker;

    try {
      const instance = new Worker(
        new URL("./batch-analysis.worker.ts", import.meta.url),
        { type: "module" },
      );

      instance.onmessage = (
        event: MessageEvent<BatchAnalysisWorkerResponse>,
      ) => {
        const msg = event.data;
        if (!msg || typeof msg.requestId !== "number") return;

        const entry = pending.get(msg.requestId);
        if (!entry) return;
        pending.delete(msg.requestId);

        if (disposed || msg.requestId !== latestRequestId) {
          entry.reject(
            new BatchAnalysisCancelledError(
              disposed
                ? "BATCH_ANALYSIS_CANCELLED"
                : "BATCH_ANALYSIS_SUPERSEDED",
              disposed
                ? "Batch analysis cancelled."
                : "Superseded by a newer batch analysis request.",
            ),
          );
          return;
        }

        if ("error" in msg) {
          entry.reject(new Error(msg.error));
          return;
        }

        entry.resolve({
          questions: msg.questions,
          duplicateGroups: msg.duplicateGroups,
          counts: msg.counts,
          summary: msg.summary,
          detectedChapters: msg.detectedChapters,
          durationMs: msg.durationMs,
        });
      };

      const handleWorkerFatal = (event?: Event): void => {
        if (event && typeof event.preventDefault === "function") {
          event.preventDefault();
        }
        // Worker runtime or CSP load failure: disable worker and recover pending active request in-thread
        workerUnavailable = true;
        terminateWorker();

        const activeEntry = pending.get(latestRequestId);
        rejectPending(
          latestRequestId,
          "BATCH_ANALYSIS_SUPERSEDED",
          "Superseded by a newer batch analysis request.",
        );
        if (activeEntry) {
          void runFallback(activeEntry);
        }
      };

      instance.onerror = (event: ErrorEvent) => {
        handleWorkerFatal(event);
      };

      instance.onmessageerror = (event: MessageEvent) => {
        handleWorkerFatal(event);
      };

      worker = instance;
      return worker;
    } catch {
      workerUnavailable = true;
      terminateWorker();
      return null;
    }
  };

  const analyze = (
    request: BatchAnalysisRequest,
  ): Promise<BatchAnalysisResponse> => {
    if (disposed) {
      return Promise.reject(
        new BatchAnalysisCancelledError(
          "BATCH_ANALYSIS_CANCELLED",
          "Batch analysis runner has been disposed.",
        ),
      );
    }

    nextRequestId += 1;
    const requestId = nextRequestId;
    latestRequestId = requestId;

    // Immediately abort any earlier superseded in-flight request
    rejectPending(
      requestId,
      "BATCH_ANALYSIS_SUPERSEDED",
      "Superseded by a newer batch analysis request.",
    );

    return new Promise<BatchAnalysisResponse>((resolve, reject) => {
      const entry: PendingAnalysisEntry = {
        requestId,
        request,
        resolve,
        reject,
      };
      pending.set(requestId, entry);

      const activeWorker = ensureWorker();
      if (!activeWorker) {
        void runFallback(entry);
        return;
      }

      try {
        const message: BatchAnalysisWorkerRequest = {
          requestId,
          questions: request.questions,
          existingBank: request.existingBank,
        };
        activeWorker.postMessage(message);
      } catch {
        // Fallback seamlessly if Worker.postMessage fails (e.g. DataClone or Worker teardown)
        workerUnavailable = true;
        terminateWorker();
        void runFallback(entry);
      }
    });
  };

  const cancel = (): void => {
    // Bump latestRequestId so any in-flight worker result is ignored on arrival
    nextRequestId += 1;
    latestRequestId = nextRequestId;
    rejectPending(
      null,
      "BATCH_ANALYSIS_CANCELLED",
      "Batch analysis cancelled.",
    );
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    nextRequestId += 1;
    latestRequestId = nextRequestId;
    rejectPending(
      null,
      "BATCH_ANALYSIS_CANCELLED",
      "Batch analysis runner disposed.",
    );
    terminateWorker();
  };

  return {
    analyze,
    run: analyze,
    cancel,
    dispose,
  };
}

// --- Pure-TypeScript FIPS 180-4 SHA-256 fallback (zero node:crypto) ---

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr32(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function bytesToLowerHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

/**
 * Pure-TypeScript FIPS 180-4 SHA-256 implementation for environments without
 * `crypto.subtle` (e.g. insecure HTTP origin or stripped test runtime).
 */
export function sha256HexPure(bytes: Uint8Array): string {
  const len = bytes.byteLength;
  const paddedLen = Math.ceil((len + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[len] = 0x80;

  const view = new DataView(padded.buffer);
  const totalBits = len * 8;
  const highBits = Math.floor(totalBits / 0x100000000);
  const lowBits = totalBits >>> 0;
  view.setUint32(paddedLen - 8, highBits, false);
  view.setUint32(paddedLen - 4, lowBits, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let t = 0; t < 16; t += 1) {
      w[t] = view.getUint32(offset + t * 4, false);
    }
    for (let t = 16; t < 64; t += 1) {
      const s0 =
        rotr32(w[t - 15], 7) ^ rotr32(w[t - 15], 18) ^ (w[t - 15] >>> 3);
      const s1 =
        rotr32(w[t - 2], 17) ^ rotr32(w[t - 2], 19) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let t = 0; t < 64; t += 1) {
      const S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[t] + w[t]) | 0;
      const S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) | 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) | 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) | 0;
    }

    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
    h5 = (h5 + f) | 0;
    h6 = (h6 + g) | 0;
    h7 = (h7 + h) | 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => (word >>> 0).toString(16).padStart(8, "0"))
    .join("");
}

/**
 * Compute lowercase 64-char SHA-256 hex digest in browser or test runtimes
 * without importing `node:crypto`. Uses Web Crypto `subtle.digest` when
 * available and falls back transparently to pure-TypeScript SHA-256.
 */
export async function computeClientSha256Hex(
  bytes: Uint8Array,
): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle && typeof subtle.digest === "function") {
    try {
      const bufferInput =
        bytes.byteOffset === 0 &&
        bytes.byteLength === bytes.buffer.byteLength &&
        bytes.buffer instanceof ArrayBuffer
          ? bytes.buffer
          : bytes.slice().buffer;
      const digest = await subtle.digest("SHA-256", bufferInput);
      return bytesToLowerHex(new Uint8Array(digest));
    } catch {
      // Fall through to pure-TypeScript SHA-256 fallback
    }
  }
  return sha256HexPure(bytes);
}
