import { expect, test } from "@playwright/test";

const SUPABASE_E2E_READY =
  process.env.E2E_SUPABASE_READY === "1" &&
  Boolean(process.env.E2E_USER_A_EMAIL) &&
  Boolean(process.env.E2E_USER_A_PASSWORD);

test.describe("StudyHub × Sakuga VFX Integration (Production Build Audit)", () => {
  test("public routes load zero VFX canvas, keep CLS near zero, and pass Light/Dark + Reduced Motion", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    const serverErrors: string[] = [];
    let jsTransferredBytes = 0;

    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const text = msg.text();
        if (!text.includes("503")) {
          consoleErrors.push(text);
        }
      }
    });
    page.on("response", (res) => {
      if (res.status() >= 500 && res.status() !== 503) {
        serverErrors.push(`${res.status()} ${res.url()}`);
      }
      if (res.request().resourceType() === "script") {
        const len = Number(res.headers()["content-length"] ?? 0);
        if (Number.isFinite(len)) jsTransferredBytes += len;
      }
    });

    await page.addInitScript(() => {
      (window as unknown as { __clsScore?: number; __longTaskCount?: number }).__clsScore = 0;
      (window as unknown as { __longTaskCount: number }).__longTaskCount = 0;
      if (typeof PerformanceObserver !== "undefined") {
        try {
          const observer = new PerformanceObserver((list) => {
            for (const entry of list.getEntries() as Array<
              PerformanceEntry & { hadRecentInput?: boolean; value?: number }
            >) {
              if (!entry.hadRecentInput && typeof entry.value === "number") {
                (window as unknown as { __clsScore: number }).__clsScore +=
                  entry.value;
              }
            }
          });
          observer.observe({ type: "layout-shift", buffered: true });
          const ltObserver = new PerformanceObserver((list) => {
            (window as unknown as { __longTaskCount: number }).__longTaskCount +=
              list.getEntries().length;
          });
          ltObserver.observe({ type: "longtask", buffered: true });
        } catch {
          // Ignore unsupported observer types
        }
      }
    });

    // Desktop Light Mode
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/", { waitUntil: "networkidle" });
    await expect(page.locator("h1")).toBeVisible();
    await expect(page.locator('canvas[data-studyhub-vfx="true"]')).toHaveCount(0);

    // Toggle Dark Mode and verify clean rendering
    const themeBtn = page.getByRole("button", { name: /Đổi giao diện sáng tối/i });
    await themeBtn.click();
    await page.getByRole("menuitemradio", { name: /Tối|Dark/i }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect(page.locator('canvas[data-studyhub-vfx="true"]')).toHaveCount(0);

    const perfMetrics = await page.evaluate(() => ({
      cls: (window as unknown as { __clsScore?: number }).__clsScore ?? 0,
      longTasks:
        (window as unknown as { __longTaskCount?: number }).__longTaskCount ?? 0,
    }));
    expect(perfMetrics.cls).toBeLessThan(0.05);
    console.log(
      `[VFX E2E Metrics /] cls=${perfMetrics.cls.toFixed(4)} longTasks=${perfMetrics.longTasks} jsHeaderKB=${(jsTransferredBytes / 1024).toFixed(2)}`,
    );

    // Mobile 390px + Reduced Motion
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/login", { waitUntil: "networkidle" });
    await expect(page.locator("h1")).toBeVisible();
    await expect(page.locator('canvas[data-studyhub-vfx="true"]')).toHaveCount(0);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    );
    expect(overflow).toBe(true);

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
    expect(serverErrors).toEqual([]);
  });

  test("authenticated Settings VFX mode switching & persistence (gated by E2E_SUPABASE_READY)", async ({
    page,
  }) => {
    test.skip(
      !SUPABASE_E2E_READY,
      "Requires E2E_SUPABASE_READY=1 and dedicated E2E credentials",
    );

    await page.goto("/login", { waitUntil: "networkidle" });
    await page.locator("#login-email").fill(process.env.E2E_USER_A_EMAIL!);
    await page.locator("#login-password").fill(process.env.E2E_USER_A_PASSWORD!);
    await page.getByRole("button", { name: /đăng nhập|sign in/i }).click();
    await page.waitForURL("**/dashboard", { timeout: 25_000 });

    await page.goto("/settings?tab=preferences", { waitUntil: "networkidle" });
    const animeCard = page.locator('[data-vfx-option="anime"]');
    await animeCard.click();
    await expect(page.locator("html")).toHaveAttribute("data-vfx-mode", "anime");

    await page.getByRole("button", { name: /Xem thử|Preview/i }).click();
    await expect(page.locator('canvas[data-studyhub-vfx="true"]')).toHaveCount(1);

    await page.reload({ waitUntil: "networkidle" });
    await expect(page.locator("html")).toHaveAttribute("data-vfx-mode", "anime");

    // Restore Balanced mode default cleanly
    await page.locator('[data-vfx-option="balanced"]').click();
    await expect(page.locator("html")).toHaveAttribute(
      "data-vfx-mode",
      "balanced",
    );
  });
});
