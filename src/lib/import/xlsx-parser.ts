import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import { extractImageDimensionsFromBytes } from "@/lib/media/validation";
import type { QuestionType } from "@/types/domain";
import type {
  ColumnMapping,
  ImportFormat,
  ImportValidationIssue,
  ParsedMediaAttachment,
  ParsedOption,
  ParsedQuestion,
} from "@/types/import";
import { isWaygroundHeaders } from "./detector";
import { detectSuspectedMissingImage } from "./media-diagnostics";
import {
  cleanHeaderLabel,
  colIndexToExcelLetter,
  deduplicateHeaders,
  mapTabularRowsToQuestions,
  resolveTabularCorrectIndices,
  suggestColumnMapping,
} from "./tabular-mapper";
import {
  generateStableId,
  indexToOptionLabel,
  sanitizeFileName,
  stripUtf8Bom,
} from "./text-utils";
import { inspectAndLoadZip, inspectRasterImageBytes } from "./zip-guard";

const MAX_PREVIEW_DATA_URL_TOTAL_BYTES = 10 * 1024 * 1024; // 10 MB inline preview cap

export interface ExtractedXlsxMedia {
  rId: string;
  fileName: string;
  mimeType: string;
  ext: string;
  byteLength: number;
  previewPath: string;
  dataUrl?: string;
  contentHash?: string;
  width?: number | null;
  height?: number | null;
}

export interface XlsxParserConfig {
  fileName?: string;
  sheetName?: string;
  hasHeaderRow?: boolean;
  headerRowCount?: 1 | 2;
  columnMapping?: ColumnMapping;
  defaultChapter?: string;
  defaultTags?: string[];
  defaultQuestionType?: QuestionType;
  preservePreviewDataUrls?: boolean;
}

export interface XlsxParseOutput {
  detectedFormat: Extract<ImportFormat, "xlsx_wayground" | "xlsx_generic">;
  sheetNames: string[];
  selectedSheet: string;
  headerRowCount: 1 | 2;
  detectedColumns: string[];
  sampleRows: string[][];
  suggestedMapping: ColumnMapping;
  questions: ParsedQuestion[];
  issues: ImportValidationIssue[];
  extractedMedia: ExtractedXlsxMedia[];
}

interface ParsedMergeRange {
  startCol: number;
  startRow: number;
  endCol: number;
  endRow: number;
}

interface SheetImagePlacement {
  excelRow: number;
  excelCol: number;
  tlRowCoord: number;
  tlColCoord: number;
  imgIdx: number;
  spansMultipleRows: boolean;
  attachment: ParsedMediaAttachment;
  isBroken: boolean;
}

function excelLettersToColNumber(letters: string): number {
  let col = 0;
  const upper = letters.toUpperCase();
  for (let i = 0; i < upper.length; i += 1) {
    col = col * 26 + (upper.charCodeAt(i) - 64);
  }
  return col;
}

function parseMergeRange(range: string): ParsedMergeRange | null {
  const match = /^([A-Za-z]+)(\d+):([A-Za-z]+)(\d+)$/.exec(range.trim());
  if (!match) return null;
  const startCol = excelLettersToColNumber(match[1]);
  const startRow = Number.parseInt(match[2], 10);
  const endCol = excelLettersToColNumber(match[3]);
  const endRow = Number.parseInt(match[4], 10);
  if (
    Number.isNaN(startRow) ||
    Number.isNaN(endRow) ||
    startCol <= 0 ||
    endCol <= 0
  ) {
    return null;
  }
  return {
    startCol: Math.min(startCol, endCol),
    startRow: Math.min(startRow, endRow),
    endCol: Math.max(startCol, endCol),
    endRow: Math.max(startRow, endRow),
  };
}

const KNOWN_SUBHEADER_REGEX =
  /^(?:nội\s*dung|noi\s*dung|giải\s*thích|giai\s*thich|text|content|explanation|note|ghi\s*chú|ghi\s*chu|hình\s*ảnh|hinh\s*anh|image|link)$/i;

/**
 * Extract plain string value from any ExcelJS cell type (primitive, richText, formula, hyperlink).
 * Strips stray interior U+FEFF characters and normalizes Unicode to NFC.
 */
function cellValueToString(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return stripUtf8Bom(value).normalize("NFC");
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "object") {
    if ("richText" in value && Array.isArray(value.richText)) {
      return stripUtf8Bom(
        value.richText.map((part) => part.text ?? "").join(""),
      ).normalize("NFC");
    }
    if ("text" in value && typeof value.text === "string") {
      return stripUtf8Bom(value.text).normalize("NFC");
    }
    if ("result" in value && value.result !== undefined) {
      return cellValueToString(value.result as ExcelJS.CellValue);
    }
    if ("hyperlink" in value && typeof value.hyperlink === "string") {
      return stripUtf8Bom(value.hyperlink);
    }
  }
  return stripUtf8Bom(String(value)).normalize("NFC");
}

