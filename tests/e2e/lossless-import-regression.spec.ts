import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../src/types/database";
import {
  buildSynthetic900SameGroupTxtBatch,
  SYNTHETIC_FIXTURE_NOTICE,
} from "../fixtures/lossless-import-900";

function loadDotEnvLocalIfNeeded(): void {
  const envPath = path.resolve(process.cwd(), ".env.local");
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
}

loadDotEnvLocalIfNeeded();

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const SUPABASE_SECRET_KEY =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const LIVE_DB_FIXTURE_READY = Boolean(SUPABASE_URL && SUPABASE_SECRET_KEY);

const STAGED_REAL_DATASETS_DIR =
  process.env.STUDYHUB_REAL_DATASETS_DIR ??
  "C:\\Users\\Admin\\.gemini\\antigravity\\brain\\b254e966-cfd6-4c0a-a67e-f42217736d59\\scratch\\real-datasets";
const SCREENSHOT_DIR = process.env.QA_SCREENSHOT_DIR?.trim() || "";

interface PreExistingSetSnap {
  id: string;
  owner_id: string;
  question_count: number;
  updated_at: string;
}

async function snapshotStudySets(
  admin: SupabaseClient<Database>,
  createdBeforeIso: string,
): Promise<PreExistingSetSnap[]> {
  const all: PreExistingSetSnap[] = [];
  let offset = 0;
  while (true) {
    const { data, error } = await admin
      .from("study_sets")
      .select("id, owner_id, question_count, updated_at")
      .lt("created_at", createdBeforeIso)
      .order("id", { ascending: true })
      .range(offset, offset + 999);
    if (error) throw error;
    const batch = (data ?? []) as PreExistingSetSnap[];
    all.push(...batch);
    if (batch.length < 1000) break;
    offset += 1000;
  }
  return all;
}

interface EphemeralQaSession {
  admin: SupabaseClient<Database>;
  userId: string;
  email: string;
  password: string;
  signIn: (page: Page) => Promise<void>;
  clearRateLimits: () => Promise<void>;
  cleanupAndVerifyZeroImpact: () => Promise<void>;
}

async function createEphemeralQaSession(): Promise<EphemeralQaSession> {
  const admin = createClient<Database>(SUPABASE_URL, SUPABASE_SECRET_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const cutoffIso = new Date(Date.now() - 120_000).toISOString();
  const preSnap = await snapshotStudySets(admin, cutoffIso);

  const token = randomUUID();
  const email = `qa-lossless-${token}@studyhub-ephemeral.test`;
  const password = `ShLossless!${randomUUID().slice(0, 12)}9a`;

  const created = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: {
      display_name: "QA E2E Ephemeral",
      qa_lossless_ephemeral: token,
    },
  });
  if (created.error || !created.data.user) {
    throw new Error(
      `Failed to create ephemeral E2E QA user: ${created.error?.message ?? "unknown"}`,
    );
  }
  const userId = created.data.user.id;

  const clearRateLimits = async () => {
    await admin
      .from("api_rate_limits")
      .delete()
      .like("bucket_key", `%user:${userId}`);
  };

  return {
    admin,
    userId,
    email,
    password,
    clearRateLimits,
    signIn: async (page: Page) => {
      await page.goto("/login", { waitUntil: "networkidle" });
      await page.locator("#login-email").fill(email);
      await page.locator("#login-password").fill(password);
      await page.getByRole("button", { name: /^đăng nhập$|^sign in$/i }).click();
      await page.waitForURL("**/dashboard", { timeout: 45_000 });
      await expect(page.getByRole("main")).toHaveCount(1);
    },
    cleanupAndVerifyZeroImpact: async () => {
      try {
        const existing = await admin.auth.admin.getUserById(userId);
        if (
          existing.error ||
          existing.data.user?.email !== email ||
          existing.data.user?.user_metadata?.qa_lossless_ephemeral !== token
        ) {
          throw new Error("Refused cleanup: ephemeral E2E user identity mismatch.");
        }

        const { data: mediaRows } = await admin
          .from("media_assets")
          .select("id, storage_bucket, storage_path")
          .eq("owner_id", userId);
        const mediaPaths = (mediaRows ?? [])
          .filter((m) => m.storage_bucket === "study-media" && m.storage_path)
          .map((m) => m.storage_path);
        if (mediaPaths.length > 0) {
          await admin.storage.from("study-media").remove(mediaPaths).catch(() => null);
        }
        const mediaIds = (mediaRows ?? []).map((m) => m.id);
        if (mediaIds.length > 0) {
          await admin
            .from("content_media_relations")
            .delete()
            .in("media_id", mediaIds);
        }

        await admin.from("exam_attempts").delete().eq("user_id", userId);
        await admin.from("user_question_progress").delete().eq("user_id", userId);
        await admin.from("study_sets").delete().eq("owner_id", userId);
        await admin.from("media_assets").delete().eq("owner_id", userId);
        await admin.from("import_jobs").delete().eq("user_id", userId);
        await admin.from("tags").delete().eq("owner_id", userId);
        await clearRateLimits();
      } finally {
        await admin.auth.admin.deleteUser(userId);
      }

      const { count: leftoverSets } = await admin
        .from("study_sets")
        .select("id", { count: "exact", head: true })
        .eq("owner_id", userId);
      expect(leftoverSets).toBe(0);

      const postSnap = await snapshotStudySets(admin, cutoffIso);
      expect(postSnap).toEqual(preSnap);
    },
  };
}

