import fs from "node:fs/promises";
import path from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { createDesignFixture, type DesignFixture } from "../support/design-engineering-fixture";

const ENABLED = process.env.QA_DESIGN_ENGINEERING === "1";
const STAGE = process.env.QA_DESIGN_STAGE === "after" ? "after" : "baseline";
// Keep evidence outside Playwright's automatically cleared test output directory.
const OUTPUT = path.resolve(process.env.QA_EVIDENCE_DIR || "test-results/design-evidence", STAGE);
const WIDTHS = [320, 360, 375, 390, 430, 768, 1024, 1440];
const KEY_CAPTURES_ONLY = process.env.QA_DESIGN_CAPTURE_MODE === "key";

interface LabMetrics {
  lcpMs: number | null;
  cls: number;
  domContentLoadedMs: number;
  loadMs: number;
  jsTransferBytes: number;
  jsDecodedBytes: number;
  resourceCount: number;
  longTasks: number;
  maxLongTaskMs: number;
}
interface Capture {
  route: string;
  width: number;
  theme: string;
  locale: string;
  horizontalOverflowPx: number;
  metrics: LabMetrics;
  screenshot: string;
}
interface Issue { route: string; message: string }

async function observe(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const lab = { lcp: null as number | null, cls: 0, longTasks: [] as number[] };
    Object.defineProperty(window, "__studyhubLab", { value: lab, configurable: true });
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) lab.lcp = entry.startTime;
      }).observe({ type: "largest-contentful-paint", buffered: true });
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const shift = entry as PerformanceEntry & { value: number; hadRecentInput: boolean };
          if (!shift.hadRecentInput) lab.cls += shift.value;
        }
      }).observe({ type: "layout-shift", buffered: true });
      new PerformanceObserver((list) => {
        lab.longTasks.push(...list.getEntries().map((entry) => entry.duration));
      }).observe({ type: "longtask", buffered: true });
    } catch { /* Browsers without a metric report only supported observations. */ }
  });
}

async function readMetrics(page: Page): Promise<LabMetrics> {
  return page.evaluate(() => {
    const lab = (window as Window & { __studyhubLab?: { lcp: number | null; cls: number; longTasks: number[] } }).__studyhubLab;
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    const resources = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
    const scripts = resources.filter((resource) => resource.initiatorType === "script");
    return {
      lcpMs: lab?.lcp ?? null, cls: lab?.cls ?? 0,
      domContentLoadedMs: nav?.domContentLoadedEventEnd ?? 0, loadMs: nav?.loadEventEnd ?? 0,
      jsTransferBytes: scripts.reduce((sum, resource) => sum + resource.transferSize, 0),
      jsDecodedBytes: scripts.reduce((sum, resource) => sum + resource.decodedBodySize, 0),
      resourceCount: resources.length, longTasks: lab?.longTasks.length ?? 0,
      maxLongTaskMs: Math.max(0, ...(lab?.longTasks ?? [])),
    };
  });
}