function detectMergedTwoRowHeader(
  row1Number: number,
  row2Number: number,
  row1: readonly string[],
  row2: readonly string[],
  merges: readonly ParsedMergeRange[],
  maxCols: number,
): { isTwoRow: boolean; verticalMergeCols: Set<number> } {
  const verticalMergeCols = new Set<number>();
  if (row2Number !== row1Number + 1) {
    return { isTwoRow: false, verticalMergeCols };
  }

  for (const m of merges) {
    if (
      m.startRow <= row1Number &&
      m.endRow >= row2Number &&
      m.startCol === m.endCol
    ) {
      verticalMergeCols.add(m.startCol);
    }
  }

  const horizontalMerges = merges.filter(
    (m) => m.startRow === row1Number && m.endRow === row1Number && m.endCol > m.startCol,
  );

  // Case 1: Explicit ExcelJS horizontal merges in Row 1 with distinct subheaders in Row 2
  if (horizontalMerges.length > 0) {
    let distinctSubheaderCells = 0;
    let conciseSubheaderCells = 0;
    let knownSubheaderHits = 0;

    for (const m of horizontalMerges) {
      const topLabel = cleanHeaderLabel(row1[m.startCol - 1] ?? "").toLowerCase();
      for (let c = m.startCol; c <= Math.min(m.endCol, maxCols); c += 1) {
        const sub = cleanHeaderLabel(row2[c - 1] ?? "");
        if (!sub) continue;
        if (sub.toLowerCase() !== topLabel) {
          distinctSubheaderCells += 1;
          if (sub.length <= 80) conciseSubheaderCells += 1;
          if (KNOWN_SUBHEADER_REGEX.test(sub)) knownSubheaderHits += 1;
        }
      }
    }

    if (
      distinctSubheaderCells >= 2 &&
      conciseSubheaderCells === distinctSubheaderCells &&
      (knownSubheaderHits >= 1 || verticalMergeCols.size >= 1 || horizontalMerges.length >= 2)
    ) {
      return { isTwoRow: true, verticalMergeCols };
    }
  }

  // Case 2: Unmerged/re-saved institutional 2-row header where Row 1 repeats identical
  // adjacent labels and Row 2 contains known subheader pairs (e.g. "Nội dung" / "Giải thích")
  let repeatedAdjacentKnownSubheaders = 0;
  for (let c = 1; c < maxCols; c += 1) {
    const leftTop = cleanHeaderLabel(row1[c - 1] ?? "");
    const rightTop = cleanHeaderLabel(row1[c] ?? "");
    const leftSub = cleanHeaderLabel(row2[c - 1] ?? "");
    const rightSub = cleanHeaderLabel(row2[c] ?? "");
    if (
      leftTop &&
      leftTop.toLowerCase() === rightTop.toLowerCase() &&
      leftSub &&
      rightSub &&
      leftSub.toLowerCase() !== rightSub.toLowerCase() &&
      KNOWN_SUBHEADER_REGEX.test(leftSub) &&
      KNOWN_SUBHEADER_REGEX.test(rightSub)
    ) {
      repeatedAdjacentKnownSubheaders += 1;
    }
  }

  if (repeatedAdjacentKnownSubheaders >= 2) {
    return { isTwoRow: true, verticalMergeCols };
  }

  return { isTwoRow: false, verticalMergeCols };
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  }
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function foldHeader(raw: string): string {
  return cleanHeaderLabel(raw)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/\s+/g, " ")
    .trim();
}

function isExplanationSubheader(folded: string): boolean {
  return /\b(?:giai thich|explanation|note|ghi chu)\b/.test(folded);
}

function stripSubcolLabel(folded: string): string {
  return folded
    .replace(/^\[[a-z]+\]\s*/i, "")
    .replace(/\s*\[[a-z]+\]\s*$/i, "")
    .replace(/\s*[—–\-:|]\s*(?:noi dung|text|content)\s*$/, "")
    .trim();
}

function buildHeaderIndexLookup(headers: readonly string[]): Map<string, number> {
  const map = new Map<string, number>();
  headers.forEach((h, i) => {
    const cleaned = cleanHeaderLabel(h);
    if (h && !map.has(h)) map.set(h, i);
    if (cleaned && !map.has(cleaned)) map.set(cleaned, i);
    const lower = cleaned.toLowerCase();
    if (lower && !map.has(lower)) map.set(lower, i);
  });
  return map;
}

function resolveColIndex(
  lookup: Map<string, number>,
  colName: string | null | undefined,
): number {
  if (!colName) return -1;
  const exact = lookup.get(colName);
  if (exact !== undefined) return exact;
  const cleaned = cleanHeaderLabel(colName);
  return lookup.get(cleaned) ?? lookup.get(cleaned.toLowerCase()) ?? -1;
}

