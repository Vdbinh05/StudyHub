import fs from "node:fs";
import path from "node:path";
import * as React from "react";
import { render } from "@testing-library/react";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/lib/i18n";
import { AppError } from "@/lib/security/errors";
import { RATE_LIMITS, resetRateLimitStore } from "@/lib/security/rate-limit";
import { validateImportFile, validateImageUpload } from "@/lib/security/upload";
import { parseImportInput, ImportSecurityError } from "@/lib/import/index";

const mockRequireAuth = vi.fn();
const mockRequireStudySetAccess = vi.fn();
const mockEnforceRateLimit = vi.fn();
const mockCleanupTempObjects = vi.fn();
const mockFetchExistingFingerprints = vi.fn();
const mockToastError = vi.fn();

vi.mock("@/lib/security/authz", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/security/authz")>();
  return {
    ...actual,
    requireAuth: (...args: unknown[]) => mockRequireAuth(...args),
    requireStudySetAccess: (...args: unknown[]) => mockRequireStudySetAccess(...args),
  };
});

vi.mock("@/lib/security/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/security/rate-limit")>();
  return {
    ...actual,
    enforceDistributedRateLimit: (...args: unknown[]) => mockEnforceRateLimit(...args),
  };
});

vi.mock("@/lib/supabase/temp-storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/supabase/temp-storage")>();
  return {
    ...actual,
    cleanupTempObjects: (...args: unknown[]) => mockCleanupTempObjects(...args),
  };
});

vi.mock("@/app/api/import/_existing-fingerprints", () => ({
  fetchExistingQuestionFingerprints: (...args: unknown[]) =>
    mockFetchExistingFingerprints(...args),
}));

