import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, expect, webkit } from "@playwright/test";
import { buildSynthetic900SameGroupTxtBatch } from "../fixtures/lossless-import-900.ts";
import { createDesignFixture } from "./design-engineering-fixture.ts";

const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? "http://127.0.0.1:3045";
const engine = process.env.QA_BROWSER ?? "chromium";
const browserType = { chromium, webkit }[engine];
if (!browserType) throw new Error("QA_BROWSER must be chromium or webkit.");

const width = Number(process.env.QA_WIDTH ?? 1440);
const viewport = { width, height: width < 768 ? 844 : 900 };
const samples = Number(process.env.QA_SAMPLES ?? 3);
const windowMs = Number(process.env.QA_IDLE_MS ?? 3000);
const locale = process.env.QA_LOCALE ?? "vi";
const theme = process.env.QA_THEME ?? "light";
const extended = process.env.QA_EXTENDED === "1";
const rows = [];
const errors = [];
const fixture = await createDesignFixture();
let browser;
let stage = "launch";

function delta(start, end, key) {
  return Number(((end[key] ?? 0) - (start[key] ?? 0)).toFixed(4));
}

function instrumentPage({ locale, theme }) {
  localStorage.setItem("theme", theme);
  localStorage.setItem("studyhub-locale", locale);

  const counts = { interval100: 0, interval1000: 0, idbTransactions: 0, animationFrameCallbacks: 0, longTasks: 0, longTaskMs: 0 };
  window.studyhubIdleCounts = counts;
  const setIntervalOriginal = window.setInterval;
  window.setInterval = (fn, delay, ...args) => {
    if (typeof fn !== "function" || (delay !== 100 && delay !== 1000)) {
      return setIntervalOriginal(fn, delay, ...args);
    }
    return setIntervalOriginal(() => {
      counts[delay === 100 ? "interval100" : "interval1000"] += 1;
      fn(...args);
    }, delay);
  };
  const originalTransaction = IDBDatabase.prototype.transaction;
  IDBDatabase.prototype.transaction = function (...args) {
    counts.idbTransactions += 1;
    return originalTransaction.apply(this, args);
  };
  const originalAnimationFrame = window.requestAnimationFrame;
  window.requestAnimationFrame = (callback) => originalAnimationFrame((time) => {
    counts.animationFrameCallbacks += 1;
    callback(time);
  });
  if (PerformanceObserver.supportedEntryTypes?.includes("longtask")) {
    new PerformanceObserver((entries) => {
      for (const entry of entries.getEntries()) {
        counts.longTasks += 1;
        counts.longTaskMs += entry.duration;
      }
    }).observe({ type: "longtask" });
  }
}

async function loadLargeSet(request) {
  const created = await request.post("/api/sets", {
    data: { title: "Disposable performance study set (900 questions)", set_type: "multiple_choice" },
  });
  expect(created.ok(), `create 900-question study set HTTP ${created.status()}`).toBe(true);
  const { data: { id } } = await created.json();
  for (const offset of [0, 450]) {
    const questions = Array.from({ length: 450 }, (_, index) => ({
      question_type: "single_choice",
      position: offset + index,
      prompt: `Performance fixture question ${offset + index + 1}`,
      options: ["A", "B", "C", "D"].map((label) => ({ label, content: `Option ${label}`, is_correct: label === "A" })),
    }));
    const response = await request.post(`/api/sets/${id}/questions/bulk`, { data: { questions }, timeout: 90_000 });
    expect(response.ok(), `seed 900-question set HTTP ${response.status()}`).toBe(true);
  }
  return id;
}

async function simulateVisibility(page, visible) {
  await page.evaluate((visible) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: visible ? "visible" : "hidden" });
    Object.defineProperty(document, "hidden", { configurable: true, value: !visible });
    document.dispatchEvent(new Event("visibilitychange"));
  }, visible);
}

async function navigateRoundTrip(page) {
  for (const route of ["library", "dashboard", "library", "dashboard"]) {
    const link = page.locator(`a[href="/${route}"]`).filter({ visible: true }).first();
    await link.click();
    await page.waitForURL(`**/${route}`);
    await page.waitForLoadState("networkidle");
  }
}

