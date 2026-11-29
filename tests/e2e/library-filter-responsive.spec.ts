import { expect, test } from "@playwright/test";
import { createDesignFixture } from "../support/design-engineering-fixture";

test.describe("Library client filter responsiveness", () => {
  test.skip(process.env.QA_DESIGN_ENGINEERING !== "1", "Requires an explicitly enabled disposable QA account.");

  test("filter selection and folder dismissal do not wait for server navigation", async ({ page }) => {
    test.setTimeout(90_000);
    const fixture = await createDesignFixture();
    let releaseRsc = (): void => {};
    const blockedRsc = new Promise<void>((resolve) => { releaseRsc = resolve; });
    const navigations: string[] = [];
    const filteredRequests: string[] = [];

    try {
      await fixture.signIn(page);
      await page.goto("/library?qa=preserved#sets-heading", { waitUntil: "networkidle" });
      const filter = page.getByRole("group", { name: /^bộ lọc$|^filter$/i });
      const flashcards = filter.getByRole("radio", { name: /^flashcards?$/i });
      await expect(filter).toBeVisible();
      page.on("request", (request) => {
        const url = new URL(request.url());
        if (url.pathname === "/api/sets" && url.searchParams.get("type") === "flashcards") {
          filteredRequests.push(request.url());
        }
      });

      // If a purely local filter triggers an RSC request, hold that request.
      // The control and API query must still update while server navigation waits.
      await page.route(/\/library\?.*/, async (route) => {
        const request = route.request();
        if (request.headers().rsc === "1") {
          navigations.push(request.url());
          await blockedRsc;
        }
        await route.continue().catch(() => {});
      });

      await flashcards.check();
      await expect(flashcards).toBeChecked({ timeout: 500 });
      expect(new URL(page.url()).searchParams.get("type")).toBe("flashcards");
      expect(new URL(page.url()).searchParams.get("qa")).toBe("preserved");
      expect(new URL(page.url()).hash).toBe("#sets-heading");
      await expect.poll(() => filteredRequests.length, { timeout: 500 }).toBeGreaterThan(0);

      await page.evaluate(() => {
        const url = new URL(window.location.href);
        url.searchParams.set("create", "folder");
        window.history.pushState(null, "", `${url.pathname}${url.search}${url.hash}`);
      });
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toBeHidden({ timeout: 500 });
      expect(new URL(page.url()).searchParams.has("create")).toBe(false);
      expect(new URL(page.url()).searchParams.get("type")).toBe("flashcards");
      expect(new URL(page.url()).hash).toBe("#sets-heading");
      expect(navigations).toEqual([]);
    } finally {
      releaseRsc();
      await page.unrouteAll({ behavior: "wait" });
      await fixture.cleanup();
    }
  });
});
