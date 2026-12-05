import { expect, test } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { createDesignFixture } from "../support/design-engineering-fixture";

const evidenceDir = process.env.QA_EVIDENCE_DIR || "test-results/import-worker";

test("production import worker returns its analysis and saves the parsed questions", async ({ page }) => {
  test.skip(process.env.QA_DESIGN_ENGINEERING !== "1", "Uses a verified disposable account.");
  test.setTimeout(90_000);
  page.setDefaultTimeout(15_000);
  const fixture = await createDesignFixture();
  try {
    await fixture.signIn(page);
    await fixture.seed(page.request);
    await page.goto(`/sets/${fixture.choiceSetId}/import`, { waitUntil: "networkidle" });
    await page.getByRole("tab", { name: "Dán văn bản" }).click();
    await page.locator("#import-raw-textarea").fill("Câu 1: Kiểm tra worker số một?\n*A. Đúng\nB. Sai\n\nCâu 2: Kiểm tra worker số hai?\n*A. Đúng\nB. Sai");
    const parsed = page.waitForResponse((response) => response.url().endsWith("/api/import/parse") && response.request().method() === "POST");
    await page.getByRole("button", { name: /Phân tích & Tiếp tục/ }).click();
    expect((await parsed).status()).toBe(200);
    const commit = page.getByRole("button", { name: /^Nhập 2 câu hỏi$/ }).first();
    // A healthy worker must answer, rather than leaving the UI analyzing forever.
    await expect(commit).toBeVisible({ timeout: 15_000 });
    expect(page.workers().length).toBeGreaterThan(0);
    await fs.mkdir(evidenceDir, { recursive: true });
    await page.screenshot({ path: path.join(evidenceDir, "import-worker-preview.png"), animations: "disabled" });
    await commit.click();
    await expect(page.getByRole("heading", { name: /^(Hoàn tất nhập câu hỏi|Import Complete)$/ })).toBeVisible({ timeout: 30_000 });
    const saved = await page.request.get(`/api/sets/${fixture.choiceSetId}/questions?pageSize=100`);
    expect(saved.ok()).toBe(true);
    expect((await saved.json()).data).toHaveLength(10);
    await page.screenshot({ path: path.join(evidenceDir, "import-worker-saved.png"), animations: "disabled" });
  } finally {
    await fixture.cleanup();
  }
});

test("a failed file parse can be retried without selecting or losing the file", async ({ page }) => {
  test.skip(process.env.QA_DESIGN_ENGINEERING !== "1", "Uses a verified disposable account.");
  test.setTimeout(90_000);
  page.setDefaultTimeout(15_000);
  const fixture = await createDesignFixture();
  let calls = 0;
  try {
    await fixture.signIn(page);
    await fixture.seed(page.request);
    await page.goto(`/sets/${fixture.choiceSetId}/import`, { waitUntil: "networkidle" });
    await page.route("**/api/import/parse", async (route) => {
      calls += 1;
      if (calls === 1) {
        await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "TEMPORARILY_UNAVAILABLE", message: "Temporary QA network failure" } }) });
      } else await route.continue();
    });
    await page.locator("#import-file-input").setInputFiles({
      name: "retry.txt", mimeType: "text/plain",
      buffer: Buffer.from("Câu 1: Tệp cần thử lại?\n*A. Đúng\nB. Sai"),
    });
    await page.getByRole("button", { name: /Phân tích 1 tệp/ }).click();
    await page.getByRole("button", { name: "Thử lại tệp retry.txt", exact: true }).click();
    await expect.poll(() => calls).toBe(2);
    await expect(page.getByRole("group", { name: /Bảng phân loại và lọc thông minh/ })).toBeVisible();
    await page.getByRole("button", { name: /^Nhập 1 câu hỏi$/ }).first().click();
    await expect(page.getByRole("heading", { name: /^(Hoàn tất nhập câu hỏi|Import Complete)$/ })).toBeVisible({ timeout: 30_000 });
    const saved = await page.request.get(`/api/sets/${fixture.choiceSetId}/questions?pageSize=100`);
    expect((await saved.json()).data).toHaveLength(9);
  } finally {
    await page.unrouteAll({ behavior: "wait" });
    await fixture.cleanup();
  }
});
