import { expect, test, type Page, type Route } from "@playwright/test";

const email = "learner@example.com";
const password = "StudyHub-test-password-26";
const submitRegister = /^tạo tài khoản$|^create account$/i;
const submitLogin = /^đăng nhập$|^sign in$/i;
const rateLimited = /thao tác quá nhanh|tạm thời.{0,30}giới hạn|thử lại sau \d|temporarily limited|try again in|too many/i;

function authAlerts(page: Page) {
  return page.locator(".auth-form-sheet").getByRole("alert");
}

async function visitForm(page: Page, path: string, submitName: RegExp) {
  const health = await page.request.get("/api/health");
  expect(health.ok()).toBeTruthy();
  const { data } = (await health.json()) as { data: { supabaseConfigured: boolean } };
  test.skip(!data.supabaseConfigured, "Requires StudyHub's public Supabase configuration.");
  await page.goto(path, { waitUntil: "networkidle" });
  const submit = page.getByRole("button", { name: submitName });
  await expect(submit).toBeVisible();
  await expect(submit).toBeEnabled();
  return submit;
}

async function expectNoHorizontalOverflow(page: Page) {
  const widths = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth,
    viewport: document.documentElement.clientWidth,
  }));
  expect(widths.document).toBeLessThanOrEqual(widths.viewport + 1);
}

async function interceptRegistration(page: Page, respond: (route: Route) => Promise<void>) {
  // These tests never reach live Supabase or create users.
  const calls: string[] = [];
  await page.route((url) => url.pathname.endsWith("/auth/v1/signup"), async (route) => {
    calls.push("legacy");
    await route.abort();
  });
  await page.route("**/auth/register", async (route) => {
    calls.push("register");
    await respond(route);
  });
  return calls;
}

async function fillRegistration(page: Page) {
  await page.locator("#register-name").fill("StudyHub Browser QA");
  await page.locator("#register-email").fill(email);
  await page.locator("#register-password").fill(password);
  await page.getByLabel(/xác nhận mật khẩu|nhập lại mật khẩu|confirm password/i).fill(password);
}

test("the actual Next request accepts its external origin and rejects other origins", async ({ request, baseURL }) => {
  const publicUrl = new URL(baseURL ?? "http://localhost:3000");
  const admitted = await request.post("/auth/login", {
    headers: { Origin: publicUrl.origin },
    data: {},
  });
  expect(admitted.status()).toBe(400);
  expect(await admitted.json()).toMatchObject({ error: { code: "VALIDATION_ERROR" } });

  const denied = await request.post("/auth/login", {
    headers: { Origin: "https://cross-origin.invalid" },
    data: {},
  });
  expect(denied.status()).toBe(403);
  expect(await denied.json()).toMatchObject({ error: { code: "FORBIDDEN" } });

  if (publicUrl.hostname === "127.0.0.1" || publicUrl.hostname === "localhost") {
    publicUrl.hostname = publicUrl.hostname === "127.0.0.1" ? "localhost" : "127.0.0.1";
    const mismatchedAuthority = await request.post("/auth/login", {
      headers: { Origin: publicUrl.origin },
      data: {},
    });
    expect(mismatchedAuthority.status()).toBe(403);
  }
});