function findImageColumnIndex(headers: readonly string[]): number {
  return headers.findIndex((h) => {
    const f = foldHeader(h);
    if (isExplanationSubheader(f)) return false;
    const base = stripSubcolLabel(f);
    return (
      base === "image link" ||
      base === "image url" ||
      base === "image" ||
      base === "question image" ||
      base === "hinh anh" ||
      base === "link anh" ||
      base === "anh minh hoa" ||
      base === "anh cau hoi" ||
      base === "hinh minh hoa"
    );
  });
}

function extractWorksheetImagePlacements(
  workbook: ExcelJS.Workbook,
  worksheet: ExcelJS.Worksheet,
  selectedSheet: string,
  preservePreviewDataUrls: boolean,
  globalIssues: ImportValidationIssue[],
): {
  placements: SheetImagePlacement[];
  extractedMedia: ExtractedXlsxMedia[];
} {
  const rawImages = typeof worksheet.getImages === "function" ? worksheet.getImages() : [];
  const mediaList = Array.isArray(workbook.model?.media) ? workbook.model.media : [];

  const placements: SheetImagePlacement[] = [];
  const extractedByRId = new Map<string, ExtractedXlsxMedia>();
  const dataUrlCache = new Map<string, string>();
  let previewDataUrlBytesUsed = 0;
  let previewBudgetWarned = false;

  rawImages.forEach((img, imgIdx) => {
    const range = img.range as
      | {
          tl?: {
            col?: number;
            row?: number;
            nativeCol?: number;
            nativeRow?: number;
            nativeColOff?: number;
            nativeRowOff?: number;
          };
          br?: {
            col?: number;
            row?: number;
            nativeCol?: number;
            nativeRow?: number;
            nativeColOff?: number;
            nativeRowOff?: number;
          } | null;
        }
      | undefined;

    const tl = range?.tl;
    if (!tl) return;
    const br = range?.br ?? null;

    const tlNativeRow = Math.floor(tl.nativeRow ?? tl.row ?? 0);
    const tlNativeCol = Math.floor(tl.nativeCol ?? tl.col ?? 0);
    const tlRowCoord = typeof tl.row === "number" ? tl.row : tlNativeRow;
    const tlColCoord = typeof tl.col === "number" ? tl.col : tlNativeCol;

    let excelRow = Math.max(1, tlNativeRow + 1);
    let excelCol = Math.max(0, tlNativeCol);
    let spansMultipleRows = false;

    if (br) {
      const brRowCoord = typeof br.row === "number" ? br.row : (br.nativeRow ?? tlRowCoord);
      const brColCoord = typeof br.col === "number" ? br.col : (br.nativeCol ?? tlColCoord);
      excelRow = Math.max(1, Math.floor((tlRowCoord + brRowCoord) / 2) + 1);
      excelCol = Math.max(0, Math.floor((tlColCoord + brColCoord) / 2));

      const brNativeRow = Math.floor(br.nativeRow ?? brRowCoord);
      const brRowOff = br.nativeRowOff ?? 0;
      const effectiveBrRow =
        brRowOff === 0 && brNativeRow > tlNativeRow ? brNativeRow - 1 : brNativeRow;
      spansMultipleRows = effectiveBrRow > tlNativeRow;
    }

    const cellRef = `${colIndexToExcelLetter(excelCol)}${excelRow}`;
    const sourceAnchor = {
      sheetName: selectedSheet,
      row: excelRow,
      col: excelCol,
      cellRef,
    };

    const rawId = img.imageId;
    const numericId =
      typeof rawId === "number" ? rawId : Number.parseInt(String(rawId ?? ""), 10);
    const mediaItem =
      (Number.isFinite(numericId) && numericId >= 0 ? mediaList[numericId] : undefined) ??
      mediaList.find(
        (m) => String((m as { index?: unknown }).index) === String(rawId),
      );

    const mediaKey = String(rawId ?? imgIdx);
    const rId = `xlsx-img-${mediaKey}`;

    if (!mediaItem || !mediaItem.buffer) {
      const missingName = sanitizeFileName(
        mediaItem?.name
          ? `${mediaItem.name}.${mediaItem.extension || "bin"}`
          : `xlsx-image-${imgIdx + 1}.bin`,
      );
      placements.push({
        excelRow,
        excelCol,
        tlRowCoord,
        tlColCoord,
        imgIdx,
        spansMultipleRows,
        isBroken: true,
        attachment: {
          id: generateStableId(),
          rId,
          fileName: missingName,
          mimeType: "application/octet-stream",
          ext: "bin",
          byteLength: 0,
          previewPath: "",
          anchorType: spansMultipleRows ? "floating" : "inline",
          ambiguous: spansMultipleRows ? true : undefined,
          status: "broken",
          errorReason: `Missing embedded Excel image buffer at ${cellRef}.`,
          sourceAnchor,
        },
      });
      return;
    }

    const rawBuf: unknown = mediaItem.buffer;
    let mediaBytes: Uint8Array;
    if (rawBuf instanceof Uint8Array) {
      mediaBytes = new Uint8Array(
        rawBuf.buffer,
        rawBuf.byteOffset,
        rawBuf.byteLength,
      );
    } else if (rawBuf instanceof ArrayBuffer) {
      mediaBytes = new Uint8Array(rawBuf);
    } else if (ArrayBuffer.isView(rawBuf)) {
      mediaBytes = new Uint8Array(
        rawBuf.buffer,
        rawBuf.byteOffset,
        rawBuf.byteLength,
      );
    } else {
      mediaBytes = new Uint8Array(0);
    }
    const declaredExt = (mediaItem.extension ?? "").toLowerCase();
    const check = inspectRasterImageBytes(
      mediaBytes,
      declaredExt === "svg" ? "image/svg+xml" : undefined,
    );

    const rawBaseName = mediaItem.name || `xlsx-image-${imgIdx + 1}`;
    const hasExt = /\.[a-z0-9]{2,5}$/i.test(rawBaseName);

    if (!check.valid || !check.mime || !check.ext) {
      const badExt = declaredExt || "bin";
      const badName = sanitizeFileName(hasExt ? rawBaseName : `${rawBaseName}.${badExt}`);
      const reason = check.reason ?? "Unsupported or corrupt embedded image.";
      placements.push({
        excelRow,
        excelCol,
        tlRowCoord,
        tlColCoord,
        imgIdx,
        spansMultipleRows,
        isBroken: true,
        attachment: {
          id: generateStableId(),
          rId,
          fileName: badName,
          mimeType: "application/octet-stream",
          ext: badExt,
          byteLength: mediaBytes.byteLength,
          previewPath: "",
          anchorType: spansMultipleRows ? "floating" : "inline",
          ambiguous: spansMultipleRows ? true : undefined,
          status: "broken",
          errorReason: reason,
          sourceAnchor,
        },
      });
      return;
    }

    const safeFileName = sanitizeFileName(
      hasExt ? rawBaseName : `${rawBaseName}.${check.ext}`,
    );
    const previewPath = `/xlsx-media/${safeFileName}`;
    const existingExtracted = extractedByRId.get(rId);

    let contentHash = existingExtracted?.contentHash;
    let width = existingExtracted?.width ?? null;
    let height = existingExtracted?.height ?? null;
    let dataUrl = existingExtracted ? dataUrlCache.get(rId) : undefined;

    if (!existingExtracted) {
      contentHash = createHash("sha256").update(mediaBytes).digest("hex");
      const dims = extractImageDimensionsFromBytes(mediaBytes);
      width = dims?.width ?? null;
      height = dims?.height ?? null;

      if (preservePreviewDataUrls) {
        if (
          previewDataUrlBytesUsed + mediaBytes.byteLength <=
          MAX_PREVIEW_DATA_URL_TOTAL_BYTES
        ) {
          dataUrl = `data:${check.mime};base64,${bytesToBase64(mediaBytes)}`;
          previewDataUrlBytesUsed += mediaBytes.byteLength;
          dataUrlCache.set(rId, dataUrl);
        } else if (!previewBudgetWarned) {
          previewBudgetWarned = true;
          globalIssues.push({
            id: generateStableId(),
            code: "MEDIA_PREVIEW_BUDGET_EXCEEDED",
            severity: "warning",
            message:
              "Embedded Excel images exceeded the 10 MB inline preview cap; remaining images can be uploaded manually in the Question Editor after import.",
          });
        }
      }

      extractedByRId.set(rId, {
        rId,
        fileName: safeFileName,
        mimeType: check.mime,
        ext: check.ext,
        byteLength: mediaBytes.byteLength,
        previewPath,
        dataUrl,
        contentHash,
        width,
        height,
      });
    }

    placements.push({
      excelRow,
      excelCol,
      tlRowCoord,
      tlColCoord,
      imgIdx,
      spansMultipleRows,
      isBroken: false,
      attachment: {
        id: generateStableId(),
        rId,
        fileName: safeFileName,
        mimeType: check.mime,
        ext: check.ext,
        byteLength: mediaBytes.byteLength,
        previewPath,
        dataUrl,
        contentHash,
        width,
        height,
        status: "valid",
        anchorType: spansMultipleRows ? "floating" : "inline",
        ambiguous: spansMultipleRows ? true : undefined,
        sourceAnchor,
      },
    });
  });

  // Sort deterministically by (tl.row / nativeRow, tl.col / nativeCol, imgIdx)
  placements.sort(
    (a, b) =>
      a.tlRowCoord - b.tlRowCoord ||
      a.tlColCoord - b.tlColCoord ||
      a.imgIdx - b.imgIdx,
  );

  return {
    placements,
    extractedMedia: Array.from(extractedByRId.values()),
  };
}

