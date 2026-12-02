// @vitest-environment node

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST as sync } from "@/app/api/sync/events/route";

const { requireAuth, enforceDistributedRateLimit, rpcSyncOfflineLearningEvents } = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  enforceDistributedRateLimit: vi.fn(),
  rpcSyncOfflineLearningEvents: vi.fn(),
}));

vi.mock("@/lib/security/authz", () => ({ requireAuth }));
vi.mock("@/lib/security/rate-limit", () => ({
  enforceDistributedRateLimit,
  RATE_LIMITS: { SYNC_EVENTS: { id: "sync_events", limit: 60, windowMs: 60_000 } },
}));
vi.mock("@/lib/supabase/rpc", () => ({ rpcSyncOfflineLearningEvents }));

const offlineUserId = "6904046d-9116-4431-8390-18db93d275da";
const liveUserId = "76067b6c-701a-44aa-b0b5-8dffb3bdd293";
const event = {
  event_id: "fded047c-9746-48de-a820-9723d668fb5e",
  client_timestamp: "2026-12-01T12:00:00.000Z",
  event_type: "answer",
  study_set_id: "ba71751d-51fa-480f-aedc-c38b3ebfba92",
  question_id: "2097d569-72ff-4123-88e3-ee8cf54f904f",
  payload: { is_correct: true, mode: "practice" },
};

function queueRequest(userId?: string) {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (userId !== undefined) headers.set("X-StudyHub-Sync-User", userId);
  return new NextRequest("https://studyhub.invalid/api/sync/events", {
    method: "POST",
    headers,
    body: JSON.stringify({ events: [event] }),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  requireAuth.mockResolvedValue({ supabase: {}, user: { id: liveUserId } });
  enforceDistributedRateLimit.mockResolvedValue(null);
  rpcSyncOfflineLearningEvents.mockResolvedValue({
    data: { results: [{ event_id: event.event_id, status: "applied" }] },
    error: null,
  });
});

describe("Request account binding for offline sync", () => {
  it.each([
    ["a stale tab still holding the previous account's queue", offlineUserId],
    ["an invalid account identifier", "invalid"],
    ["a legacy client missing the request account", undefined],
  ])("does not process %s under the live cookie account", async (_case, expectedUserId) => {
    const response = await sync(queueRequest(expectedUserId));
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: { code: "UNAUTHORIZED" } });
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect(requireAuth).toHaveBeenCalledTimes(1);
    expect(enforceDistributedRateLimit).not.toHaveBeenCalled();
    expect(rpcSyncOfflineLearningEvents).not.toHaveBeenCalled();
  });

  it("runs the existing authenticated RPC only when the queue account equals the cookie account", async () => {
    const response = await sync(queueRequest(liveUserId));
    expect(response.status).toBe(200);
    expect(rpcSyncOfflineLearningEvents).toHaveBeenCalledExactlyOnceWith({}, [
      expect.objectContaining({ event_id: event.event_id, question_id: event.question_id }),
    ]);
    expect(await response.json()).toMatchObject({
      data: { results: [{ event_id: event.event_id, status: "applied" }] },
    });
  });
});
