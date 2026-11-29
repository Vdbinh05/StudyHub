import { expect, test } from "@playwright/test";
import { createDesignFixture } from "../support/design-engineering-fixture";

test.describe("Unsaved study work", () => {
  test.skip(process.env.QA_DESIGN_ENGINEERING !== "1", "Uses a verified disposable account.");

  test("import and set drafts survive canceled navigation on mobile", async ({ page }) => {
    test.setTimeout(120_000);
    page.setDefaultTimeout(15_000);
    await page.setViewportSize({ width: 360, height: 844 });
    const fixture = await createDesignFixture();
    try {
      await fixture.signIn(page);
      await fixture.seed(page.request);
      await page.goto(`/sets/${fixture.choiceSetId}/import`, { waitUntil: "networkidle" });
      await page.getByRole("tab", { name: "Dán văn bản" }).click();
      const draft = page.locator("#import-raw-textarea");
      await draft.fill("Câu 1: Nội dung đang soạn\n*A. Đúng\nB. Sai");
      const breadcrumb = page.getByRole("link", { name: "Sinh học tế bào — Ôn tập chương 1", exact: true });
      await breadcrumb.click();
      const confirm = page.getByRole("alertdialog");
      await expect(confirm).toBeVisible();
      await expect(confirm.getByRole("button", { name: "Tiếp tục chỉnh sửa" })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(confirm).not.toBeVisible();
      await expect(breadcrumb).toBeFocused();
      await expect(draft).toHaveValue(/Nội dung đang soạn/);
      // Native refresh remains cancelable, preserving the exact draft.
      const nativePrompt = page.waitForEvent("dialog");
      const reload = page.reload().catch(() => null);
      const dialog = await nativePrompt;
      expect(dialog.type()).toBe("beforeunload");
      await dialog.dismiss();
      await reload;
      await expect(draft).toHaveValue(/Nội dung đang soạn/);
      await breadcrumb.click();
      await confirm.getByRole("button", { name: "Rời trang", exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/sets/${fixture.choiceSetId}$`));

      await page.goto("/sets/new", { waitUntil: "networkidle" });
      await page.locator("#set-title").fill("Bản nháp cần giữ");
      await page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link").click();
      await expect(confirm).toBeVisible();
      await confirm.getByRole("button", { name: "Tiếp tục chỉnh sửa" }).click();
      await expect(page.locator("#set-title")).toHaveValue("Bản nháp cần giữ");
      await page.getByText("Cài đặt thi mặc định", { exact: true }).click();
      await expect(page.locator("#set-duration")).toBeVisible();
      await page.locator("#set-duration").fill("30");
      await page.getByRole("button", { name: "Tạo & Chỉnh sửa thủ công", exact: true }).click();
      await expect(page).toHaveURL(/\/sets\/[0-9a-f-]+\/edit$/);
      await expect(confirm).not.toBeVisible();
    } finally {
      await fixture.cleanup();
    }
  });
});