test.describe("StudyHub design engineering production evidence", () => {
  test.skip(!ENABLED, "Opt in with QA_DESIGN_ENGINEERING=1; creates and deletes one disposable account.");
  test("captures comparable real-data pages, responsive layouts and lab metrics", async ({ browser }) => {
    test.setTimeout(900_000);
    await fs.mkdir(OUTPUT, { recursive: true });
    const fixture: DesignFixture = await createDesignFixture();
    const captures: Capture[] = [];
    const errors: Issue[] = [];
    const networkErrors: Issue[] = [];
    const interactions: Array<{ name: string; durationMs: number }> = [];
    const contexts: BrowserContext[] = [];
    let cleaned = false;

    async function capture(page: Page, route: string, name: string, width: number, theme: string, locale: string): Promise<void> {
      await page.setViewportSize({ width, height: width >= 768 ? 900 : 844 });
      await page.goto(route, { waitUntil: "networkidle" });
      await expect(page.locator("main").first()).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
      if (theme === "dark") await expect(page.locator("html")).toHaveClass(/dark/);
      // Wait for genuine API work to finish; no simulated application delay.
      await page.locator('[data-slot="skeleton"]').first().waitFor({ state: "hidden", timeout: 15_000 }).catch(() => undefined);
      const horizontalOverflowPx = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - innerWidth));
      const screenshot = `${name}-${width}-${theme}-${locale}.png`;
      await page.screenshot({ path: path.join(OUTPUT, screenshot), fullPage: false, animations: "disabled", timeout: 15_000 });
      let sanitizedRoute = route;
      if (fixture.choiceSetId) sanitizedRoute = sanitizedRoute.replace(fixture.choiceSetId, "{choiceSet}");
      if (fixture.flashcardSetId) sanitizedRoute = sanitizedRoute.replace(fixture.flashcardSetId, "{flashcardSet}");
      captures.push({ route: sanitizedRoute, width, theme, locale, horizontalOverflowPx, metrics: await readMetrics(page), screenshot });
      console.log(`Captured ${screenshot}`);
    }

    try {
      const publicContext = await browser.newContext();
      publicContext.setDefaultTimeout(15_000);
      contexts.push(publicContext);
      await observe(publicContext);
      const publicPage = await publicContext.newPage();
      publicPage.on("pageerror", (error) => errors.push({ route: new URL(publicPage.url()).pathname, message: error.message }));
      publicPage.on("console", (message) => { if (message.type() === "error") errors.push({ route: new URL(publicPage.url()).pathname, message: message.text() }); });
      await capture(publicPage, "/", "landing", 1440, "light", "vi");
      await capture(publicPage, "/login", "login", 390, "light", "vi");
      await fixture.signIn(publicPage);
      await fixture.seed(publicPage.request);
      const storageState = await publicContext.storageState();
      await publicContext.close();

      for (const locale of ["vi", "en"] as const) {
        for (const theme of ["light", "dark"] as const) {
          const context = await browser.newContext({ storageState, colorScheme: theme });
          context.setDefaultTimeout(15_000);
          contexts.push(context);
          await observe(context);
          const page = await context.newPage();
          page.on("pageerror", (error) => errors.push({ route: new URL(page.url()).pathname, message: error.message }));
          page.on("console", (message) => { if (message.type() === "error") errors.push({ route: new URL(page.url()).pathname, message: message.text() }); });
          page.on("response", (response) => {
            if (response.status() >= 400 && new URL(response.url()).pathname.startsWith("/api/")) networkErrors.push({ route: new URL(response.url()).pathname, message: `HTTP ${response.status()}` });
          });
          const prefs = await page.request.patch("/api/preferences", { data: { language: locale, theme } });
          expect(prefs.ok()).toBeTruthy();
          await context.addInitScript(({ nextLocale, nextTheme }) => {
            localStorage.setItem("studyhub-locale", nextLocale);
            localStorage.setItem("theme", nextTheme);
          }, { nextLocale: locale, nextTheme: theme });
          const routes = [
            ["/dashboard", "dashboard"], ["/library", "library"],
            [`/sets/${fixture.choiceSetId}`, "study-set"], ["/import", "import"],
            [`/sets/${fixture.choiceSetId}/edit`, "editor"], ["/settings", "settings"],
            ["/exams/new", "exam-builder"], [`/sets/${fixture.flashcardSetId}/flashcards`, "flashcards"],
          ];
          for (const width of [390, 1440]) {
            for (const [route, name] of routes.filter(([, name]) => !KEY_CAPTURES_ONLY || ["dashboard", "library", "study-set", "exam-builder"].includes(name))) {
              await capture(page, route, name, width, theme, locale);
            }
          }
          if (locale === "vi" && theme === "light") {
            for (const width of WIDTHS.filter((value) => value !== 390 && value !== 1440)) {
              for (const [route, name] of [["/library", "library"], [`/sets/${fixture.choiceSetId}`, "study-set"], ["/exams/new", "exam-builder"]].filter(([, name]) => !KEY_CAPTURES_ONLY || name === "library")) {
                await capture(page, route, name, width, theme, locale);
              }
            }
            await page.setViewportSize({ width: 1440, height: 900 });
            await page.goto("/library", { waitUntil: "networkidle" });
            const typeFilter = page.getByRole("group", { name: /lọc|filter/i }).getByRole("radio", { name: /flashcard/i });
            const started = Date.now();
            await typeFilter.check();
            await expect(typeFilter).toBeChecked();
            interactions.push({ name: "library-type-filter-visible-selection", durationMs: Date.now() - started });
            await page.goto("/statistics", { waitUntil: "networkidle" });
            const sevenDays = page.getByRole("button", { name: /7 ngày|7 days/i }).first();
            if (await sevenDays.isVisible()) {
              const before = Date.now();
              await sevenDays.click();
              await expect(page).toHaveURL(/days=7/);
              interactions.push({ name: "statistics-range-url-update", durationMs: Date.now() - before });
            }
          }
          await context.close();
        }
      }
    } finally {
      for (const context of contexts) await context.close().catch(() => undefined);
      await fixture.cleanup();
      cleaned = true;
      await fs.mkdir(OUTPUT, { recursive: true });
      await fs.writeFile(path.join(OUTPUT, "report.json"), JSON.stringify({
        stage: STAGE, timestamp: new Date().toISOString(),
        environment: "Local Chromium lab against Next.js production build; warm browser cache within each theme/language context. Not field Core Web Vitals or INP.",
        disposableAccountDeleted: cleaned, captures, interactions, errors, networkErrors,
      }, null, 2));
    }
    expect(errors, "Uncaught or console errors; inspect report.json").toEqual([]);
    expect(networkErrors, "Failed application API responses; inspect report.json").toEqual([]);
    if (STAGE === "after") expect(captures.filter((capture) => capture.horizontalOverflowPx > 0), "Horizontal viewport overflow").toEqual([]);
  });

  test("statistics range updates without an RSC round trip and preserves URL context", async ({ page }) => {
    test.setTimeout(90_000);
    const fixture = await createDesignFixture();
    try {
      await fixture.signIn(page);
      await page.goto("/statistics?days=30&source=qa#activity", { waitUntil: "networkidle" });
      const requests: string[] = [];
      await page.route("**/statistics?**", async (route) => {
        const url = new URL(route.request().url());
        if (url.searchParams.has("_rsc")) {
          requests.push(url.pathname);
          // A controlled network stall exposes accidental RSC dependencies.
          await new Promise((resolve) => setTimeout(resolve, 1500));
        }
        await route.continue();
      });
      const sevenDays = page.getByRole("button", { name: /^7 ngày$|^7 days$/i });
      await sevenDays.evaluate((button) => { if (button instanceof HTMLButtonElement) button.click(); });
      await expect(sevenDays).toHaveAttribute("aria-pressed", "true", { timeout: 600 });
      const url = new URL(page.url());
      expect(url.searchParams.get("days")).toBe("7");
      expect(url.searchParams.get("source")).toBe("qa");
      expect(url.hash).toBe("#activity");
      expect(requests).toEqual([]);
      await page.reload({ waitUntil: "networkidle" });
      await expect(page.getByRole("button", { name: /^7 ngày$|^7 days$/i })).toHaveAttribute("aria-pressed", "true");
    } finally {
      await fixture.cleanup();
    }
  });

  test("settings tabs update locally and preserve deep-link context", async ({ page }) => {
    test.setTimeout(90_000);
    page.setDefaultTimeout(15_000);
    const fixture = await createDesignFixture();
    try {
      await fixture.signIn(page);
      await page.goto("/settings?source=qa#preferences", { waitUntil: "networkidle" });
      const requests: string[] = [];
      await page.route("**/settings?**", async (route) => {
        const url = new URL(route.request().url());
        if (url.searchParams.has("_rsc")) {
          requests.push(url.pathname);
          await new Promise((resolve) => setTimeout(resolve, 1500));
        }
        await route.continue();
      });
      const modeTab = page.getByRole("tab").nth(1);
      await modeTab.click({ noWaitAfter: true });
      await expect(modeTab).toHaveAttribute("aria-selected", "true", { timeout: 600 });
      await expect(page).toHaveURL(/tab=modes/, { timeout: 600 });
      const url = new URL(page.url());
      expect(url.searchParams.get("source")).toBe("qa");
      expect(url.hash).toBe("#preferences");
      expect(requests).toEqual([]);
      await page.reload({ waitUntil: "networkidle" });
      await expect(page.getByRole("tab").nth(1)).toHaveAttribute("aria-selected", "true");
    } finally {
      await fixture.cleanup();
    }
  });

  test("an early theme preview survives account hydration and saves the selected swatch", async ({ page }) => {
    test.setTimeout(90_000);
    const fixture = await createDesignFixture();
    let releaseProfile!: () => void;
    const gate = new Promise<void>((resolve) => { releaseProfile = resolve; });
    try {
      await fixture.signIn(page);
      const prepared = await page.request.patch("/api/preferences", { data: { theme: "dark", language: "en" } });
      expect(prepared.ok()).toBe(true);
      await page.route("**/api/profile", async (route) => {
        const response = await route.fetch();
        await gate;
        await route.fulfill({ response });
      });
      await page.goto("/settings", { waitUntil: "domcontentloaded" });
      const light = page.locator('input[type="radio"][value="light"]');
      await light.focus();
      await page.keyboard.press("Space");
      releaseProfile();
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
      await expect(light).toBeChecked();
      const saved = page.waitForResponse((response) =>
        response.url().endsWith("/api/preferences") && response.request().method() === "PATCH");
      await light.locator("xpath=ancestor::form").locator('button[type="submit"]').click();
      expect((await saved).ok()).toBe(true);
      const persisted = await page.request.get("/api/preferences");
      expect((await persisted.json()).data.theme).toBe("light");
      await page.reload({ waitUntil: "networkidle" });
      await expect(light).toBeChecked();
    } finally {
      releaseProfile();
      await page.unrouteAll({ behavior: "wait" });
      await fixture.cleanup();
    }
  });

  test("mobile keyboard focus, Personal sheet and active exam controls remain accessible", async ({ page }) => {
    test.setTimeout(120_000);
    page.setDefaultTimeout(15_000);
    await page.setViewportSize({ width: 390, height: 844 });
    const fixture = await createDesignFixture();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
      await fixture.signIn(page);
      await fixture.seed(page.request);
      await page.goto("/library", { waitUntil: "networkidle" });
      await page.keyboard.press("Tab");
      const skip = page.locator("a.skip-to-content");
      await expect(skip).toBeFocused();
      await expect(skip).toBeVisible();
      const personal = page.getByRole("button", { name: /^Cá nhân$|^Personal$/ });
      for (let index = 0; index < 60; index += 1) {
        if (await personal.evaluate((button) => button === document.activeElement)) break;
        await page.keyboard.press("Tab");
      }
      await expect(personal).toBeFocused();
      const visibleFocus = await personal.evaluate((button) => {
        const style = getComputedStyle(button);
        return button.matches(":focus-visible") && (
          (style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) >= 2) || style.boxShadow !== "none"
        );
      });
      expect(visibleFocus).toBe(true);
      await page.keyboard.press("Enter");
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
      for (let index = 0; index < 12; index += 1) {
        await page.keyboard.press("Tab");
        expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
      }
      await fs.mkdir(OUTPUT, { recursive: true });
      await page.screenshot({ path: path.join(OUTPUT, "mobile-personal-keyboard-focus.png"), animations: "disabled", timeout: 15_000, mask: [page.getByText(fixture.email, { exact: true })] });
      await page.keyboard.press("Escape");
      await expect(dialog).not.toBeVisible();
      await expect(personal).toBeFocused();

      const created = await page.request.post("/api/exams", {
        data: { study_set_id: fixture.choiceSetId, question_count: 2, duration_limit_seconds: 600, shuffle_questions: false, shuffle_options: false },
      });
      expect(created.ok()).toBeTruthy();
      const payload = (await created.json()) as { data: { attempt: { id: string }; questions: unknown[] } };
      expect(JSON.stringify(payload.data.questions)).not.toMatch(/"(?:is_correct|correct_option_ids|accepted_answers_snapshot|explanation_snapshot)"/);
      await page.goto(`/exams/${payload.data.attempt.id}`, { waitUntil: "networkidle" });
      const confidence = page.getByRole("button", { name: /^Độ tự tin$|^Confidence$/ });
      const flag = page.getByRole("button", { name: /^Đánh dấu câu này$|^Flag for review$/ });
      await expect(confidence).toBeVisible();
      await expect(flag).toBeVisible();
      await confidence.click();
      const confidenceGroup = page.getByRole("group", { name: /Chọn mức độ tự tin|Select confidence level/ });
      await expect(confidenceGroup).toBeVisible();
      const certain = confidenceGroup.getByRole("button").first();
      await certain.focus();
      await page.keyboard.press("Space");
      await expect(certain).toHaveAttribute("aria-pressed", "true");
      await page.keyboard.press("Space");
      await expect(certain).toHaveAttribute("aria-pressed", "false");
      await page.setViewportSize({ width: 320, height: 844 });
      expect(await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - innerWidth))).toBe(0);
      for (const label of await confidenceGroup.locator("button > span").all()) {
        expect(await label.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await flag.click();
      await expect(page.getByRole("button", { name: /^Bỏ đánh dấu$|^Remove flag$/ })).toHaveAttribute("aria-pressed", "true");
      await page.keyboard.press("Control+k");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await page.screenshot({ path: path.join(OUTPUT, "mobile-exam-accessible-controls.png"), animations: "disabled", timeout: 15_000 });
      expect(errors).toEqual([]);
    } finally {
      await fixture.cleanup();
    }
  });
});
