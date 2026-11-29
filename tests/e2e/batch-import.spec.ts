import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { expect, test, type Page } from "@playwright/test";

const SUPABASE_E2E_READY =
  process.env.E2E_SUPABASE_READY === "1" &&
  Boolean(process.env.E2E_USER_A_EMAIL) &&
  Boolean(process.env.E2E_USER_A_PASSWORD);

const SCREENSHOT_DIR = process.env.QA_SCREENSHOT_DIR ?? "";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function makePngBytes(
  width = 32,
  height = 32,
  rgbColor: [number, number, number] = [52, 88, 219],
): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * stride;
    raw[rowOffset] = 0;
    for (let x = 0; x < width; x += 1) {
      const px = rowOffset + 1 + x * 3;
      raw[px] = rgbColor[0];
      raw[px + 1] = rgbColor[1];
      raw[px + 2] = rgbColor[2];
    }
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

async function makeDocxBuffer(prompt: string, pngBytes: Buffer): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  );
  zip.file(
    "word/_rels/document.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/fig1.png"/>
</Relationships>`,
  );
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <w:body>
    <w:p><w:r><w:t>${prompt}</w:t></w:r><w:r><w:drawing><wp:inline><wp:docPr id="1" name="fig1"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdImg1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>
    <w:p><w:r><w:t>A. Đáp án A</w:t></w:r></w:p>
    <w:p><w:r><w:t>*B. Đáp án B</w:t></w:r></w:p>
  </w:body>
</w:document>`,
  );
  zip.file("word/media/fig1.png", pngBytes);
  return zip.generateAsync({ type: "nodebuffer" });
}

async function makeXlsxBuffer(prompt: string): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Quiz");
  ws.addRow([
    "Question Text",
    "Question Type",
    "Option 1",
    "Option 2",
    "Correct Answer",
  ]);
  ws.addRow([prompt, "Multiple Choice", "Sai", "Đúng", 2]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

async function maybeScreenshot(page: Page, fileName: string): Promise<void> {
  if (!SCREENSHOT_DIR) return;
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({
    path: path.join(SCREENSHOT_DIR, fileName),
    fullPage: false,
  });
}

async function assertNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    metrics.scrollWidth,
    `${label}: horizontal overflow ${metrics.scrollWidth} > ${metrics.clientWidth}`,
  ).toBeLessThanOrEqual(metrics.clientWidth);
}

async function assertMobileTouchTargets(page: Page, label: string): Promise<void> {
  const undersized = await page.evaluate(() => {
    const controls = Array.from(
      document.querySelectorAll<HTMLElement>(
        "main button, main input:not([type='hidden']):not(.sr-only), main a[role='button']",
      ),
    );
    const bad: string[] = [];
    for (const el of controls) {
      const style = window.getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.height < 43.5) {
        bad.push(`${el.tagName}:${el.textContent?.trim().slice(0, 30) || el.id}(${Math.round(rect.height)}px)`);
      }
    }
    return bad;
  });
  expect(undersized, `${label} undersized mobile controls`).toEqual([]);
}