/**
 * Deterministic XLSX parser using `exceljs` after full ZIP/OOXML security inspection.
 * Auto-detects 2-row merged institutional Vietnamese/English headers and Wayground/Quizizz
 * templates, extracts cell-anchored embedded images, guarantees globally unique column labels,
 * and supports custom ColumnMapping.
 */
export async function parseXlsxBuffer(
  bytes: Uint8Array,
  config: XlsxParserConfig = {},
): Promise<XlsxParseOutput> {
  // 1. Run archive bomb, magic bytes, macro, streaming cap, and XXE guards BEFORE ExcelJS load!
  await inspectAndLoadZip(bytes, "xlsx");

  const workbook = new ExcelJS.Workbook();
  // Create a clean ArrayBuffer slice so ExcelJS works identically in Node and jsdom
  const arrayBuffer = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  await workbook.xlsx.load(arrayBuffer);

  const sheetNames = workbook.worksheets.map((ws) => ws.name);
  if (sheetNames.length === 0) {
    return {
      detectedFormat: "xlsx_generic",
      sheetNames: [],
      selectedSheet: "",
      headerRowCount: 1,
      detectedColumns: [],
      sampleRows: [],
      suggestedMapping: { prompt: null, correctAnswer: null },
      questions: [],
      issues: [
        {
          id: generateStableId(),
          code: "INVALID_FORMAT",
          severity: "error",
          message: "Workbook contains no worksheets.",
        },
      ],
      extractedMedia: [],
    };
  }

  const selectedSheet =
    config.sheetName && sheetNames.includes(config.sheetName)
      ? config.sheetName
      : sheetNames[0];

  const worksheet = workbook.getWorksheet(selectedSheet)!;
  const globalIssues: ImportValidationIssue[] = [];
  const preservePreviewDataUrls = Boolean(config.preservePreviewDataUrls);
  const { placements, extractedMedia } = extractWorksheetImagePlacements(
    workbook,
    worksheet,
    selectedSheet,
    preservePreviewDataUrls,
    globalIssues,
  );

  const rawRows: Array<{ rowNumber: number; values: string[] }> = [];
  let maxCols = 0;

  worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    const colCount = Math.max(row.cellCount, maxCols);
    const rowValues: string[] = [];
    let lastNonEmptyCol = 0;
    for (let c = 1; c <= colCount; c += 1) {
      const val = cellValueToString(row.getCell(c).value).trim();
      rowValues.push(val);
      if (val.length > 0) {
        lastNonEmptyCol = c;
      }
    }
    if (lastNonEmptyCol > 0) {
      if (lastNonEmptyCol > maxCols) maxCols = lastNonEmptyCol;
      rawRows.push({ rowNumber, values: rowValues });
    }
  });

  if (rawRows.length === 0 && placements.length === 0) {
    return {
      detectedFormat: "xlsx_generic",
      sheetNames,
      selectedSheet,
      headerRowCount: 1,
      detectedColumns: [],
      sampleRows: [],
      suggestedMapping: { prompt: null, correctAnswer: null },
      questions: [],
      issues: [
        ...globalIssues,
        {
          id: generateStableId(),
          code: "INVALID_FORMAT",
          severity: "error",
          message: `Worksheet "${selectedSheet}" is empty.`,
        },
      ],
      extractedMedia,
    };
  }

  const hasHeaderRow = config.hasHeaderRow ?? true;
  if (rawRows.length === 0 && placements.length > 0 && hasHeaderRow) {
    return {
      detectedFormat: "xlsx_generic",
      sheetNames,
      selectedSheet,
      headerRowCount: 1,
      detectedColumns: [],
      sampleRows: [],
      suggestedMapping: { prompt: null, correctAnswer: null },
      questions: [],
      issues: [
        ...globalIssues,
        {
          id: generateStableId(),
          code: "INVALID_FORMAT",
          severity: "error",
          message: `Worksheet "${selectedSheet}" is empty.`,
        },
      ],
      extractedMedia,
    };
  }

  if (rawRows.length === 0 && placements.length > 0 && !hasHeaderRow) {
    maxCols = Math.max(...placements.map((p) => p.excelCol + 1), 1);
  }

  // Normalize all rows to uniform `maxCols` width
  const normalizedRows = rawRows.map((r) => ({
    rowNumber: r.rowNumber,
    values: Array.from({ length: maxCols }, (_, idx) => r.values[idx] ?? ""),
  }));

  const rawMerges = Array.isArray(worksheet.model?.merges)
    ? (worksheet.model.merges as string[])
    : [];
  const parsedMerges = rawMerges
    .map(parseMergeRange)
    .filter((m): m is ParsedMergeRange => m !== null);

  let headerRowCount: 1 | 2 = 1;
  let headers: string[];
  let nonEmptyDataRows: Array<{ rowNumber: number; values: string[] }>;
  let lastHeaderExcelRow = 0;

  if (!hasHeaderRow) {
    headers = Array.from({ length: maxCols }, (_, idx) => `Column ${idx + 1}`);
    nonEmptyDataRows = normalizedRows;
  } else {
    const first = normalizedRows[0];
    const second = normalizedRows[1];

    const autoDetection =
      second !== undefined
        ? detectMergedTwoRowHeader(
            first.rowNumber,
            second.rowNumber,
            first.values,
            second.values,
            parsedMerges,
            maxCols,
          )
        : { isTwoRow: false, verticalMergeCols: new Set<number>() };

    const useTwoRows =
      second !== undefined &&
      (config.headerRowCount === 2 ||
        (config.headerRowCount === undefined && autoDetection.isTwoRow));

    if (useTwoRows && second) {
      headerRowCount = 2;
      lastHeaderExcelRow = second.rowNumber;
      const compositeHeaders: string[] = [];
      for (let c = 1; c <= maxCols; c += 1) {
        const top = cleanHeaderLabel(first.values[c - 1] ?? "");
        const sub = cleanHeaderLabel(second.values[c - 1] ?? "");
        if (
          autoDetection.verticalMergeCols.has(c) ||
          !sub ||
          sub.toLowerCase() === top.toLowerCase()
        ) {
          compositeHeaders.push(top || `Column ${c}`);
        } else if (top) {
          compositeHeaders.push(`${top} — ${sub}`);
        } else {
          compositeHeaders.push(sub);
        }
      }
      headers = deduplicateHeaders(compositeHeaders);
      nonEmptyDataRows = normalizedRows.slice(2);
    } else {
      headerRowCount = 1;
      lastHeaderExcelRow = first.rowNumber;
      headers = deduplicateHeaders(first.values);
      nonEmptyDataRows = normalizedRows.slice(1);
    }
  }

  const detectedFormat: Extract<ImportFormat, "xlsx_wayground" | "xlsx_generic"> =
    isWaygroundHeaders(headers) ? "xlsx_wayground" : "xlsx_generic";

  const suggestedMapping =
    rawRows.length === 0 && !hasHeaderRow
      ? { prompt: headers[0] ?? null, correctAnswer: null }
      : suggestColumnMapping(headers);
  const mappingToUse = config.columnMapping ?? suggestedMapping;

  const dataRows = nonEmptyDataRows.map((r) => r.values);
  const mapped = mapTabularRowsToQuestions({
    headers,
    rows: dataRows,
    mapping: mappingToUse,
    defaultChapter: config.defaultChapter,
    defaultTags: config.defaultTags,
    defaultQuestionType: config.defaultQuestionType,
  });
  globalIssues.push(...mapped.issues);

  const headerLookup = buildHeaderIndexLookup(headers);
  const promptColIdx = resolveColIndex(headerLookup, mappingToUse.prompt);
  const imageLinkColIdx = findImageColumnIndex(headers);
  const explanationColIdx = resolveColIndex(headerLookup, mappingToUse.explanation);
  const correctColIdx = resolveColIndex(headerLookup, mappingToUse.correctAnswer);
  const optionColIndices = [
    resolveColIndex(headerLookup, mappingToUse.optionA),
    resolveColIndex(headerLookup, mappingToUse.optionB),
    resolveColIndex(headerLookup, mappingToUse.optionC),
    resolveColIndex(headerLookup, mappingToUse.optionD),
    resolveColIndex(headerLookup, mappingToUse.optionE),
    resolveColIndex(headerLookup, mappingToUse.optionF),
  ];

  // Group image placements by 1-based Excel row (preserving sorted order)
  const placementsByRow = new Map<number, SheetImagePlacement[]>();
  for (const p of placements) {
    if (p.excelRow <= lastHeaderExcelRow) {
      if (p.isBroken) {
        globalIssues.push({
          id: generateStableId(),
          code: "BROKEN_OR_MISSING_IMAGE",
          severity: "warning",
          message: `Broken or missing embedded Excel image (${p.attachment.fileName}) at ${p.attachment.sourceAnchor?.cellRef ?? `row ${p.excelRow}`}: ${p.attachment.errorReason ?? "unavailable"}`,
        });
      }
      continue;
    }
    const bucket = placementsByRow.get(p.excelRow);
    if (bucket) {
      bucket.push(p);
    } else {
      placementsByRow.set(p.excelRow, [p]);
    }
  }

  const resolvedFileName = config.fileName
    ? sanitizeFileName(config.fileName)
    : "workbook.xlsx";

  const attachImagesToRowQuestion = (
    q: ParsedQuestion,
    rowNumber: number,
    rowCells: readonly string[] | null,
  ): ParsedQuestion => {
    const rowImages = placementsByRow.get(rowNumber) ?? [];
    const validRowImages = rowImages.filter((p) => !p.isBroken);
    const brokenRowImages = rowImages.filter((p) => p.isBroken);

    const promptAdds: ParsedMediaAttachment[] = [];
    const explanationAdds: ParsedMediaAttachment[] = [];
    const optionAddsBySlot = new Map<number, ParsedMediaAttachment[]>();
    const unmappedFiles: string[] = [];
    const multiRowFiles: string[] = [];

    for (const p of validRowImages) {
      if (p.spansMultipleRows) {
        multiRowFiles.push(p.attachment.fileName);
      }

      const optSlot = optionColIndices.indexOf(p.excelCol);
      if (p.excelCol === promptColIdx || p.excelCol === imageLinkColIdx) {
        promptAdds.push(p.attachment);
      } else if (optSlot !== -1) {
        const list = optionAddsBySlot.get(optSlot);
        if (list) {
          list.push(p.attachment);
        } else {
          optionAddsBySlot.set(optSlot, [p.attachment]);
        }
      } else if (p.excelCol === explanationColIdx) {
        explanationAdds.push(p.attachment);
      } else {
        // Unmapped column on a question row -> attach to promptMedia with ambiguous flag
        unmappedFiles.push(p.attachment.fileName);
        promptAdds.push({
          ...p.attachment,
          ambiguous: true,
        });
      }
    }

    if (promptAdds.length > 0) {
      q.promptMedia = [...(q.promptMedia ?? []), ...promptAdds];
    }
    if (explanationAdds.length > 0) {
      q.explanationMedia = [...(q.explanationMedia ?? []), ...explanationAdds];
    }

    // Handle options alignment & image-only options cleanly
    if (optionAddsBySlot.size > 0) {
      const hasImageOnlySlot = Array.from(optionAddsBySlot.keys()).some((slotIdx) => {
        const cIdx = optionColIndices[slotIdx];
        const cellText = rowCells && cIdx >= 0 ? (rowCells[cIdx] ?? "").trim() : "";
        return cellText.length === 0;
      });

      if (hasImageOnlySlot) {
        const rebuiltOptions: ParsedOption[] = [];
        for (let slot = 0; slot < optionColIndices.length; slot += 1) {
          const cIdx = optionColIndices[slot];
          if (cIdx < 0) continue;
          const cellText = rowCells ? (rowCells[cIdx] ?? "").trim() : "";
          const slotMedia = optionAddsBySlot.get(slot) ?? [];
          if (!cellText && slotMedia.length === 0) continue;
          const existingMatch = q.options.find(
            (o) => cellText && o.content.trim() === cellText,
          );
          rebuiltOptions.push({
            id: existingMatch?.id ?? generateStableId(),
            label: indexToOptionLabel(rebuiltOptions.length),
            content: cellText,
            isCorrect: false,
            imageUrl: existingMatch?.imageUrl ?? null,
            media: slotMedia.length > 0 ? slotMedia : existingMatch?.media,
            detectedBy: [],
          });
        }

        const rawCorrect =
          rowCells && correctColIdx >= 0 ? (rowCells[correctColIdx] ?? "").trim() : "";
        const resolved = resolveTabularCorrectIndices(rawCorrect, rebuiltOptions);
        const correctSet = new Set(resolved.indices);

        q.options = rebuiltOptions.map((opt, idx) => ({
          ...opt,
          isCorrect: correctSet.has(idx),
          detectedBy: correctSet.has(idx) ? ["column_mapping"] : [],
        }));
        q.acceptedAnswers = undefined;
        q.issues = q.issues.filter((i) => i.code !== "INVALID_CORRECT_ANSWER");
        if (resolved.invalidTokens.length > 0) {
          q.issues.push({
            id: generateStableId(),
            code: "INVALID_CORRECT_ANSWER",
            severity: "error",
            questionIndex: q.index,
            message: `Row ${rowNumber}: Correct answer "${rawCorrect}" does not resolve to a valid option (invalid: ${resolved.invalidTokens.join(", ")}).`,
          });
        }
        q.detectedBy = resolved.indices.length > 0 ? ["column_mapping"] : ["none"];
        if (q.questionType === "short_answer" || q.questionType === "flashcard") {
          q.questionType =
            resolved.indices.length > 1 ? "multiple_choice" : "single_choice";
        } else if (resolved.indices.length > 1) {
          q.questionType = "multiple_choice";
        }
      } else {
        for (const [slotIdx, mediaList] of optionAddsBySlot.entries()) {
          const targetLabel = indexToOptionLabel(slotIdx);
          const opt = q.options.find((o) => o.label === targetLabel);
          if (opt) {
            opt.media = [...(opt.media ?? []), ...mediaList];
          } else {
            q.options.push({
              id: generateStableId(),
              label: targetLabel,
              content: "",
              isCorrect: false,
              media: mediaList,
              detectedBy: [],
            });
          }
        }
      }
    }

    // Broken images on this row
    if (brokenRowImages.length > 0) {
      q.brokenMedia = [
        ...(q.brokenMedia ?? []),
        ...brokenRowImages.map((p) => p.attachment),
      ];
      const brokenNames = Array.from(
        new Set(brokenRowImages.map((p) => p.attachment.fileName)),
      );
      q.issues.push({
        id: generateStableId(),
        code: "BROKEN_OR_MISSING_IMAGE",
        severity: "warning",
        questionIndex: q.index,
        message: `Row ${rowNumber}: Broken or missing embedded Excel image (${brokenNames.join(", ")}).`,
        details: brokenRowImages
          .map((p) => `${p.attachment.fileName}: ${p.attachment.errorReason ?? "unavailable"}`)
          .join("; "),
      });
    }

    // Ambiguous placement warning
    const allRowAttachments = [
      ...(q.promptMedia ?? []),
      ...(q.explanationMedia ?? []),
      ...q.options.flatMap((o) => o.media ?? []),
    ];
    if (allRowAttachments.some((m) => m.ambiguous)) {
      q.ambiguousMedia = true;
      const ambNames = Array.from(
        new Set([...multiRowFiles, ...unmappedFiles]),
      );
      if (!q.issues.some((i) => i.code === "AMBIGUOUS_MEDIA_MAPPING")) {
        q.issues.push({
          id: generateStableId(),
          code: "AMBIGUOUS_MEDIA_MAPPING",
          severity: "warning",
          questionIndex: q.index,
          message: `Row ${rowNumber}: Embedded Excel image (${ambNames.join(", ") || "image"}) spans multiple rows or an unmapped column. Review placement before importing.`,
        });
      }
    }

    // Promote to image_choice when >= 2 image-only options exist (or all >=2 options have media)
    const optionsWithMediaCount = q.options.filter(
      (o) => Boolean(o.imageUrl) || (o.media !== undefined && o.media.length > 0),
    ).length;
    const imageOnlyOptionsCount = q.options.filter(
      (o) =>
        o.content.trim().length === 0 &&
        (Boolean(o.imageUrl) || (o.media !== undefined && o.media.length > 0)),
    ).length;
    if (
      q.options.length >= 2 &&
      (imageOnlyOptionsCount >= 2 ||
        (optionsWithMediaCount >= 2 && optionsWithMediaCount === q.options.length))
    ) {
      q.questionType = "image_choice";
    }

    q.source = {
      fileName: resolvedFileName,
      questionIndexInFile: q.index + 1,
      rowNumber,
      sheetName: selectedSheet,
      sourceFormat: detectedFormat,
    };

    return q;
  };

  const combinedRows: Array<{ rowNumber: number; question: ParsedQuestion }> = [];
  const nonEmptyRowNumbers = new Set<number>();

  mapped.questions.forEach((q, idx) => {
    const rowEntry = nonEmptyDataRows[idx];
    const rowNumber = rowEntry ? rowEntry.rowNumber : lastHeaderExcelRow + idx + 1;
    nonEmptyRowNumbers.add(rowNumber);
    combinedRows.push({
      rowNumber,
      question: attachImagesToRowQuestion(q, rowNumber, rowEntry?.values ?? null),
    });
  });

  // Synthesize image-only rows for rows below header that have anchored images but empty text cells
  const imageOnlyRowNumbers = Array.from(placementsByRow.keys())
    .filter((rn) => rn > lastHeaderExcelRow && !nonEmptyRowNumbers.has(rn))
    .sort((a, b) => a - b);

  for (const rowNumber of imageOnlyRowNumbers) {
    const synth: ParsedQuestion = {
      tempId: generateStableId(),
      index: 0,
      chapter: config.defaultChapter ?? null,
      questionType: config.defaultQuestionType ?? "single_choice",
      prompt: "",
      promptImageUrl: null,
      explanation: null,
      hint: null,
      difficulty: "medium",
      tags: config.defaultTags ? [...config.defaultTags] : [],
      options: [],
      detectedBy: ["none"],
      issues: [],
    };
    combinedRows.push({
      rowNumber,
      question: attachImagesToRowQuestion(synth, rowNumber, null),
    });
  }

  combinedRows.sort((a, b) => a.rowNumber - b.rowNumber);

  const finalQuestions = combinedRows.map(({ rowNumber, question }, idx) => {
    const missingDiag = detectSuspectedMissingImage(question);
    const updatedIssues = question.issues.map((iss) => ({
      ...iss,
      questionIndex: idx,
    }));

    if (missingDiag.suspected) {
      question.suspectedMissingImage = true;
      question.suspectedMissingImageReason = missingDiag.reason;
      updatedIssues.push({
        id: generateStableId(),
        code: "SUSPECTED_MISSING_IMAGE",
        severity: "warning",
        questionIndex: idx,
        message:
          missingDiag.reason ??
          `Row ${rowNumber}: Question mentions visual content ("${missingDiag.matchedPhrase ?? "figure"}") but has no attached image.`,
      });
    }

    return {
      ...question,
      index: idx,
      issues: updatedIssues,
      source: {
        fileName: resolvedFileName,
        questionIndexInFile: idx + 1,
        rowNumber,
        sheetName: selectedSheet,
        sourceFormat: detectedFormat,
      },
    };
  });

  return {
    detectedFormat,
    sheetNames,
    selectedSheet,
    headerRowCount,
    detectedColumns: headers,
    sampleRows: dataRows.slice(0, 5),
    suggestedMapping,
    questions: finalQuestions,
    issues: globalIssues,
    extractedMedia,
  };
}
