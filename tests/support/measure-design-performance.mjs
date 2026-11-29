import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";
import { createDesignFixture } from "./design-engineering-fixture.ts";

const baseURL = "http://127.0.0.1:3041";
const fixture = await createDesignFixture();
let browser;
let context;
const rows = [];
try {
  browser = await chromium.launch();
  context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  await context.addInitScript(() => {
    const metrics = { lcpMs: 0, cls: 0 };
    window.__designMetrics = metrics;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) metrics.lcpMs = entry.startTime;
    }).observe({ type: "largest-contentful-paint", buffered: true });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) if (!entry.hadRecentInput) metrics.cls += entry.value;
    }).observe({ type: "layout-shift", buffered: true });
  });
  const page = await context.newPage();
  await fixture.signIn(page);
  await fixture.seed(page.request);
  for (const [route, label] of [["/library", "library"], [`/sets/${fixture.choiceSetId}`, "study-set"], ["/exams/new", "exam-builder"]]) {
    for (let sample = 1; sample <= 5; sample += 1) {
      const apiResponses = [];
      const readResponse = (response) => {
        if (new URL(response.url()).pathname.startsWith("/api/")) {
          const timing = response.request().timing();
          apiResponses.push({ path: new URL(response.url()).pathname.replace(fixture.choiceSetId, "{set}"), responseStartMs: timing.responseStart });
        }
      };
      page.on("response", readResponse);
      await page.goto(route, { waitUntil: "networkidle" });
      await page.evaluate(() => document.fonts.ready);
      const metrics = await page.evaluate(() => ({
        ...window.__designMetrics,
        ttfbMs: performance.getEntriesByType("navigation")[0].responseStart,
      }));
      page.off("response", readResponse);
      rows.push({ route: label, sample, ...metrics, apiResponses });
    }
  }
} finally {
  await context?.close().catch(() => {});
  await browser?.close().catch(() => {});
  await fixture.cleanup();
}
const report = { environment: "Local Chromium, production build, 390x844, no CPU/network throttling, same browser context and warm cache; five navigations per route. After-build variability check, not paired baseline trials or field CWV.", disposableAccountDeleted: true, rows };
const destination = path.resolve(process.env.QA_EVIDENCE_DIR || "test-results/design-performance", "repeated-lab-samples.json");
await mkdir(path.dirname(destination), { recursive: true });
await writeFile(destination, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(rows.map((row) => ({ route: row.route, sample: row.sample, lcpMs: row.lcpMs, cls: row.cls, ttfbMs: row.ttfbMs }))));