try {
  browser = await browserType.launch();
  const context = await browser.newContext({ baseURL, viewport, colorScheme: theme });
  await context.addInitScript(instrumentPage, { locale, theme });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && /hydrat|minified react error #(418|423|425)/i.test(message.text())) {
      errors.push("React hydration error");
    }
  });
  const cdp = engine === "chromium" ? await context.newCDPSession(page) : null;
  if (cdp) await cdp.send("Performance.enable");

  async function chromeMetrics() {
    const metrics = await cdp?.send("Performance.getMetrics");
    return Object.fromEntries(metrics?.metrics.map(({ name, value }) => [name, value]) ?? []);
  }

  async function observe(label, sample, action = null) {
    const requests = [];
    const record = (request) => {
      const url = new URL(request.url());
      requests.push({ method: request.method(), path: url.pathname.replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, "{id}") });
    };
    const start = await page.evaluate(() => ({ ...window.studyhubIdleCounts }));
    const startChrome = await chromeMetrics();
    page.on("request", record);
    const startedAt = performance.now();
    let interactionMs = null;
    try {
      if (action) interactionMs = await action();
      await new Promise((resolve) => setTimeout(resolve, windowMs));
    } finally {
      page.off("request", record);
    }
    const elapsedMs = performance.now() - startedAt;
    const endChrome = await chromeMetrics();
    const end = await page.evaluate(() => ({
      ...window.studyhubIdleCounts,
      timerText: document.querySelector('[role="timer"]')?.textContent ?? null,
      activeAnimations: document.getAnimations().filter((animation) => animation.playState === "running").length,
      domElements: document.querySelectorAll("*").length,
      scrollOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }));
    const row = {
      label, sample, windowMs: Math.round(elapsedMs), requests,
      interval100: delta(start, end, "interval100"),
      interval1000: delta(start, end, "interval1000"),
      idbTransactions: delta(start, end, "idbTransactions"),
      animationFrameCallbacks: delta(start, end, "animationFrameCallbacks"),
      longTasks: cdp ? delta(start, end, "longTasks") : null,
      longTaskMs: cdp ? delta(start, end, "longTaskMs") : null,
      activeAnimations: end.activeAnimations,
      domElements: end.domElements,
      scrollOverflow: end.scrollOverflow,
      interactionMs,
      timerText: end.timerText,
      chromiumRenderer: cdp ? {
        taskMs: delta(startChrome, endChrome, "TaskDuration") * 1000,
        scriptMs: delta(startChrome, endChrome, "ScriptDuration") * 1000,
        layoutMs: delta(startChrome, endChrome, "LayoutDuration") * 1000,
        styleMs: delta(startChrome, endChrome, "RecalcStyleDuration") * 1000,
        layoutCount: delta(startChrome, endChrome, "LayoutCount"),
        styleCount: delta(startChrome, endChrome, "RecalcStyleCount"),
        jsHeapUsedBytes: endChrome.JSHeapUsedSize,
      } : null,
    };
    rows.push(row);
    console.log(JSON.stringify(row));
  }

  async function probeNextPaint(action) {
    await page.evaluate(() => {
      window.studyhubInteractionMs = null;
      const capture = (event) => {
        const startedAt = event.timeStamp;
        requestAnimationFrame(() => requestAnimationFrame(() => {
          window.studyhubInteractionMs = performance.now() - startedAt;
        }));
      };
      document.addEventListener("click", capture, { capture: true, once: true });
    });
    await action();
    await page.waitForFunction(() => window.studyhubInteractionMs !== null);
    return await page.evaluate(() => window.studyhubInteractionMs);
  }

  async function profile(label, route, ready, action = null) {
    stage = label;
    for (let sample = 1; sample <= samples; sample += 1) {
      await page.goto(route, { waitUntil: "networkidle", timeout: 40_000 });
      if (ready) await ready();
      await page.evaluate(() => document.fonts.ready);
      await observe(label, sample, action);
    }
  }

  if (!extended) await profile("login-idle", "/login", () => page.locator("#login-email").waitFor());
  stage = "disposable account sign-in and sample set seed";
  await fixture.signIn(page);
  await fixture.seed(page.request);
  if (locale !== "vi" || theme !== "light") {
    const response = await page.request.patch("/api/preferences", { data: { language: locale, theme } });
    expect(response.ok(), `audited browser preferences HTTP ${response.status()}`).toBe(true);
  }
  if (extended) {
    stage = "timed exam setup";
    const response = await page.request.post("/api/exams", {
      data: { study_set_id: fixture.choiceSetId, question_count: 2, duration_limit_seconds: 600 },
    });
    expect(response.ok(), `timed exam fixture HTTP ${response.status()}`).toBe(true);
    const { data: { attempt: { id } } } = await response.json();
    await page.goto(`/exams/${id}`, { waitUntil: "networkidle" });
    await page.getByRole("timer").waitFor();
    for (let sample = 1; sample <= samples; sample += 1) {
      stage = "timed exam foreground/background/resume";
      await observe("exam-clock-visible", sample);
      await simulateVisibility(page, false);
      await observe("exam-clock-hidden-synthetic", sample);
      await simulateVisibility(page, true);
      await observe("exam-clock-resumed-synthetic", sample);
    }

    stage = "repeated navigation without document reloads";
    await page.goto("/dashboard", { waitUntil: "networkidle" });
    for (let sample = 1; sample <= samples; sample += 1) {
      await navigateRoundTrip(page);
      if (cdp) await cdp.send("HeapProfiler.collectGarbage");
      await observe("cumulative-navigation", sample);
    }
  } else {
    stage = "900-question study set seed";
    const bigSet = await loadLargeSet(page.request);
    await profile("dashboard-idle", "/dashboard", () => expect(page.getByRole("main")).toContainText(/Sinh học|Learning/));
    await profile("library-idle", "/library", () => expect(page.getByRole("main")).toContainText("Sinh học tế bào"));
    await profile("study-set-idle", `/sets/${fixture.choiceSetId}`, () => expect(page.getByRole("main")).toContainText("Bào quan nào"));
    await profile("study-set-900-idle", `/sets/${bigSet}`, () => expect(page.getByRole("main")).toContainText("Performance fixture question 1"));

    const flash = page.getByRole("button", { name: /lật thẻ|flip card|xem đáp án|show answer/i }).first();
    await profile("flashcard-session", `/sets/${fixture.flashcardSetId}/flashcards`, () => flash.waitFor(), () => probeNextPaint(() => flash.click()));
    const choice = page.getByRole("radio").first();
    await profile("quiz-session", `/sets/${fixture.choiceSetId}/practice?fresh=1`, () => choice.waitFor(), () => probeNextPaint(() => choice.click()));

    const matchRoute = `/sets/${fixture.flashcardSetId}/match`;
    const startMatch = page.getByRole("button", { name: /bắt đầu ghép thẻ|start matching/i });
    await profile("match-clock-disabled", matchRoute, async () => {
      await page.locator("#match-timer").click();
      await startMatch.click();
      await page.waitForLoadState("networkidle");
    });
    await profile("match-clock-visible", matchRoute, async () => {
      await startMatch.click();
      await page.waitForLoadState("networkidle");
    });
    for (let sample = 1; sample <= samples; sample += 1) {
      stage = "hidden Match session";
      await simulateVisibility(page, false);
      await observe("match-clock-hidden-synthetic", sample);
      await simulateVisibility(page, true);
    }

    stage = "library resume";
    await page.goto("/library", { waitUntil: "networkidle" });
    await expect(page.getByRole("main")).toContainText("Sinh học tế bào");
    for (let sample = 1; sample <= samples; sample += 1) {
      await observe("library-resume-synthetic", sample, async () => {
        await simulateVisibility(page, false);
        await simulateVisibility(page, true);
        return null;
      });
    }

    const importFiles = buildSynthetic900SameGroupTxtBatch().files.map((file) => ({
      name: file.fileName, mimeType: "text/plain", buffer: Buffer.from(file.content, "utf8"),
    }));
    await profile("import-review-900", `/sets/${fixture.choiceSetId}/import`, async () => {
      await page.locator("#import-file-input").setInputFiles(importFiles);
      await page.getByRole("button", { name: /phân tích\s+3\s+tệp|analyze\s+3\s+files/i }).click();
      await expect(page.locator("#review-categories")).toContainText("900", { timeout: 60_000 });
      await page.waitForLoadState("networkidle");
    });

    stage = "repeated navigation";
    for (let sample = 1; sample <= samples; sample += 1) {
      await page.goto("/dashboard", { waitUntil: "networkidle" });
      await navigateRoundTrip(page);
      if (cdp) await cdp.send("HeapProfiler.collectGarbage");
      await observe("repeated-navigation", sample);
    }
  }
} catch (error) {
  // Playwright API exceptions can include request cookies in their call logs.
  const kind = error instanceof Error ? error.name : "UnknownError";
  errors.push(`${stage}: ${kind}`);
  console.error(`Profiling failed during ${stage} (${kind}).`);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  try {
    await fixture.cleanup();
  } finally {
    const directory = path.resolve(process.env.QA_EVIDENCE_DIR ?? "test-results/safari-idle");
    await mkdir(directory, { recursive: true });
    const reportName = `${engine}-${width}${extended ? "-extended" : ""}.json`;
    await writeFile(path.join(directory, reportName), JSON.stringify({
      engine, browserVersion: browser?.version() ?? null, baseURL, viewport, theme, locale, windowMs, samples, rows, errors,
    }, null, 2));
  }
}