test.describe("Public auth recovery with intercepted service responses", () => {
  test("invalid fields focus their errors and corrections submit exactly once", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.emulateMedia({ colorScheme: "light" });
    const calls = await interceptRegistration(page, async (route) => {
      await route.fulfill({ json: { data: { userId: null } } });
    });
    const resent: unknown[] = [];
    await page.route("**/auth/resend", async (route) => {
      resent.push(route.request().postDataJSON());
      await route.fulfill({ json: { data: {} } });
    });
    const submit = await visitForm(page, "/register", submitRegister);
    await expect(page.locator("html")).toHaveAttribute("lang", "vi");
    await expectNoHorizontalOverflow(page);
    const name = page.locator("#register-name");
    const emailInput = page.locator("#register-email");
    const passwordInput = page.locator("#register-password");
    const confirm = page.getByLabel(/xác nhận mật khẩu|nhập lại mật khẩu|confirm password/i);

    await submit.click();
    await expect(name).toBeFocused();
    await expect(name).toHaveAttribute("aria-invalid", "true");
    await name.fill("StudyHub Browser QA");
    await emailInput.fill("invalid-email");
    await submit.click();
    await expect(emailInput).toBeFocused();
    await expect(emailInput).toHaveAttribute("aria-invalid", "true");
    await emailInput.fill(email);
    await passwordInput.fill("short");
    await submit.click();
    await expect(passwordInput).toBeFocused();
    await expect(passwordInput).toHaveAttribute("aria-invalid", "true");
    await passwordInput.fill(password);
    await confirm.fill("different-password");
    await submit.click();
    await expect(confirm).toBeFocused();
    await expect(confirm).toHaveAttribute("aria-invalid", "true");
    expect(calls).toEqual([]);

    await confirm.fill(password);
    await page.locator("form").evaluate((form: HTMLFormElement) => {
      form.requestSubmit();
      form.requestSubmit();
    });
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/kiểm tra email|check your email/i);
    expect(calls).toEqual(["register"]);
    const resend = page.getByRole("button", { name: /gửi lại email xác nhận|resend confirmation email/i });
    await resend.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(".auth-form-sheet").getByRole("status")).toBeVisible();
    expect(resent).toEqual([{ email }]);
  });

  test("Retry-After preserves the form, restores the action, and never resubmits", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.addInitScript(() => localStorage.setItem("studyhub-locale", "en"));
    let count = 0;
    const calls = await interceptRegistration(page, async (route) => {
      if (++count === 1) {
        await route.fulfill({
          status: 429,
          headers: { "Retry-After": "30" },
          json: { error: { code: "RATE_LIMITED", message: "Rate limited" } },
        });
        return;
      }
      await route.fulfill({ json: { data: { userId: null } } });
    });
    const submit = await visitForm(page, "/register", submitRegister);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expectNoHorizontalOverflow(page);
    await page.clock.install();
    await fillRegistration(page);
    await submit.click();
    await expect(authAlerts(page).filter({ hasText: rateLimited })).toBeVisible();
    await expect(submit).toBeDisabled();
    await expect(page.locator("#register-email")).toHaveValue(email);
    await expect(page.locator("#register-password")).toHaveValue(password);
    await page.clock.fastForward(31_000);
    await expect(submit).toBeEnabled();
    expect(calls).toEqual(["register"]);
    await submit.click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/kiểm tra email|check your email/i);
    expect(calls).toEqual(["register", "register"]);
  });

  test("direct Supabase fallback honors upstream Retry-After after app admission", async ({ page }) => {
    const calls: string[] = [];
    await page.route("**/auth/register", async (route) => {
      calls.push("app");
      await route.fulfill({ json: { data: { transport: "browser" } } });
    });
    await page.route((url) => url.pathname.endsWith("/auth/v1/signup"), async (route) => {
      const headers = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "*",
        "Access-Control-Allow-Methods": "POST",
        "Access-Control-Expose-Headers": "Retry-After, X-Supabase-Api-Version",
        "Retry-After": "20",
        "X-Supabase-Api-Version": "2024-01-01",
      };
      if (route.request().method() === "OPTIONS") {
        await route.fulfill({ status: 204, headers });
        return;
      }
      calls.push("supabase");
      await route.fulfill({
        status: 429,
        headers,
        json: { code: "over_email_send_rate_limit", msg: "Email delivery is limited" },
      });
    });

    const submit = await visitForm(page, "/register", submitRegister);
    await page.clock.install();
    await fillRegistration(page);
    await submit.click();
    await expect(authAlerts(page)).toHaveText(/dịch vụ gửi email đang tạm giới hạn|email delivery is temporarily limited/i);
    expect(calls).toEqual(["app", "supabase"]);
    await expect(submit).toBeDisabled();
    await page.clock.fastForward(21_000);
    await expect(submit).toBeEnabled();
    expect(calls).toEqual(["app", "supabase"]);
    await expect(page.locator("#register-email")).toHaveValue(email);
  });

  test("interrupted and recoverable server requests retain the form without imposing cooldown", async ({ page }) => {
    let count = 0;
    const calls = await interceptRegistration(page, async (route) => {
      count += 1;
      if (count === 1) {
        await route.abort("connectionreset");
      } else if (count === 2) {
        await route.fulfill({
          status: 503,
          json: { error: { code: "SERVICE_UNAVAILABLE", message: "Temporary test failure" } },
        });
      } else {
        await route.fulfill({ json: { data: { userId: null } } });
      }
    });
    const submit = await visitForm(page, "/register", submitRegister);
    await fillRegistration(page);
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      await submit.click();
      await expect(authAlerts(page)).toBeVisible();
      await expect(authAlerts(page)).not.toHaveText(rateLimited);
      await expect(submit).toBeEnabled();
      await expect(page.locator("#register-email")).toHaveValue(email);
      await expect(page.locator("#register-password")).toHaveValue(password);
      expect(calls).toHaveLength(attempt);
    }
    await submit.click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/kiểm tra email|check your email/i);
  });

  test("ordinary invalid password responses permit retry without a cooldown", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    let calls = 0;
    await page.route((url) => url.pathname.endsWith("/auth/v1/token"), (route) => route.abort());
    await page.route("**/auth/login", async (route) => {
      calls += 1;
      await route.fulfill({
        status: 401,
        json: { error: { code: "INVALID_CREDENTIALS", message: "Invalid credentials" } },
      });
    });
    const submit = await visitForm(page, "/login", submitLogin);
    await page.locator("#login-email").fill(email);
    await page.locator("#login-password").fill(password);
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const response = page.waitForResponse((result) => result.url().endsWith("/auth/login") && result.status() === 401);
      await submit.click();
      await response;
      await expect(authAlerts(page)).toBeVisible();
      await expect(authAlerts(page)).not.toHaveText(rateLimited);
      await expect(submit).toBeEnabled();
      await expect(page.locator("#login-email")).toHaveValue(email);
      expect(calls).toBe(attempt);
    }
  });

  test("password recovery checks the email locally and returns a generic success", async ({ page }) => {
    const requests: unknown[] = [];
    await page.route((url) => url.pathname.endsWith("/auth/v1/recover"), (route) => route.abort());
    await page.route("**/auth/password-reset-request", async (route) => {
      requests.push(route.request().postDataJSON());
      await route.fulfill({ json: { data: {} } });
    });
    const submit = await visitForm(page, "/forgot-password", /gửi liên kết đặt lại|send reset link/i);
    const emailInput = page.locator("#forgot-email");
    await emailInput.fill("invalid");
    await emailInput.press("Enter");
    await expect(emailInput).toHaveAttribute("aria-invalid", "true");
    expect(requests).toEqual([]);
    await emailInput.fill(email);
    await submit.click();
    await expect(emailInput).toHaveCount(0);
    await expect(page.getByRole("main")).not.toContainText(email);
    expect(requests).toEqual([{ email }]);
  });
});