async function assertNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    metrics.scrollWidth,
    `${label}: horizontal overflow ${metrics.scrollWidth} > ${metrics.clientWidth}`,
  ).toBeLessThanOrEqual(metrics.clientWidth + 1);
}

async function maybeSaveFullPageScreenshot(
  page: Page,
  fileName: string,
): Promise<void> {
  if (!SCREENSHOT_DIR) return;
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({
    path: path.join(SCREENSHOT_DIR, fileName),
    fullPage: true,
  });
}

async function createDisposableStudySetViaUi(
  page: Page,
  title: string,
): Promise<string> {
  await page.goto("/sets/new", { waitUntil: "networkidle" });
  await page.locator("#set-title").fill(title);
  await page
    .getByRole("button", { name: /tạo & nhập câu hỏi|create & bulk import/i })
    .click();
  await page.waitForURL(/\/sets\/([0-9a-f-]+)\/import/, { timeout: 35_000 });
  const setId = /\/sets\/([0-9a-f-]+)\/import/.exec(page.url())?.[1] ?? "";
  expect(setId).toBeTruthy();
  return setId;
}

test.describe(
  "Lossless Import UI & Live PostgreSQL Regression (Light/Dark, VI/EN, Desktop 1440px & Mobile 390px/360px)",
  () => {
    // Run sequentially so pre-existing study_sets snapshots don't see concurrent ephemeral sets from sibling tests
    test.describe.configure({ mode: "serial" });

    test.skip(
      !LIVE_DB_FIXTURE_READY,
      "Requires NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SECRET_KEY for isolated ephemeral QA verification.",
    );

    test("Desktop 1440x900 Light VI: .md 900Q upload, Step 2 Duplicate Choice Panel (0 exact vs 66 similar), manual skip 2/900 -> 898 DB rows, Step 3 Unimported List + Retry (#1) & Inline Edit (#2) -> 900/900 DB rows", async ({
      page,
    }) => {
      test.setTimeout(240_000);
      expect(SYNTHETIC_FIXTURE_NOTICE).toBeTruthy();

      const pageErrors: string[] = [];
      page.on("pageerror", (err) => pageErrors.push(err.message));

      const qa = await createEphemeralQaSession();
      try {
        await page.setViewportSize({ width: 1440, height: 900 });
        await qa.signIn(page);

        const setId = await createDisposableStudySetViaUi(
          page,
          `QA E2E METEOROLOGY 900 MD ${Date.now()}`,
        );

        const metMdPath = path.join(
          STAGED_REAL_DATASETS_DIR,
          "METEOROLOGY_900_StudyHub.md",
        );
        const uploadPayload = fs.existsSync(metMdPath)
          ? [
              {
                name: "METEOROLOGY_900_StudyHub.md",
                mimeType: "text/markdown",
                buffer: fs.readFileSync(metMdPath),
              },
            ]
          : buildSynthetic900SameGroupTxtBatch().files.map((f) => ({
              name: f.fileName.replace(/\.txt$/, ".md"),
              mimeType: "text/markdown",
              buffer: Buffer.from(f.content, "utf8"),
            }));

        await page.locator("#import-file-input").setInputFiles(uploadPayload);
        await page
          .getByRole("button", { name: /Phân tích.*Tiếp tục|Analyze.*Continue/i })
          .click();

        const reviewCategories = page.locator("#review-categories");
        await expect(reviewCategories).toBeVisible({ timeout: 60_000 });
        await assertNoHorizontalOverflow(page, "step2-900-light-vi-desktop-1440");

        // Verify Step 2 Prominent Duplicate Choice Panel outside <details>
        const dupPanel = page.getByTestId("step2-duplicate-choice-panel");
        await expect(dupPanel).toBeVisible();
        await expect(dupPanel).toContainText("Câu trùng hoàn toàn");
        await expect(dupPanel).toContainText("Câu có nội dung tương tự");

        const keepAllRadio = dupPanel.getByRole("radio", {
          name: /Giữ tất cả câu hỏi — mặc định/i,
        });
        const skipDupRadio = dupPanel.getByRole("radio", {
          name: /Bỏ qua câu trùng lặp/i,
        });
        const reviewEachRadio = dupPanel.getByRole("radio", {
          name: /Xem xét và quyết định từng câu/i,
        });
        await expect(keepAllRadio).toHaveAttribute("aria-checked", "true");
        await expect(skipDupRadio).toBeVisible();
        await expect(reviewEachRadio).toBeVisible();

        if (fs.existsSync(metMdPath)) {
          await expect(dupPanel).toContainText("0 câu");
          await expect(dupPanel).toContainText("66 câu");
          // Switching to "Skip duplicate questions" on METEOROLOGY still keeps 900/900 because 0 are exact duplicates!
          await skipDupRadio.click();
          await expect(dupPanel).toContainText("900 / 900");
          await keepAllRadio.click();
        }

        await maybeSaveFullPageScreenshot(
          page,
          "step2_meteorology_900_light_vi_desktop.png",
        );

        // Scenario 8 in UI: Explicitly skip 2 questions (#1 and #2) in the 900Q set
        const skipItemButtons = page.getByRole("button", { name: /^Bỏ qua$/i });
        await skipItemButtons.nth(0).click();
        await skipItemButtons.nth(0).click();

        await expect(dupPanel).toContainText("898 / 900");
        const import898Btn = page
          .getByRole("button", { name: /Nhập\s+898\s+câu hỏi/i })
          .first();
        await expect(import898Btn).toBeEnabled();
        await qa.clearRateLimits();
        await import898Btn.click();

        // Step 3 Result: verify 4-bucket accounting (900 = 898 + 0 + 2 + 0) & Unimported list
        await expect(page.getByTestId("bucket-total-source")).toContainText("900", {
          timeout: 90_000,
        });
        await expect(page.getByTestId("bucket-added-success")).toContainText("898");
        await expect(page.getByTestId("bucket-user-skipped")).toContainText("2");
        await expect(page.getByTestId("bucket-failed")).toContainText("0");
        await expect(page.getByTestId("bucket-set-total")).toContainText("898");

        const unimportedList = page.getByTestId("unimported-questions-list");
        await expect(unimportedList).toBeVisible();
        await expect(unimportedList).toContainText("Câu #1");
        await expect(unimportedList).toContainText("Câu #2");
        await expect(
          unimportedList.getByRole("button", { name: /^Sửa$/i }),
        ).toHaveCount(2);
        await expect(
          unimportedList.getByRole("button", { name: /^Nhập lại$/i }),
        ).toHaveCount(2);
        await assertNoHorizontalOverflow(page, "step3-898-light-vi-desktop-1440");

        await maybeSaveFullPageScreenshot(
          page,
          "step3_skipped_2_of_900_light_vi_desktop.png",
        );

        // Verify actual persisted PostgreSQL row count = 898
        const { count: dbCount898 } = await qa.admin
          .from("questions")
          .select("id", { count: "exact", head: true })
          .eq("study_set_id", setId);
        expect(dbCount898).toBe(898);

        // Click "Nhập lại" on Câu #1 -> imports ONLY #1 -> 899 in PostgreSQL!
        await qa.clearRateLimits();
        await unimportedList
          .getByRole("button", { name: /^Nhập lại$/i })
          .first()
          .click();

        await expect(page.getByTestId("bucket-added-success")).toContainText("899", {
          timeout: 45_000,
        });
        await expect(page.getByTestId("bucket-user-skipped")).toContainText("1");
        const { count: dbCount899 } = await qa.admin
          .from("questions")
          .select("id", { count: "exact", head: true })
          .eq("study_set_id", setId);
        expect(dbCount899).toBe(899);

        // Click "Sửa" on remaining Câu #2 -> jumps to Step 2 focused on #2 -> restore/import remaining 1 -> 900/900!
        await unimportedList
          .getByRole("button", { name: /^Sửa$/i })
          .first()
          .click();
        await expect(
          page.getByRole("heading", { name: /Xem trước & Xác nhận nhập/i }),
        ).toBeVisible({ timeout: 20_000 });
        const importRemaining1Btn = page
          .getByRole("button", { name: /Nhập\s+1\s+câu hỏi/i })
          .first();
        await expect(importRemaining1Btn).toBeEnabled();
        await qa.clearRateLimits();
        await importRemaining1Btn.click();

        await expect(page.getByTestId("bucket-added-success")).toContainText("900", {
          timeout: 45_000,
        });
        await expect(page.getByTestId("bucket-set-total")).toContainText("900");
        const { count: dbCount900 } = await qa.admin
          .from("questions")
          .select("id", { count: "exact", head: true })
          .eq("study_set_id", setId);
        expect(dbCount900).toBe(900);

        expect(pageErrors).toEqual([]);
      } finally {
        await qa.cleanupAndVerifyZeroImpact();
      }
    });

    test("Dark Mode + English + Mobile (390x844 & 360x800) & Desktop (1440x900): AIRLAW 500Q duplicate choice UX + Scenario 9 single-question DB failure honest warning banner & single-item Retry", async ({
      page,
    }) => {
      test.setTimeout(240_000);

      const pageErrors: string[] = [];
      page.on("pageerror", (err) => pageErrors.push(err.message));

      const qa = await createEphemeralQaSession();
      try {
        await page.setViewportSize({ width: 390, height: 844 });
        await qa.signIn(page);

        // Switch to Dark Mode + English and verify HTML attributes
        const prefRes = await page.request.patch("/api/preferences", {
          data: { theme: "dark", language: "en" },
        });
        expect(prefRes.ok()).toBe(true);

        const airSetId = await createDisposableStudySetViaUi(
          page,
          `QA E2E AIRLAW Dark EN ${Date.now()}`,
        );
        await expect(page.locator("html")).toHaveAttribute("lang", "en");
        await expect(page.locator("html")).toHaveClass(/dark/);
        await assertNoHorizontalOverflow(page, "step1-dark-en-mobile-390");

        const airTxtPath = path.join(
          STAGED_REAL_DATASETS_DIR,
          "AIRLAW_500_StudyHub.txt",
        );
        const airBuffer = fs.existsSync(airTxtPath)
          ? fs.readFileSync(airTxtPath)
          : Buffer.from(
              Array.from({ length: 50 }, (_, i) =>
                [
                  `${i + 1}. ${i === 10 ? "Repeated question #1?" : i === 0 ? "Repeated question #1?" : `Unique Air Law question #${i + 1}?`}`,
                  "*A. Correct choice",
                  "B. Choice B",
                  "C. Choice C",
                  "D. Choice D",
                  "",
                ].join("\n"),
              ).join("\n"),
              "utf8",
            );

        await qa.clearRateLimits();
        await page.locator("#import-file-input").setInputFiles([
          {
            name: "AIRLAW_500_StudyHub.txt",
            mimeType: "text/plain",
            buffer: airBuffer,
          },
        ]);
        await page
          .getByRole("button", { name: /Analyze.*Continue/i })
          .click();

        const dupPanel = page.getByTestId("step2-duplicate-choice-panel");
        await expect(dupPanel).toBeVisible({ timeout: 60_000 });
        await expect(dupPanel).toContainText("Exact duplicates");
        await expect(dupPanel).toContainText("Similar content questions");
        await assertNoHorizontalOverflow(page, "step2-airlaw-dark-en-mobile-390");

        await maybeSaveFullPageScreenshot(
          page,
          "step2_airlaw_500_dark_en_mobile_390.png",
        );

        // Check smallest mobile viewport 360x800 zero horizontal overflow + keyboard Tab
        await page.setViewportSize({ width: 360, height: 800 });
        await assertNoHorizontalOverflow(page, "step2-airlaw-dark-en-mobile-360");
        await page.keyboard.press("Tab");
        const focusedTag = await page.evaluate(
          () => document.activeElement?.tagName ?? "",
        );
        expect(["A", "BUTTON", "INPUT", "SUMMARY", "TEXTAREA"]).toContain(
          focusedTag,
        );
        await maybeSaveFullPageScreenshot(
          page,
          "step2_airlaw_500_dark_en_mobile_360.png",
        );

        // User explicitly opts into "Skip duplicate questions" -> verify exact skipped items in Step 3
        await page.setViewportSize({ width: 390, height: 844 });
        await dupPanel
          .getByRole("radio", { name: /Skip duplicate questions/i })
          .click();

        const expectedKeepCount = fs.existsSync(airTxtPath) ? 493 : 49;
        const expectedSkipCount = fs.existsSync(airTxtPath) ? 7 : 1;

        await qa.clearRateLimits();
        await page
          .getByRole("button", {
            name: new RegExp(
              `Import\\s+${expectedKeepCount}\\s+Question(?:\\(s\\)|s)?`,
              "i",
            ),
          })
          .first()
          .click();

        await expect(page.getByTestId("bucket-added-success")).toContainText(
          String(expectedKeepCount),
          { timeout: 60_000 },
        );
        await expect(page.getByTestId("bucket-user-skipped")).toContainText(
          String(expectedSkipCount),
        );
        const unimportedAir = page.getByTestId("unimported-questions-list");
        await expect(unimportedAir).toBeVisible();
        if (fs.existsSync(airTxtPath)) {
          await expect(unimportedAir).toContainText("Question #85");
          await expect(unimportedAir).toContainText("Duplicate of Question #52");
        }
        await assertNoHorizontalOverflow(page, "step3-airlaw-dark-en-mobile-390");
        await maybeSaveFullPageScreenshot(
          page,
          "step3_airlaw_unimported_7_dark_en_mobile_390.png",
        );

        await page.setViewportSize({ width: 360, height: 800 });
        await assertNoHorizontalOverflow(page, "step3-airlaw-dark-en-mobile-360");

        const { count: airDbCount } = await qa.admin
          .from("questions")
          .select("id", { count: "exact", head: true })
          .eq("study_set_id", airSetId);
        expect(airDbCount).toBe(expectedKeepCount);

        // ===================================================================
        // Scenario 9 in Browser UI (Desktop 1440x900 Dark EN):
        // Single-question DB write failure (#3) -> NO complete-success banner,
        // shows Question #3 + error reason, and Retry Import sends ONLY #3!
        // ===================================================================
        await page.setViewportSize({ width: 1440, height: 900 });
        const failSetId = await createDisposableStudySetViaUi(
          page,
          `QA E2E Single Item DB Failure ${Date.now()}`,
        );

        const delayedPassageId = randomUUID();
        let injectedDbFkOnce = false;
        const commitRequestSizes: number[] = [];

        await page.route("**/api/import/commit", async (route) => {
          if (route.request().method() !== "POST") {
            await route.continue();
            return;
          }
          const bodyObj = JSON.parse(route.request().postData() ?? "{}") as {
            questions?: Array<Record<string, unknown>>;
          };
          const qs = bodyObj.questions ?? [];
          commitRequestSizes.push(qs.length);

          // On the initial 5-question commit, inject a non-existent passageId on Question #3
          // so PostgreSQL itself rejects Question #3 with a real 23503 FK error while saving #1,#2,#4,#5!
          if (!injectedDbFkOnce && qs.length === 5) {
            injectedDbFkOnce = true;
            bodyObj.questions = qs.map((q, idx) =>
              idx === 2 ? { ...q, passageId: delayedPassageId } : q,
            );
            await route.continue({
              postData: JSON.stringify(bodyObj),
            });
            return;
          }
          await route.continue();
        });

        await page.getByRole("tab", { name: /Paste Text/i }).click();
        await page.locator("#import-raw-textarea").fill(
          [
            "1. Aviation Weather Question One?",
            "*A. Option A1",
            "B. Option B1",
            "",
            "2. Aviation Weather Question Two?",
            "*A. Option A2",
            "B. Option B2",
            "",
            "3. Aviation Weather Question Three (transient DB write error)?",
            "*A. Option A3",
            "B. Option B3",
            "",
            "4. Aviation Weather Question Four?",
            "*A. Option A4",
            "B. Option B4",
            "",
            "5. Aviation Weather Question Five?",
            "*A. Option A5",
            "B. Option B5",
          ].join("\n"),
        );

        await qa.clearRateLimits();
        await page.getByRole("button", { name: /Analyze & Continue/i }).click();
        await expect(
          page
            .getByRole("button", {
              name: /Import\s+5\s+Question(?:\(s\)|s)?/i,
            })
            .first(),
        ).toBeVisible({ timeout: 30_000 });

        await qa.clearRateLimits();
        await page
          .getByRole("button", {
            name: /Import\s+5\s+Question(?:\(s\)|s)?/i,
          })
          .first()
          .click();

        // Step 3 MUST NOT show complete-success banner when 1 question failed!
        await expect(page.getByTestId("bucket-added-success")).toContainText("4", {
          timeout: 45_000,
        });
        await expect(page.getByTestId("bucket-failed")).toContainText("1");
        await expect(
          page.getByText(/Import completed & reconciled!/i),
        ).toHaveCount(0);

        const failedList = page.getByTestId("unimported-questions-list");
        await expect(failedList).toBeVisible();
        await expect(failedList).toContainText("Question #3");
        await expect(failedList).toContainText(
          "Aviation Weather Question Three (transient DB write error)?",
        );
        await expect(failedList).toContainText(/Database|error|failed/i);
        await assertNoHorizontalOverflow(page, "step3-partial-fail-dark-en-1440");

        await maybeSaveFullPageScreenshot(
          page,
          "step3_partial_db_failure_q3_dark_en_desktop.png",
        );

        // Verify PostgreSQL currently has exactly 4 rows
        const { count: dbBeforeRetry } = await qa.admin
          .from("questions")
          .select("id", { count: "exact", head: true })
          .eq("study_set_id", failSetId);
        expect(dbBeforeRetry).toBe(4);

        // Click "Retry Import" on Question #3 -> sends ONLY 1 question & reaches 5/5 in PostgreSQL!
        await qa.clearRateLimits();
        await failedList
          .getByRole("button", { name: /^Retry Import$/i })
          .first()
          .click();

        await expect(
          page.getByText(/Import completed & reconciled!/i),
        ).toBeVisible({ timeout: 45_000 });
        await expect(page.getByTestId("bucket-added-success")).toContainText("5");
        await expect(page.getByTestId("bucket-failed")).toContainText("0");
        expect(commitRequestSizes).toEqual([5, 1]);

        const { count: dbAfterRetry } = await qa.admin
          .from("questions")
          .select("id", { count: "exact", head: true })
          .eq("study_set_id", failSetId);
        expect(dbAfterRetry).toBe(5);

        await page.unroute("**/api/import/commit");
        await page.request.patch("/api/preferences", {
          data: { theme: "light", language: "vi" },
        });
        expect(pageErrors).toEqual([]);
      } finally {
        await qa.cleanupAndVerifyZeroImpact();
      }
    });
  },
);