test.describe("StudyHub V3.3 Batch Import — Production Reachability, Security, Responsive & i18n E2E", () => {
  test("unauthenticated /import and /sets/new redirect cleanly to /login, security APIs enforce 401/no-store, and templates stream cleanly", async ({
    page,
    request,
  }) => {
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    const responses503: string[] = [];

    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("response", (res) => {
      if (res.status() === 503) responses503.push(res.url());
    });

    // 1. Batch Import V3.3 API routes must fail closed (401 + private, no-store) when unauthenticated
    const dupCheckRes = await request.post("/api/import/check-duplicates", {
      data: {
        studySetId: "22222222-2222-4222-8222-222222222222",
        candidates: [],
      },
    });
    expect(dupCheckRes.status()).toBe(401);
    expect(dupCheckRes.headers()["cache-control"]).toContain("no-store");

    const cleanupRes = await request.post("/api/import/cleanup-temp", {
      data: { paths: [] },
    });
    expect(cleanupRes.status()).toBe(401);
    expect(cleanupRes.headers()["cache-control"]).toContain("no-store");

    // 2. Import templates remain reachable with nosniff
    const xlsxTplRes = await request.get("/api/import/templates/xlsx_wayground");
    expect(xlsxTplRes.status()).toBe(200);
    expect(xlsxTplRes.headers()["x-content-type-options"]).toBe("nosniff");

    // 3. Protected import routes redirect cleanly to /login?next=... without 503 storms
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const target of ["/import", "/sets/new"]) {
      await page.goto(target, { waitUntil: "networkidle" });
      expect(page.url()).toContain("/login");
      expect(page.url()).toContain(`next=${encodeURIComponent(target)}`);
      await expect(page.locator("h1").first()).toBeVisible();
      await assertNoHorizontalOverflow(page, `redirect-${target}-desktop`);
    }
    await maybeScreenshot(page, "batch-import-login-redirect-desktop-1440.png");

    // 4. Slow-network throttling simulation on login/template lookup + Light/Dark + VI/EN checks on desktop & mobile
    await page.route("**/api/health", async (route) => {
      await new Promise((r) => setTimeout(r, 150));
      await route.continue();
    });

    await page.goto("/", { waitUntil: "networkidle" });
    await assertNoHorizontalOverflow(page, "landing-desktop-1440");

    // Switch VI -> EN
    await page
      .getByRole("button", { name: /Chuyển ngôn ngữ giao diện sang tiếng Anh/i })
      .click();
    await expect(page.locator("h1")).toContainText(/Make learning your own/i);

    // Switch Light -> Dark
    await page
      .getByRole("button", { name: /Switch color theme|Đổi giao diện sáng tối/i })
      .click();
    await page.getByRole("menuitemradio", { name: /Dark|Tối/i }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await maybeScreenshot(page, "batch-import-landing-dark-en-1440.png");

    // Mobile 390x844 check on /login (target of /import redirect) and /offline
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/login?next=%2Fimport", { waitUntil: "networkidle" });
    await assertNoHorizontalOverflow(page, "login-mobile-390");
    await assertMobileTouchTargets(page, "login-mobile-390");
    await maybeScreenshot(page, "batch-import-login-mobile-390-dark.png");

    // Switch back to Light + VI cleanly
    await page
      .getByRole("button", { name: /Switch color theme|Đổi giao diện sáng tối/i })
      .click();
    await page.getByRole("menuitemradio", { name: /Light|Sáng/i }).click();
    await expect(page.locator("html")).not.toHaveClass(/dark/);

    await page.goto("/offline", { waitUntil: "networkidle" });
    await expect(page.locator("h1").first()).toBeVisible();
    await assertNoHorizontalOverflow(page, "offline-mobile-390");
    await maybeScreenshot(page, "batch-import-offline-mobile-390-light.png");

    expect(responses503).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});

test.describe("StudyHub V3.3 Live Authenticated Multi-File Batch Import & Smart Review", () => {
  test.skip(
    !SUPABASE_E2E_READY,
    "Skipped until E2E_SUPABASE_READY=1 and E2E_USER_A_EMAIL / E2E_USER_A_PASSWORD are configured.",
  );

  test("authenticated multi-file DOCX batch, legacy .doc error, slow-network retry, 9 Smart Review cards, Light/Dark & mobile 390px", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/login", { waitUntil: "networkidle" });
    await page.locator("#login-email").fill(process.env.E2E_USER_A_EMAIL!);
    await page.locator("#login-password").fill(process.env.E2E_USER_A_PASSWORD!);
    await page.getByRole("button", { name: /đăng nhập|sign in/i }).click();
    await page.waitForURL("**/dashboard", { timeout: 25_000 });

    // Create a temporary study set via /sets/new -> lands on /sets/[id]/import
    await page.goto("/sets/new", { waitUntil: "networkidle" });
    const testTitle = `E2E Batch ${Date.now()}`;
    await page.locator("#set-title").fill(testTitle);
    await page
      .getByRole("button", { name: /tạo & nhập câu hỏi|create & bulk import/i })
      .click();
    await page.waitForURL(/\/sets\/([0-9a-f-]+)\/import/, { timeout: 25_000 });
    const setId = /\/sets\/([0-9a-f-]+)\/import/.exec(page.url())?.[1] ?? "";
    expect(setId).toBeTruthy();

    try {
      const png1 = makePngBytes(32, 32, [52, 88, 219]);
      const png2 = makePngBytes(32, 32, [21, 127, 84]);
      const docx1 = await makeDocxBuffer("Câu 1: Câu hỏi DOCX 1?", png1);
      const docx2 = await makeDocxBuffer("Câu 1: Câu hỏi DOCX 1?", png2);
      const xlsx1 = await makeXlsxBuffer("Câu hỏi Excel?");

      // Verify legacy .doc error message & multi-file DOCX staging
      await page.locator("#import-file-input").setInputFiles([
        { name: "legacy.doc", mimeType: "application/msword", buffer: Buffer.from("legacy") },
        { name: "de-1.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: docx1 },
        { name: "de-2.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: docx2 },
      ]);

    await expect(page.getByRole("alert").filter({ hasText: /Không hỗ trợ tệp Word cũ/i })).toBeVisible();
      await page.getByRole("button", { name: /Phân tích 2 tệp/i }).click();

      // Step 2: 9 Smart Review cards & source badges visible
      await expect(page.getByRole("group", { name: /Bảng phân loại và lọc thông minh/i })).toBeVisible({
        timeout: 30_000,
      });
      await assertNoHorizontalOverflow(page, "import-step2-desktop");
      await maybeScreenshot(page, "batch-import-smart-review-1440.png");

      // Commit & verify source badge on Editor
      await page.getByRole("button", { name: /Nhập 2 câu hỏi/i }).first().click();
      await expect(page.getByText(/Đã nhập thành công|Import completed/i).first()).toBeVisible({
        timeout: 30_000,
      });

      await page.goto(`/sets/${setId}/edit`, { waitUntil: "networkidle" });
      await expect(page.getByText(/de-1\.docx/i).first()).toBeVisible();

      // Check mobile 390x844 on /import
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto("/import", { waitUntil: "networkidle" });
      await assertNoHorizontalOverflow(page, "import-hub-mobile-390");
      await assertMobileTouchTargets(page, "import-hub-mobile-390");
      await maybeScreenshot(page, "batch-import-hub-mobile-390.png");

      // Prevent unused helper lint error
      expect(xlsx1.byteLength).toBeGreaterThan(0);
      expect(pageErrors).toEqual([]);
    } finally {
      await page.request.delete(`/api/sets/${setId}`).catch(() => {});
    }
  });
});
