import fs from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { buildDocxFixture, type DocxBodyItem } from "../fixtures/fixture-builders";
import { createDesignFixture } from "../support/design-engineering-fixture";

// The same fixture and viewport are used on both builds for visual comparisons.
test("mobile question editing and multimedia duplicate review", async ({ page }) => {
  const phase = process.env.QA_AUTHORING_PHASE;
  test.skip(phase !== "before" && phase !== "after", "Uses a disposable live account.");
  test.setTimeout(150_000);
  page.setDefaultTimeout(15_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  const output = path.join(process.env.QA_AUTHORING_EVIDENCE_DIR || "docs/audit/product-redesign", phase!);
  await fs.mkdir(output, { recursive: true });
  const capture = async (name: string) => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: path.join(output, `${name}.png`), animations: "disabled" });
  };
  const fixture = await createDesignFixture();
  const staged = new Set<string>();
  try {
    await fixture.signIn(page);
    await fixture.seed(page.request);
    await page.goto(`/sets/${fixture.choiceSetId}/edit`, { waitUntil: "networkidle" });
    const editFirst = page.getByRole("button", { name: "Chỉnh sửa câu #1", exact: true });
    await expect(editFirst).toBeVisible();
    await capture("question-index-390-vi");
    if (phase === "after") {
      await expect(page.getByRole("tab", { name: "Cài đặt", exact: true })).toBeInViewport({ ratio: 1 });
      const filters = page.getByRole("button", { name: "Bộ lọc", exact: true });
      await filters.click();
      await expect(page.getByRole("combobox", { name: "Lọc theo độ khó" })).toBeVisible();
      await filters.click();
      await expect(page.getByRole("combobox", { name: "Lọc theo độ khó" })).toBeHidden();
    }
    await editFirst.click();
    const prompt = page.locator("#uq-prompt");
    await expect(prompt).toHaveValue(/ATP/);
    await capture("question-compose-390-vi");
    const revised = "Bào quan nào tạo ra phần lớn ATP trong tế bào?";
    await prompt.fill(revised);
    await page.getByRole("button", { name: "Lưu thay đổi", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const questions = await page.request.get(`/api/sets/${fixture.choiceSetId}/questions?pageSize=20`);
    expect((await questions.json()).data).toContainEqual(expect.objectContaining({ prompt: revised }));

    const png = await cellDiagram(page);
    const rows: DocxBodyItem[] = [];
    for (const n of [1, 2]) {
      rows.push(
        { type: "p", para: { runs: [{ text: `Câu ${n}: Cấu trúc được đánh dấu trong hình là gì?`, imageRId: "rId1" }] } },
        { type: "p", para: { runs: [{ text: "*A. Nhân tế bào" }] } },
        { type: "p", para: { runs: [{ text: "B. Màng sinh chất" }] } },
      );
    }
    const doc = await buildDocxFixture({ body: rows, media: [{ rId: "rId1", fileName: "te-bao.png", bytes: png }] });
    await page.goto(`/sets/${fixture.choiceSetId}/import`, { waitUntil: "networkidle" });
    if (phase === "after") {
      await expect(page.getByRole("progressbar", { name: "Tiến trình nhập dữ liệu" })).toBeVisible();
      await expect(page.locator("#import-file-input")).toHaveAccessibleName("Chọn tệp câu hỏi");
    }
    await page.locator("#import-file-input").setInputFiles({ name: "Cau-truc-te-bao.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: Buffer.from(doc) });
    const parsing = page.waitForResponse((r) => r.url().endsWith("/api/import/parse") && r.request().method() === "POST");
    await page.getByRole("button", { name: /Phân tích 1 tệp/ }).click();
    const response = await parsing;
    expect(response.ok()).toBe(true);
    JSON.stringify(await response.json(), (key, value) => {
      if (key === "tempStoragePath" && typeof value === "string" && value.startsWith(`${fixture.userId}/`)) staged.add(value);
      return value;
    });
    const group = page.getByRole("group", { name: /Bảng phân loại và lọc thông minh/ });
    await expect(group).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    await group.scrollIntoViewIfNeeded();
    await capture("multimedia-review-1440-vi");
    await page.setViewportSize({ width: 390, height: 844 });
    await group.getByRole("button", { name: /Trùng lặp/ }).click();
    const compare = page.getByRole("button", { name: /So sánh nhóm/ }).first();
    await compare.click();
    const collapse = page.getByRole("button", { name: "Thu gọn so sánh", exact: true });
    await expect(collapse).toHaveAttribute("aria-expanded", "true");
    await collapse.click();
    await group.getByRole("button", { name: /Tất cả câu hỏi/ }).click();
    await group.getByRole("button", { name: /Có hình ảnh/ }).click();
    await page.getByRole("button", { name: "Sửa", exact: true }).first().click();
    const replace = page.getByRole("button", { name: /Thay thế ảnh/ }).first();
    await replace.scrollIntoViewIfNeeded();
    await expect(replace).toBeVisible();
    if (phase === "after") {
      expect(await replace.evaluate((button) => {
        const card = button.closest("[data-index]")!.getBoundingClientRect();
        return card.right <= window.innerWidth && card.left >= 0;
      }), "The full image review row fits the mobile viewport").toBe(true);
    }
    await capture("import-image-editor-390-vi");
    const zoom = page.getByRole("button", { name: /Phóng to ảnh/ }).first();
    await zoom.click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const slot = page.getByRole("combobox", { name: "Gán vị trí ảnh", exact: true }).first();
    await slot.selectOption("explanation");
    await expect(slot).toHaveValue("explanation");
  } finally {
    try {
      if (staged.size) {
        const cleaned = await page.request.post("/api/import/cleanup-temp", { data: { paths: Array.from(staged) } });
        expect(cleaned.ok()).toBe(true);
      }
    } finally {
      await fixture.cleanup();
    }
  }
});

async function cellDiagram(page: Page): Promise<Buffer> {
  const data = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 200;
    canvas.height = 110;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#f8fafc";
    context.fillRect(0, 0, 200, 110);
    context.strokeStyle = "#324f91";
    context.lineWidth = 3;
    context.fillStyle = "#dce9fa";
    context.beginPath();
    context.ellipse(85, 55, 69, 38, -0.08, 0, 2 * Math.PI);
    context.fill();
    context.stroke();
    context.fillStyle = "#5275b8";
    context.beginPath();
    context.ellipse(77, 57, 17, 13, 0, 0, 2 * Math.PI);
    context.fill();
    context.beginPath();
    context.moveTo(83, 54);
    context.lineTo(162, 16);
    context.stroke();
    context.font = "bold 17px sans-serif";
    context.fillText("?", 170, 20);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  return Buffer.from(data, "base64");
}
