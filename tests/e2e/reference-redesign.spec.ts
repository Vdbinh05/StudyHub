import { expect, test } from "@playwright/test";
import { createDesignFixture, type DesignFixture } from "../support/design-engineering-fixture";

const enabled = process.env.QA_DESIGN_ENGINEERING === "1";

test.describe("reference-driven redesign interaction contracts", () => {
  test.describe.configure({ mode: "serial" });
  test.skip(!enabled, "Opt in with QA_DESIGN_ENGINEERING=1; uses one disposable account.");
  let fixture: DesignFixture;
  let storageState: Awaited<ReturnType<import("@playwright/test").BrowserContext["storageState"]>>;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(120_000);
    fixture = await createDesignFixture();
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await fixture.signIn(page);
      await fixture.seed(page.request);
      storageState = await context.storageState();
    } finally { await context.close(); }
  });

  test.afterAll(async () => { if (fixture) await fixture.cleanup(); });

  test("flashcard flip and navigation follow rapid keyboard intent without animation locks", async ({ browser }) => {
    const context = await browser.newContext({ storageState, viewport: { width: 390, height: 844 } });
    try {
      const page = await context.newPage();
      await page.goto(`/sets/${fixture.flashcardSetId}/flashcards`, { waitUntil: "networkidle" });
      await expect(page.getByText("Review", { exact: true })).toBeVisible();
      await page.keyboard.press("Space");
      await expect(page.locator("[data-flashcard]")).toHaveAttribute("data-side", "back");
      await expect(page.getByRole("button", { name: /Tiếp theo/ })).toBeEnabled();
      for (let i = 0; i < 4; i += 1) await page.keyboard.press("ArrowRight");
      await expect(page.getByText("Explain", { exact: true })).toBeVisible();
      await page.keyboard.press("Space");
      await page.keyboard.press("Space");
      await page.keyboard.press("ArrowLeft");
      await expect(page.getByText("Understand", { exact: true })).toBeVisible();
      // Exactly one semantic/content face is mounted, avoiding mirrored or duplicated media.
      await expect(page.locator("[data-flashcard-surface]")).toHaveCount(1);
      await expect(page.getByText("Hiểu", { exact: true })).toHaveCount(0);
      const flip = page.locator("[data-flashcard]").getByRole("button", { name: /Lật|Flip/ });
      await flip.focus();
      await page.keyboard.press("Space");
      await expect(page.locator("[data-flashcard]")).toHaveAttribute("data-side", "back");
      await expect(flip).toBeFocused();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    } finally { await context.close(); }
  });

  test("revealing an answer leaves every recall rating neutral until the learner acts", async ({ browser }) => {
    const context = await browser.newContext({ storageState, viewport: { width: 1440, height: 900 } });
    try {
      const page = await context.newPage();
      await page.goto(`/sets/${fixture.flashcardSetId}/flashcards?fresh=1`, { waitUntil: "networkidle" });
      const ratings = page.getByRole("group", { name: /Tự đánh giá thẻ|Rate your recall/ });
      await expect(ratings.getByRole("button")).toHaveCount(4);
      await page.keyboard.press("Space");
      await expect(page.locator("[data-flashcard]")).toHaveAttribute("data-side", "back");
      await expect.poll(async () => ratings.getByRole("button").evaluateAll((buttons) =>
        new Set(buttons.map((button) => getComputedStyle(button).backgroundColor)).size,
      )).toBe(1);
      await ratings.getByRole("button", { name: /Tốt|Good/ }).click();
      await expect(page.getByText("Recall", { exact: true })).toBeVisible();
      await page.locator("[data-flashcard-surface]").click();
      await page.mouse.move(0, 0);
      await expect.poll(async () => ratings.getByRole("button").evaluateAll((buttons) =>
        new Set(buttons.map((button) => getComputedStyle(button).backgroundColor)).size,
      )).toBe(1);
    } finally { await context.close(); }
  });

  test("recall hover eases in and out while repeated flips stay interruptible", async ({ browser }, testInfo) => {
    const context = await browser.newContext({
      storageState,
      viewport: { width: 1440, height: 900 },
      recordVideo: { dir: testInfo.outputPath("motion"), size: { width: 1440, height: 900 } },
    });
    try {
      const page = await context.newPage();
      await page.goto(`/sets/${fixture.flashcardSetId}/flashcards?fresh=1`, { waitUntil: "networkidle" });
      const surface = page.locator("[data-flashcard-surface]");
      await surface.click();
      await expect(page.locator("[data-flashcard]")).toHaveAttribute("data-side", "back");
      const rating = page.getByRole("group", { name: /Tự đánh giá thẻ|Rate your recall/ }).getByRole("button", { name: /Tốt|Good/ });
      const resting = await rating.evaluate((button) => getComputedStyle(button).backgroundColor);
      await rating.hover();
      await expect.poll(() => rating.evaluate((button) => getComputedStyle(button).backgroundColor)).not.toBe(resting);
      // Sample painted frames during the return, proving that color resolves over time.
      await page.mouse.move(0, 0);
      const colors = await rating.evaluate(async (button) => {
        const samples: string[] = [];
        for (let i = 0; i < 18; i += 1) {
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          samples.push(getComputedStyle(button).backgroundColor);
        }
        return samples;
      });
      expect(new Set(colors).size).toBeGreaterThan(2);
      await expect.poll(() => rating.evaluate((button) => getComputedStyle(button).backgroundColor)).toBe(resting);
      await page.screenshot({ path: testInfo.outputPath("ratings-neutral-desktop.png") });
      const flip = page.locator("[data-flashcard]").getByRole("button", { name: /Lật|Flip/ });
      await flip.focus();
      for (let i = 0; i < 5; i += 1) await page.keyboard.press("Space");
      await expect(flip).toBeFocused();
      await expect(page.locator("[data-flashcard]")).toHaveAttribute("data-side", "front");
      await page.keyboard.press("ArrowRight");
      await expect(page.getByText("Recall", { exact: true })).toBeVisible();
      await page.setViewportSize({ width: 390, height: 844 });
      await surface.click();
      await page.mouse.move(0, 0);
      await expect(page.getByText("Nhớ lại", { exact: true })).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath("ratings-neutral-mobile.png") });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
      const preferences = await page.request.patch("/api/preferences", { data: { language: "en", theme: "dark" } });
      expect(preferences.ok()).toBeTruthy();
      await context.addInitScript(() => {
        localStorage.setItem("studyhub-locale", "en");
        localStorage.setItem("theme", "dark");
      });
      await page.goto("/dashboard", { waitUntil: "networkidle" });
      await page.goto(`/sets/${fixture.flashcardSetId}/flashcards?fresh=1`, { waitUntil: "networkidle" });
      await surface.click();
      await page.mouse.move(0, 0);
      await expect(page.locator("html")).toHaveClass(/dark/);
      const englishRatings = page.getByRole("group", { name: "Rate your recall" });
      await expect(englishRatings.getByRole("button")).toHaveCount(4);
      await expect.poll(async () => englishRatings.getByRole("button").evaluateAll((buttons) =>
        new Set(buttons.map((button) => getComputedStyle(button).backgroundColor)).size,
      )).toBe(1);
      await page.screenshot({ path: testInfo.outputPath("ratings-neutral-mobile-dark-en.png") });
    } finally { await context.close(); }
  });

  test("both account and OS reduced-motion preferences remove the 3D flip", async ({ browser }) => {
    test.setTimeout(90_000);
    for (const preference of ["account", "system"] as const) {
      const context = await browser.newContext({ storageState, reducedMotion: preference === "system" ? "reduce" : "no-preference" });
      try {
        const page = await context.newPage();
        const response = await page.request.patch("/api/preferences", { data: { reduced_motion: preference === "account" } });
        expect(response.ok()).toBeTruthy();
        // Focus routes deliberately use the verified account's existing local preference
        // snapshot. Hydrate the remotely updated preference through ordinary app chrome.
        await page.goto("/dashboard", { waitUntil: "networkidle" });
        if (preference === "account") await expect(page.locator("html")).toHaveAttribute("data-reduced-motion", "true");
        await page.goto(`/sets/${fixture.flashcardSetId}/flashcards`, { waitUntil: "networkidle" });
        await expect(page.locator("[data-flashcard]")).toBeVisible({ timeout: 30_000 });
        if (preference === "account") await expect(page.locator("html")).toHaveAttribute("data-reduced-motion", "true");
        await expect(page.locator('div[data-reduced-motion="true"]').filter({ has: page.locator("[data-flashcard]") })).toHaveCount(1);
        await expect(page.locator('article [style*="preserve-3d"]')).toHaveCount(0);
        await page.keyboard.press("Space");
        await expect(page.getByText("Ôn tập", { exact: true })).toBeVisible();
        await page.keyboard.press("ArrowRight");
        await expect(page.getByText("Recall", { exact: true })).toBeVisible();
      } finally { await context.close(); }
    }
  });

  test("desktop quick create and mobile personal sheet preserve keyboard focus", async ({ browser }) => {
    const context = await browser.newContext({ storageState, viewport: { width: 1440, height: 900 } });
    try {
      const page = await context.newPage();
      await page.goto("/dashboard", { waitUntil: "networkidle" });
      const create = page.getByRole("button", { name: /Tạo mới|Quick create/ });
      await create.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("menu")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(create).toBeFocused();
      await page.setViewportSize({ width: 390, height: 844 });
      const personal = page.getByRole("button", { name: /^Cá nhân$|^Personal$/ });
      await personal.focus();
      await page.keyboard.press("Enter");
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("link", { name: /Cài đặt|Settings/ })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(personal).toBeFocused();
      await expect(page.getByRole("navigation", { name: /Điều hướng di động|Mobile navigation/ })).toBeVisible();
    } finally { await context.close(); }
  });
});