vi.mock("sonner", () => ({
  toast: {
    error: (...args: unknown[]) => mockToastError(...args),
    success: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));

import {
  POST as checkDuplicatesPost,
  runtime as checkDupRuntime,
  maxDuration as checkDupMaxDuration,
} from "@/app/api/import/check-duplicates/route";
import {
  POST as cleanupTempPost,
  runtime as cleanupRuntime,
  maxDuration as cleanupMaxDuration,
} from "@/app/api/import/cleanup-temp/route";
import { ImageLightbox } from "@/components/media/ImageLightbox";
import { ImportImageEditor } from "@/components/import/ImportImageEditor";

const I18nWrapper = I18nProvider as React.ComponentType<{
  defaultLocale?: "vi" | "en";
  children?: React.ReactNode;
}>;

const USER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_USER_ID = "99999999-9999-4999-8999-999999999999";
const SET_ID = "22222222-2222-4222-8222-222222222222";

const VALID_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

describe("V3.3 Batch Import Security & Anti-XSS Guards", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimitStore();
    mockRequireAuth.mockResolvedValue({
      supabase: {},
      user: { id: USER_ID },
    });
    mockRequireStudySetAccess.mockResolvedValue({
      studySet: { id: SET_ID, owner_id: USER_ID },
      role: "owner",
      canRead: true,
      canEdit: true,
      isOwner: true,
      canClone: true,
    });
    mockEnforceRateLimit.mockResolvedValue(null);
    mockFetchExistingFingerprints.mockResolvedValue({
      fingerprints: [],
      fingerprintToIds: new Map(),
      existingSummaries: [],
    });
    mockCleanupTempObjects.mockResolvedValue(undefined);
  });

  afterEach(() => {
    resetRateLimitStore();
  });

  describe("POST /api/import/check-duplicates", () => {
    it("declares runtime='nodejs' and maxDuration=60 with ZERO @/lib/import barrel imports", () => {
      expect(checkDupRuntime).toBe("nodejs");
      expect(checkDupMaxDuration).toBe(60);

      const src = fs.readFileSync(
        path.resolve(process.cwd(), "src/app/api/import/check-duplicates/route.ts"),
        "utf8",
      );
      expect(src).not.toMatch(/from\s+["']@\/lib\/import(?:\/index)?["']/);
    });

    it("rejects unauthenticated requests with 401 and unauthorized studySetId with 403", async () => {
      mockRequireAuth.mockRejectedValueOnce(
        new AppError("UNAUTHORIZED", "Authentication required.", 401),
      );
      const res401 = await checkDuplicatesPost(
        new Request("http://localhost/api/import/check-duplicates", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ studySetId: SET_ID, candidates: [] }),
        }),
      );
      expect(res401.status).toBe(401);

      mockRequireStudySetAccess.mockRejectedValueOnce(
        new AppError("FORBIDDEN", "No edit access.", 403),
      );
      const res403 = await checkDuplicatesPost(
        new Request("http://localhost/api/import/check-duplicates", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ studySetId: SET_ID, candidates: [] }),
        }),
      );
      expect(res403.status).toBe(403);
    });

    it("rejects invalid Zod inputs with 400 and enforces RATE_LIMITS.IMPORT_DUP_CHECK (429)", async () => {
      const res400 = await checkDuplicatesPost(
        new Request("http://localhost/api/import/check-duplicates", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ studySetId: "not-a-uuid", candidates: [] }),
        }),
      );
      expect(res400.status).toBe(400);

      mockEnforceRateLimit.mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { code: "RATE_LIMITED" } }), {
          status: 429,
          headers: { "Retry-After": "60" },
        }),
      );
      const res429 = await checkDuplicatesPost(
        new Request("http://localhost/api/import/check-duplicates", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ studySetId: SET_ID, candidates: [] }),
        }),
      );
      expect(res429.status).toBe(429);
      expect(mockEnforceRateLimit).toHaveBeenCalledWith(
        expect.any(Request),
        RATE_LIMITS.IMPORT_DUP_CHECK,
        USER_ID,
      );
    });
  });

  describe("POST /api/import/cleanup-temp", () => {
    it("declares runtime='nodejs' and maxDuration=60 with ZERO @/lib/import barrel imports", () => {
      expect(cleanupRuntime).toBe("nodejs");
      expect(cleanupMaxDuration).toBe(60);

      const src = fs.readFileSync(
        path.resolve(process.cwd(), "src/app/api/import/cleanup-temp/route.ts"),
        "utf8",
      );
      expect(src).not.toMatch(/from\s+["']@\/lib\/import(?:\/index)?["']/);
    });

    it("rejects unauthenticated (401), invalid Zod body (400), and enforces RATE_LIMITS.IMPORT_CLEANUP (429)", async () => {
      mockRequireAuth.mockRejectedValueOnce(
        new AppError("UNAUTHORIZED", "Authentication required.", 401),
      );
      const res401 = await cleanupTempPost(
        new Request("http://localhost/api/import/cleanup-temp", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ paths: [] }),
        }),
      );
      expect(res401.status).toBe(401);

      const res400 = await cleanupTempPost(
        new Request("http://localhost/api/import/cleanup-temp", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ paths: "invalid" }),
        }),
      );
      expect(res400.status).toBe(400);

      mockEnforceRateLimit.mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { code: "RATE_LIMITED" } }), {
          status: 429,
        }),
      );
      const res429 = await cleanupTempPost(
        new Request("http://localhost/api/import/cleanup-temp", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ paths: [] }),
        }),
      );
      expect(res429.status).toBe(429);
      expect(mockEnforceRateLimit).toHaveBeenCalledWith(
        expect.any(Request),
        RATE_LIMITS.IMPORT_CLEANUP,
        USER_ID,
      );
    });

    it("strictly blocks path traversal, wrong-purpose paths, and cross-user tempPaths while cleaning owned import-media paths", async () => {
      const ownedValid = `${USER_ID}/import-media/img-abcdef01.png`;
      const res = await cleanupTempPost(
        new Request("http://localhost/api/import/cleanup-temp", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            paths: [
              `../${OTHER_USER_ID}/import-media/img-1.png`,
              `${USER_ID}/import-media/../other.png`,
              `/${USER_ID}/import-media/abs.png`,
              `${OTHER_USER_ID}/import-media/foreign.png`,
              `${USER_ID}/import/source-doc.docx`,
              `${USER_ID}/avatar/pic.png`,
              ownedValid,
              ownedValid, // duplicate deduplicated
            ],
          }),
        }),
      );

      expect(res.status).toBe(200);
      const json = (await res.json()) as { data: { cleanedCount: number } };
      expect(json.data.cleanedCount).toBe(1);
      expect(mockCleanupTempObjects).toHaveBeenCalledTimes(1);
      expect(mockCleanupTempObjects).toHaveBeenCalledWith({}, [ownedValid]);
    });
  });

  describe("ImageLightbox & ImportImageEditor URL / MIME XSS Hardening", () => {
    it("blocks image/svg+xml, javascript:, and data:text/html while permitting safe raster base64 data URLs", () => {
      const unsafeUrls = [
        "data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9ImFsZXJ0KDEpIi8+",
        "data:image/svg+xml,<svg onload=alert(1)/>",
        "javascript:alert(document.cookie)",
        "data:text/html,<script>alert(1)</script>",
      ];

      for (const badUrl of unsafeUrls) {
        const { container, unmount } = render(
          React.createElement(
            I18nWrapper,
            { defaultLocale: "vi" },
            React.createElement(ImageLightbox, {
              open: true,
              onOpenChange: vi.fn(),
              images: [{ id: "bad", src: badUrl, alt: "bad" }],
            }),
          ),
        );
        expect(container.querySelector("img")).toBeNull();
        unmount();
      }

      // Safe raster data URL allowed in ImageLightbox
      render(
        React.createElement(
          I18nWrapper,
          { defaultLocale: "vi" },
          React.createElement(ImageLightbox, {
            open: true,
            onOpenChange: vi.fn(),
            images: [{ id: "good", src: VALID_PNG_DATA_URL, alt: "good-png" }],
          }),
        ),
      );
      const renderedImg = document.body.querySelector('img[alt="good-png"]');
      expect(renderedImg).not.toBeNull();
      expect(renderedImg?.getAttribute("src")).toBe(VALID_PNG_DATA_URL);
    });

    it("ImportImageEditor rejects image/svg+xml & disguised SVG payloads and blocks unsafe preview URLs", async () => {
      const onChange = vi.fn();
      const { container } = render(
        React.createElement(
          I18nWrapper,
          { defaultLocale: "vi" },
          React.createElement(ImportImageEditor, {
            locale: "vi",
            maxItems: 3,
            onChange,
            items: [
              {
                id: "bad-svg",
                rId: "bad-svg",
                fileName: "xss.svg",
                mimeType: "image/svg+xml",
                ext: "svg",
                byteLength: 100,
                previewPath: "javascript:alert(1)",
                dataUrl: "data:image/svg+xml;base64,PHN2Zy8+",
                previewUrl: "data:text/html,<script>alert(1)</script>",
                anchorType: "inline",
              },
            ],
          }),
        ),
      );

      expect(container.querySelector("img")).toBeNull();

      const svgFile = new File(
        ['<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'],
        "disguised.png",
        { type: "image/png" },
      );
      const addInput = container.querySelector('input[type="file"]') as HTMLInputElement;
      const { fireEvent, waitFor } = await import("@testing-library/react");
      fireEvent.change(addInput, { target: { files: [svgFile] } });

      await waitFor(() => {
        expect(mockToastError).toHaveBeenCalled();
      });
      expect(onChange).not.toHaveBeenCalled();

      // Also verify direct validator
      const svgBytes = new TextEncoder().encode('<svg onload="alert(1)"/>');
      expect(validateImageUpload(svgBytes, "x.svg", "image/svg+xml").valid).toBe(false);
    });
  });

  describe("Parser & Archive Bomb / Macro / XXE Protections Preserved", () => {
    it("blocks .doc, .xls, .docm, .xlsm, XXE XML, and ZIP entry/ratio bombs", async () => {
      for (const bad of ["legacy.doc", "legacy.xls", "macro.docm", "macro.xlsm"]) {
        const res = await validateImportFile(new Uint8Array([1, 2, 3, 4]), bad);
        expect(res.valid).toBe(false);
        if (!res.valid) {
          expect(res.code).toBe("FORBIDDEN_EXTENSION");
          expect(res.status).toBe(415);
        }
      }

      // XXE inside DOCX
      const xxeZip = new JSZip();
      xxeZip.file(
        "word/document.xml",
        `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><w:document><w:body><w:p><w:r><w:t>&xxe;</w:t></w:r></w:p></w:body></w:document>`,
      );
      const xxeBytes = await xxeZip.generateAsync({ type: "uint8array" });
      await expect(
        parseImportInput({ fileBytes: xxeBytes, fileName: "xxe.docx" }),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof ImportSecurityError && err.code === "XXE_FORBIDDEN",
      );

      // ZIP entry bomb (>500 non-media entries)
      const bombZip = new JSZip();
      for (let i = 0; i < 505; i += 1) {
        bombZip.file(`xl/worksheets/sheet${i}.xml`, "<worksheet/>");
      }
      const bombBytes = await bombZip.generateAsync({ type: "uint8array" });
      expect(await validateImportFile(bombBytes, "bomb.xlsx")).toMatchObject({
        valid: false,
        code: "ZIP_BOMB_ENTRIES",
      });
    });

    it("audits zero banned server parser or @/lib/import barrel leaks across client import components", () => {
      const clientFiles = [
        ...fs
          .readdirSync(path.resolve(process.cwd(), "src/components/import"))
          .map((f) => path.join("src/components/import", f)),
        "src/components/library/import-hub-view.tsx",
        "src/lib/import/batch-orchestrator.ts",
        "src/lib/import/batch-analysis-client.ts",
        "src/lib/import/batch-analysis.worker.ts",
        "src/lib/import/duplicate-detector.ts",
        "src/lib/import/review-classifier.ts",
      ];

      for (const rel of clientFiles) {
        const src = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
        expect(src, `${rel} leaks @/lib/import barrel`).not.toMatch(
          /from\s+["']@\/lib\/import(?:\/index)?["']/,
        );
        expect(src, `${rel} imports heavy server parser`).not.toMatch(
          /from\s+["'](?:jszip|exceljs|fast-xml-parser|pdfjs-dist|pdf-lib|papaparse)["']/,
        );
      }
    });
  });
});
