import { createHash } from "node:crypto";
import { extractImageDimensionsFromBytes } from "@/lib/media/validation";
import type {
  AnswerDetectionSource,
  AnswerRule,
  AnswerRuleMode,
  ImportFormat,
  ImportValidationIssue,
  OptionFormattingMeta,
  ParsedMediaAttachment,
  ParsedOption,
  ParsedQuestion,
} from "@/types/import";
import {
  matchInlineAnswerLine,
  matchOptionLine,
  matchQuestionHeader,
} from "./eduquiz-parser";
import { detectSuspectedMissingImage } from "./media-diagnostics";
import {
  mapTabularRowsToQuestions,
  resolveTabularCorrectIndices,
  suggestColumnMapping,
} from "./tabular-mapper";
import {
  generateStableId,
  getFileExtension,
  indexToOptionLabel,
  matchChapterHeader,
  matchExplanationLine,
  matchHintLine,
  normalizeText,
  optionLabelToIndex,
  sanitizeFileName,
  stripUtf8Bom,
} from "./text-utils";
import {
  applyEndAnswerKeyToQuestions,
  END_ANSWER_KEY_HEADER_REGEX,
  parseEndAnswerKeyBlock,
} from "./word-answer-key-parser";
import {
  assertNoXxeDeclarations,
  createSafeXmlParser,
  inspectAndLoadZip,
  inspectRasterImageBytes,
  MAX_UNCOMPRESSED_BYTES,
  readSafeZipEntryBytes,
  readSafeZipTextEntry,
} from "./zip-guard";

type XmlNode = Record<string, unknown>;

const MAX_PREVIEW_DATA_URL_TOTAL_BYTES = 10 * 1024 * 1024; // 10 MB total raster preview cap

export interface ExtractedDocxMedia {
  rId: string;
  fileName: string;
  mimeType: string;
  ext: string;
  byteLength: number;
  bytes: Uint8Array;
  previewPath: string;
  dataUrl?: string;
  contentHash?: string;
  width?: number | null;
  height?: number | null;
}

export interface DocxParserConfig {
  fileName?: string;
  answerRule?: AnswerRule;
  defaultChapter?: string;
  defaultTags?: string[];
  /**
   * When true (legacy mode without media preview), strips temporary `/docx-media/*` URLs
   * to `null` and emits a non-fatal `EMBEDDED_IMAGE_SKIPPED` warning instead of saving broken 404 URLs.
   */
  stripUnuploadedMedia?: boolean;
  /**
   * V3 Multimedia mode: preserves safe raster preview `dataUrl` on `promptMedia` / `option.media`
   * so Import Preview can display, remove, and reassign images before uploading them to Storage
   * during `/api/import/commit`. Keeps raw `/docx-media/*` out of `promptImageUrl`/`imageUrl`.
   */
  preservePreviewDataUrls?: boolean;
}

export interface DocxParseOutput {
  questions: ParsedQuestion[];
  issues: ImportValidationIssue[];
  extractedMedia: ExtractedDocxMedia[];
  ruleUsed: AnswerRule;
}

interface RunFormat {
  bold: boolean;
  underline: boolean;
  highlight: string | null;
  shading: string | null;
  fontColor: string | null;
}

interface DocxRun {
  text: string;
  format: RunFormat;
}

interface DocxImageRef {
  rId: string;
  anchorType: "inline" | "floating";
  alt?: string;
  lineOffset: number;
  isExternalLink?: boolean;
}

interface DocxParagraph {
  text: string;
  runs: DocxRun[];
  mediaRefs: ParsedMediaAttachment[];
  mediaLineOffsets: number[];
  brokenRefs: ParsedMediaAttachment[];
  brokenLineOffsets: number[];
  paragraphShading: string | null;
  numId: string | null;
  ilvl: number;
}

interface StyleDef {
  styleId: string;
  basedOn: string | null;
  rPr: Partial<RunFormat>;
  pShading: string | null;
}

interface NumberingLevelDef {
  numFmt: string;
  lvlText: string;
  start: number;
}

interface NumberingCatalog {
  abstractLevels: Map<string, Map<number, NumberingLevelDef>>;
  numToAbstract: Map<string, string>;
  numStartOverrides: Map<string, Map<number, number>>;
}

const DEFAULT_PRIORITY_ORDER: Exclude<AnswerRuleMode, "auto">[] = [
  "inline_answer_key",
  "end_answer_key",
  "asterisk_prefix",
  "docx_highlight",
  "docx_font_color",
  "docx_bold",
  "docx_underline",
];

// --- Preserve-Order XML Helpers ---

function getTagName(node: XmlNode): string | null {
  for (const key of Object.keys(node)) {
    if (key !== ":@" && key !== "#text") {
      return key;
    }
  }
  return null;
}

function getChildren(node: XmlNode, tagName?: string): XmlNode[] {
  const key = tagName ?? getTagName(node);
  if (!key) return [];
  const val = node[key];
  return Array.isArray(val) ? (val as XmlNode[]) : [];
}

function getAttrs(node: XmlNode): Record<string, string> {
  const raw = node[":@"];
  if (raw && typeof raw === "object") {
    return raw as Record<string, string>;
  }
  return {};
}

function findFirstChild(children: XmlNode[], tagName: string): XmlNode | undefined {
  return children.find((child) => Object.prototype.hasOwnProperty.call(child, tagName));
}

function findAllChildren(children: XmlNode[], tagName: string): XmlNode[] {
  return children.filter((child) => Object.prototype.hasOwnProperty.call(child, tagName));
}

function normalizeHexColor(raw: string | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^#/, "").toUpperCase();
  if (
    !cleaned ||
    cleaned === "AUTO" ||
    cleaned === "NONE" ||
    cleaned === "000000" ||
    cleaned === "000001"
  ) {
    return null;
  }
  if (/^[0-9A-F]{6}$/.test(cleaned)) {
    return cleaned;
  }
  return null;
}

function normalizeShadingFill(raw: string | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^#/, "").toUpperCase();
  if (
    !cleaned ||
    cleaned === "AUTO" ||
    cleaned === "NONE" ||
    cleaned === "FFFFFF" ||
    cleaned === "000000"
  ) {
    return null;
  }
  if (/^[0-9A-F]{6}$/.test(cleaned)) {
    return cleaned;
  }
  return null;
}

function parseRunProperties(rPrNode: XmlNode | undefined): Partial<RunFormat> {
  const fmt: Partial<RunFormat> = {};
  if (!rPrNode) return fmt;
  const children = getChildren(rPrNode, "w:rPr");

  // Bold: <w:b/> or <w:b w:val="true|1"/> vs <w:b w:val="0|false"/>
  const bNode = findFirstChild(children, "w:b");
  if (bNode) {
    const val = getAttrs(bNode)["@_w:val"];
    if (val === "0" || val === "false" || val === "off") {
      fmt.bold = false;
    } else {
      fmt.bold = true;
    }
  }

  // Underline: <w:u w:val="single|double|thick|..."/> vs <w:u w:val="none"/>
  const uNode = findFirstChild(children, "w:u");
  if (uNode) {
    const val = (getAttrs(uNode)["@_w:val"] ?? "single").toLowerCase();
    fmt.underline = val !== "none" && val !== "false" && val !== "0";
  }

  // Highlight: <w:highlight w:val="yellow|green|..."/>
  const hlNode = findFirstChild(children, "w:highlight");
  if (hlNode) {
    const val = (getAttrs(hlNode)["@_w:val"] ?? "").toLowerCase();
    fmt.highlight = val && val !== "none" ? val : null;
  }

  // Run shading: <w:shd w:fill="FFFF00"/>
  const shdNode = findFirstChild(children, "w:shd");
  if (shdNode) {
    fmt.shading = normalizeShadingFill(getAttrs(shdNode)["@_w:fill"]);
  }

  // Font color: <w:color w:val="FF0000"/>
  const colorNode = findFirstChild(children, "w:color");
  if (colorNode) {
    fmt.fontColor = normalizeHexColor(getAttrs(colorNode)["@_w:val"]);
  }

  return fmt;
}

function parseStylesXml(xml: string | null): {
  docDefaults: RunFormat;
  styles: Map<string, StyleDef>;
} {
  const docDefaults: RunFormat = {
    bold: false,
    underline: false,
    highlight: null,
    shading: null,
    fontColor: null,
  };
  const styles = new Map<string, StyleDef>();
  if (!xml) return { docDefaults, styles };

  assertNoXxeDeclarations(xml);
  const parser = createSafeXmlParser({ preserveOrder: true });
  const parsed = parser.parse(xml) as XmlNode[];

  const stylesRoot = findFirstChild(parsed, "w:styles");
  if (!stylesRoot) return { docDefaults, styles };
  const rootChildren = getChildren(stylesRoot, "w:styles");

  // Parse docDefaults
  const docDefaultsNode = findFirstChild(rootChildren, "w:docDefaults");
  if (docDefaultsNode) {
    const rPrDefault = findFirstChild(
      getChildren(docDefaultsNode, "w:docDefaults"),
      "w:rPrDefault",
    );
    if (rPrDefault) {
      const rPr = findFirstChild(getChildren(rPrDefault, "w:rPrDefault"), "w:rPr");
      Object.assign(docDefaults, parseRunProperties(rPr));
    }
  }

  for (const styleNode of findAllChildren(rootChildren, "w:style")) {
    const attrs = getAttrs(styleNode);
    const styleId = attrs["@_w:styleId"];
    if (!styleId) continue;

    const children = getChildren(styleNode, "w:style");
    const basedOnNode = findFirstChild(children, "w:basedOn");
    const basedOn = basedOnNode ? (getAttrs(basedOnNode)["@_w:val"] ?? null) : null;

    const rPrNode = findFirstChild(children, "w:rPr");
    const pPrNode = findFirstChild(children, "w:pPr");
    let pShading: string | null = null;
    if (pPrNode) {
      const shdNode = findFirstChild(getChildren(pPrNode, "w:pPr"), "w:shd");
      if (shdNode) {
        pShading = normalizeShadingFill(getAttrs(shdNode)["@_w:fill"]);
      }
    }

    styles.set(styleId, {
      styleId,
      basedOn,
      rPr: parseRunProperties(rPrNode),
      pShading,
    });
  }

  return { docDefaults, styles };
}

function resolveStyleFormat(
  styleId: string | null,
  styles: Map<string, StyleDef>,
  base: RunFormat,
): { format: RunFormat; pShading: string | null } {
  const chain: StyleDef[] = [];
  const visited = new Set<string>();
  let currentId = styleId;

  while (currentId && !visited.has(currentId)) {
    visited.add(currentId);
    const def = styles.get(currentId);
    if (!def) break;
    chain.unshift(def);
    currentId = def.basedOn;
  }

  const format: RunFormat = { ...base };
  let pShading: string | null = null;
  for (const def of chain) {
    if (def.rPr.bold !== undefined) format.bold = def.rPr.bold;
    if (def.rPr.underline !== undefined) format.underline = def.rPr.underline;
    if (def.rPr.highlight !== undefined) format.highlight = def.rPr.highlight;
    if (def.rPr.shading !== undefined) format.shading = def.rPr.shading;
    if (def.rPr.fontColor !== undefined) format.fontColor = def.rPr.fontColor;
    if (def.pShading !== null) pShading = def.pShading;
  }
  return { format, pShading };
}

function parseNumberingXml(xml: string | null): NumberingCatalog {
  const catalog: NumberingCatalog = {
    abstractLevels: new Map(),
    numToAbstract: new Map(),
    numStartOverrides: new Map(),
  };
  if (!xml) return catalog;

  assertNoXxeDeclarations(xml);
  const parser = createSafeXmlParser({ preserveOrder: true });
  const parsed = parser.parse(xml) as XmlNode[];
  const numRoot = findFirstChild(parsed, "w:numbering");
  if (!numRoot) return catalog;
  const rootChildren = getChildren(numRoot, "w:numbering");

  for (const absNode of findAllChildren(rootChildren, "w:abstractNum")) {
    const absId = getAttrs(absNode)["@_w:abstractNumId"];
    if (!absId) continue;
    const lvlMap = new Map<number, NumberingLevelDef>();
    for (const lvlNode of findAllChildren(getChildren(absNode, "w:abstractNum"), "w:lvl")) {
      const ilvl = Number.parseInt(getAttrs(lvlNode)["@_w:ilvl"] ?? "0", 10);
      const lvlChildren = getChildren(lvlNode, "w:lvl");
      const numFmtNode = findFirstChild(lvlChildren, "w:numFmt");
      const lvlTextNode = findFirstChild(lvlChildren, "w:lvlText");
      const startNode = findFirstChild(lvlChildren, "w:start");
      lvlMap.set(ilvl, {
        numFmt: numFmtNode ? (getAttrs(numFmtNode)["@_w:val"] ?? "decimal") : "decimal",
        lvlText: lvlTextNode ? (getAttrs(lvlTextNode)["@_w:val"] ?? "%1.") : "%1.",
        start: startNode ? Number.parseInt(getAttrs(startNode)["@_w:val"] ?? "1", 10) : 1,
      });
    }
    catalog.abstractLevels.set(absId, lvlMap);
  }

  for (const numNode of findAllChildren(rootChildren, "w:num")) {
    const numId = getAttrs(numNode)["@_w:numId"];
    if (!numId) continue;
    const numChildren = getChildren(numNode, "w:num");
    const absRef = findFirstChild(numChildren, "w:abstractNumId");
    if (absRef) {
      const absId = getAttrs(absRef)["@_w:val"];
      if (absId) catalog.numToAbstract.set(numId, absId);
    }
    const overrides = new Map<number, number>();
    for (const ov of findAllChildren(numChildren, "w:lvlOverride")) {
      const ilvl = Number.parseInt(getAttrs(ov)["@_w:ilvl"] ?? "0", 10);
      const startOv = findFirstChild(getChildren(ov, "w:lvlOverride"), "w:startOverride");
      if (startOv) {
        const startVal = Number.parseInt(getAttrs(startOv)["@_w:val"] ?? "1", 10);
        if (!Number.isNaN(startVal)) overrides.set(ilvl, startVal);
      }
    }
    if (overrides.size > 0) {
      catalog.numStartOverrides.set(numId, overrides);
    }
  }

  return catalog;
}

function formatNumberingValue(value: number, numFmt: string): string {
  switch (numFmt) {
    case "upperLetter":
      return String.fromCharCode(65 + ((value - 1) % 26));
    case "lowerLetter":
      return String.fromCharCode(97 + ((value - 1) % 26));
    case "bullet":
      return "";
    default:
      return String(value);
  }
}

interface RelationshipEntry {
  target: string;
  type: string;
  targetMode: string;
}

function parseRelationshipsXml(xml: string | null): Map<string, RelationshipEntry> {
  const rels = new Map<string, RelationshipEntry>();
  if (!xml) return rels;

  assertNoXxeDeclarations(xml);
  const parser = createSafeXmlParser({ preserveOrder: true });
  const parsed = parser.parse(xml) as XmlNode[];
  const root = findFirstChild(parsed, "Relationships");
  if (!root) return rels;

  for (const relNode of findAllChildren(getChildren(root, "Relationships"), "Relationship")) {
    const attrs = getAttrs(relNode);
    const id = attrs["@_Id"];
    const target = attrs["@_Target"];
    if (id && target) {
      rels.set(id, {
        target,
        type: attrs["@_Type"] ?? "",
        targetMode: attrs["@_TargetMode"] ?? "",
      });
    }
  }
  return rels;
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

/**
 * Recursively find embedded image relationship IDs (`<a:blip r:embed="rIdX"/>`
 * or `<v:imagedata r:id="rIdX"/>`) while distinguishing inline (`wp:inline`)
 * vs floating (`wp:anchor` / absolute-positioned VML) placements, capturing alt text,
 * honoring `mc:AlternateContent` (`mc:Choice` first, `mc:Fallback` only if 0 refs),
 * and descending into textboxes/shapes (`w:txbxContent`, `wps:txbx`, `v:textbox`).
 */
function extractImageRefs(
  nodes: XmlNode[],
  acc: DocxImageRef[],
  anchorType: "inline" | "floating" = "inline",
  altHolder: { alt?: string } = {},
  lineOffset = 0,
): void {
  for (const node of nodes) {
    const tag = getTagName(node);
    if (!tag) continue;
    const attrs = getAttrs(node);

    let nextAnchor = anchorType;
    let nextAltHolder = altHolder;

    if (tag === "mc:AlternateContent") {
      const altChildren = getChildren(node, tag);
      const choiceNodes = findAllChildren(altChildren, "mc:Choice");
      const fallbackNodes = findAllChildren(altChildren, "mc:Fallback");
      const countBefore = acc.length;
      for (const choice of choiceNodes) {
        extractImageRefs(
          getChildren(choice, "mc:Choice"),
          acc,
          nextAnchor,
          nextAltHolder,
          lineOffset,
        );
      }
      if (acc.length === countBefore) {
        for (const fb of fallbackNodes) {
          extractImageRefs(
            getChildren(fb, "mc:Fallback"),
            acc,
            nextAnchor,
            nextAltHolder,
            lineOffset,
          );
        }
      }
      continue;
    }

    if (tag === "wp:anchor") {
      nextAnchor = "floating";
      nextAltHolder = {};
    } else if (tag === "wp:inline") {
      nextAnchor = "inline";
      nextAltHolder = {};
    } else if (tag === "v:shape") {
      const style = (attrs["@_style"] ?? "").toLowerCase();
      if (style.includes("position:absolute")) {
        nextAnchor = "floating";
      }
      if (attrs["@_alt"]) {
        nextAltHolder = { alt: attrs["@_alt"].trim().slice(0, 300) };
      }
    } else if (tag === "wp:docPr") {
      const descr = (attrs["@_descr"] ?? "").trim();
      const title = (attrs["@_title"] ?? "").trim();
      const name = (attrs["@_name"] ?? "").trim();
      const candidate = descr || title || name;
      if (candidate) {
        altHolder.alt = candidate.slice(0, 300);
      }
    } else if (tag === "a:blip") {
      const embed = attrs["@_r:embed"];
      const link = attrs["@_r:link"];
      const rId = embed ?? link;
      if (rId) {
        acc.push({
          rId,
          anchorType: nextAnchor,
          alt: nextAltHolder.alt,
          lineOffset,
          isExternalLink: !embed && Boolean(link),
        });
      }
    } else if (tag === "v:imagedata") {
      const rid = attrs["@_r:id"] ?? attrs["@_r:pict"] ?? attrs["@_o:relid"];
      if (rid) {
        acc.push({
          rId: rid,
          anchorType: nextAnchor,
          alt: nextAltHolder.alt ?? (attrs["@_o:title"]?.trim() || undefined),
          lineOffset,
        });
      }
    }

    const children = getChildren(node, tag);
    if (children.length > 0) {
      extractImageRefs(children, acc, nextAnchor, nextAltHolder, lineOffset);
    }
  }
}

function mergeFormat(base: RunFormat, override: Partial<RunFormat>): RunFormat {
  return {
    bold: override.bold !== undefined ? override.bold : base.bold,
    underline: override.underline !== undefined ? override.underline : base.underline,
    highlight: override.highlight !== undefined ? override.highlight : base.highlight,
    shading: override.shading !== undefined ? override.shading : base.shading,
    fontColor: override.fontColor !== undefined ? override.fontColor : base.fontColor,
  };
}

function extractParagraphRuns(
  nodes: XmlNode[],
  paragraphBaseFmt: RunFormat,
  styles: Map<string, StyleDef>,
  runs: DocxRun[],
  imageRefs: DocxImageRef[],
  lineState: { lineOffset: number } = { lineOffset: 0 },
): void {
  for (const node of nodes) {
    const tag = getTagName(node);
    if (!tag) continue;
    if (tag === "w:r") {
      const rChildren = getChildren(node, "w:r");
      const rPrNode = findFirstChild(rChildren, "w:rPr");
      let runFmt = paragraphBaseFmt;

      if (rPrNode) {
        const rPrChildren = getChildren(rPrNode, "w:rPr");
        const rStyleNode = findFirstChild(rPrChildren, "w:rStyle");
        if (rStyleNode) {
          const rStyleId = getAttrs(rStyleNode)["@_w:val"] ?? null;
          runFmt = resolveStyleFormat(rStyleId, styles, runFmt).format;
        }
        runFmt = mergeFormat(runFmt, parseRunProperties(rPrNode));
      }

      let runText = "";
      for (const rc of rChildren) {
        const rcTag = getTagName(rc);
        if (!rcTag) continue;
        if (rcTag === "w:t") {
          for (const tChild of getChildren(rc, "w:t")) {
            if (typeof tChild["#text"] === "string") {
              const part = tChild["#text"];
              runText += part;
              const nlMatches = part.match(/\r\n|\r|\n/g);
              if (nlMatches) {
                lineState.lineOffset += nlMatches.length;
              }
            }
          }
        } else if (rcTag === "w:tab") {
          runText += "\t";
        } else if (rcTag === "w:br" || rcTag === "w:cr") {
          runText += "\n";
          lineState.lineOffset += 1;
        } else if (rcTag === "w:drawing" || rcTag === "w:pict") {
          extractImageRefs(
            getChildren(rc, rcTag),
            imageRefs,
            "inline",
            {},
            lineState.lineOffset,
          );
        } else if (rcTag === "mc:AlternateContent") {
          extractImageRefs(
            [rc],
            imageRefs,
            "inline",
            {},
            lineState.lineOffset,
          );
        }
      }

      if (runText.length > 0) {
        runs.push({
          text: stripUtf8Bom(runText).normalize("NFC"),
          format: runFmt,
        });
      }
    } else if (tag === "mc:AlternateContent") {
      const altChildren = getChildren(node, tag);
      const choiceNodes = findAllChildren(altChildren, "mc:Choice");
      const fallbackNodes = findAllChildren(altChildren, "mc:Fallback");
      const runsBefore = runs.length;
      const imgsBefore = imageRefs.length;
      for (const choice of choiceNodes) {
        extractParagraphRuns(
          getChildren(choice, "mc:Choice"),
          paragraphBaseFmt,
          styles,
          runs,
          imageRefs,
          lineState,
        );
      }
      if (runs.length === runsBefore && imageRefs.length === imgsBefore) {
        for (const fb of fallbackNodes) {
          extractParagraphRuns(
            getChildren(fb, "mc:Fallback"),
            paragraphBaseFmt,
            styles,
            runs,
            imageRefs,
            lineState,
          );
        }
      } else if (imageRefs.length === imgsBefore) {
        for (const fb of fallbackNodes) {
          extractImageRefs(
            getChildren(fb, "mc:Fallback"),
            imageRefs,
            "inline",
            {},
            lineState.lineOffset,
          );
        }
      }
    } else if (tag === "w:drawing" || tag === "w:pict") {
      extractImageRefs(
        getChildren(node, tag),
        imageRefs,
        "inline",
        {},
        lineState.lineOffset,
      );
    } else if (
      tag === "w:hyperlink" ||
      tag === "w:ins" ||
      tag === "w:smartTag" ||
      tag === "w:sdt" ||
      tag === "w:sdtContent"
    ) {
      extractParagraphRuns(
        getChildren(node, tag),
        paragraphBaseFmt,
        styles,
        runs,
        imageRefs,
        lineState,
      );
    }
  }
}

function parseParagraphNode(
  pNode: XmlNode,
  docDefaults: RunFormat,
  styles: Map<string, StyleDef>,
  numbering: NumberingCatalog,
  numCounters: Map<string, number>,
  rIdToMedia: Map<string, ExtractedDocxMedia>,
  brokenMediaByRId: Map<string, { fileName: string; reason: string }>,
): DocxParagraph {
  const pChildren = getChildren(pNode, "w:p");
  const pPrNode = findFirstChild(pChildren, "w:pPr");

  let pStyleId: string | null = null;
  let pShading: string | null = null;
  let numId: string | null = null;
  let ilvl = 0;

  if (pPrNode) {
    const pPrChildren = getChildren(pPrNode, "w:pPr");
    const pStyleNode = findFirstChild(pPrChildren, "w:pStyle");
    if (pStyleNode) pStyleId = getAttrs(pStyleNode)["@_w:val"] ?? null;

    const shdNode = findFirstChild(pPrChildren, "w:shd");
    if (shdNode) pShading = normalizeShadingFill(getAttrs(shdNode)["@_w:fill"]);

    const numPrNode = findFirstChild(pPrChildren, "w:numPr");
    if (numPrNode) {
      const numPrChildren = getChildren(numPrNode, "w:numPr");
      const ilvlNode = findFirstChild(numPrChildren, "w:ilvl");
      const numIdNode = findFirstChild(numPrChildren, "w:numId");
      if (ilvlNode) ilvl = Number.parseInt(getAttrs(ilvlNode)["@_w:val"] ?? "0", 10) || 0;
      if (numIdNode) numId = getAttrs(numIdNode)["@_w:val"] ?? null;
    }
  }

  // Per ECMA-376 §17.3.1.29, <w:pPr><w:rPr> formats only the paragraph mark glyph,
  // NOT child <w:r> runs. Child runs inherit strictly from docDefaults -> pStyle -> rStyle -> w:r/w:rPr.
  const resolvedStyle = resolveStyleFormat(pStyleId, styles, docDefaults);
  const paragraphBaseFmt = resolvedStyle.format;
  const finalPShading = pShading ?? resolvedStyle.pShading;

  const runs: DocxRun[] = [];
  const imageRefs: DocxImageRef[] = [];
  extractParagraphRuns(pChildren, paragraphBaseFmt, styles, runs, imageRefs);

  // Resolve auto-numbering prefix if present and literal text doesn't already have it
  let rawText = runs.map((r) => r.text).join("");
  if (numId && rawText.trim().length > 0) {
    const absId = numbering.numToAbstract.get(numId);
    const lvlDef = absId ? numbering.abstractLevels.get(absId)?.get(ilvl) : undefined;
    if (lvlDef && lvlDef.numFmt !== "bullet") {
      // Reset deeper level counters under this numId
      for (const key of numCounters.keys()) {
        if (key.startsWith(`${numId}:`)) {
          const lvl = Number.parseInt(key.split(":")[1], 10);
          if (lvl > ilvl) numCounters.delete(key);
        }
      }
      const counterKey = `${numId}:${ilvl}`;
      const startVal =
        numbering.numStartOverrides.get(numId)?.get(ilvl) ?? lvlDef.start;
      const nextVal = numCounters.has(counterKey)
        ? numCounters.get(counterKey)! + 1
        : startVal;
      numCounters.set(counterKey, nextVal);

      const formattedNum = formatNumberingValue(nextVal, lvlDef.numFmt);
      if (formattedNum) {
        const prefix = lvlDef.lvlText.replace(/%\d+/g, formattedNum).trim() + " ";
        const alreadyHasPrefix =
          rawText.trimStart().startsWith(prefix.trim()) ||
          matchOptionLine(rawText.trimStart()) !== null ||
          matchQuestionHeader(rawText.trimStart()) !== null;
        if (!alreadyHasPrefix) {
          runs.unshift({ text: prefix, format: paragraphBaseFmt });
          rawText = prefix + rawText;
        }
      }
    }
  }

  const mediaRefs: ParsedMediaAttachment[] = [];
  const mediaLineOffsets: number[] = [];
  const brokenRefs: ParsedMediaAttachment[] = [];
  const brokenLineOffsets: number[] = [];

  for (const ref of imageRefs) {
    const extracted = !ref.isExternalLink ? rIdToMedia.get(ref.rId) : undefined;
    if (extracted) {
      mediaRefs.push({
        id: generateStableId(),
        rId: extracted.rId,
        fileName: extracted.fileName,
        mimeType: extracted.mimeType,
        ext: extracted.ext,
        byteLength: extracted.byteLength,
        previewPath: extracted.previewPath,
        dataUrl: extracted.dataUrl,
        contentHash: extracted.contentHash,
        width: extracted.width ?? null,
        height: extracted.height ?? null,
        status: "valid",
        anchorType: ref.anchorType,
        ambiguous: ref.anchorType === "floating" ? true : undefined,
        alt: ref.alt,
      });
      mediaLineOffsets.push(ref.lineOffset);
    } else {
      const brokenInfo = brokenMediaByRId.get(ref.rId);
      const fileName =
        brokenInfo?.fileName ??
        sanitizeFileName(ref.alt ? `${ref.alt}.bin` : `${ref.rId}.bin`);
      const extFromName = getFileExtension(fileName).replace(/^\./, "") || "bin";
      const errorReason =
        brokenInfo?.reason ??
        (ref.isExternalLink
          ? `External linked image (${ref.rId}) is not embedded inside the Word archive.`
          : `Missing or unresolved embedded image reference (${ref.rId}).`);
      brokenRefs.push({
        id: generateStableId(),
        rId: ref.rId,
        fileName,
        mimeType: "application/octet-stream",
        ext: extFromName,
        byteLength: 0,
        previewPath: "",
        anchorType: ref.anchorType,
        ambiguous: ref.anchorType === "floating" ? true : undefined,
        alt: ref.alt,
        status: "broken",
        errorReason,
      });
      brokenLineOffsets.push(ref.lineOffset);
    }
  }

  return {
    text: normalizeText(rawText),
    runs,
    mediaRefs,
    mediaLineOffsets,
    brokenRefs,
    brokenLineOffsets,
    paragraphShading: finalPShading,
    numId,
    ilvl,
  };
}

interface OptionFormattingAnalysis {
  meta: OptionFormattingMeta;
  /** Whether the option's content body (>=55% of non-space chars after label) is bold */
  bodyBold: boolean;
  /** Whether any non-whitespace run (including label) is bold */
  anyBold: boolean;
  /** Highlight or shading present on any non-whitespace run or paragraph */
  hasHighlight: boolean;
  highlightColor: string | null;
  /** Non-default font color present on non-whitespace runs */
  fontColor: string | null;
  /** Underline present on non-whitespace runs */
  hasUnderline: boolean;
}

function analyzeOptionFormatting(
  runs: readonly DocxRun[],
  paragraphShading: string | null,
): OptionFormattingAnalysis {
  let totalChars = 0;
  let boldChars = 0;
  let bodyTotalChars = 0;
  let bodyBoldChars = 0;
  let underlineChars = 0;

  let firstHighlight: string | null = null;
  let firstShading: string | null = paragraphShading;
  const colorCharCounts = new Map<string, number>();

  // Find character offset where the option label prefix ends (e.g. "A. " or "*B) ")
  const fullText = runs.map((r) => r.text).join("");
  const labelPrefixMatch = /^\s*(?:\*\s*)?(?:\([A-Ja-j]\)|[A-Ja-j]\s*[.)\]:\-])\s*/.exec(
    fullText,
  );
  const bodyStartOffset = labelPrefixMatch ? labelPrefixMatch[0].length : 0;

  let cursor = 0;
  for (const run of runs) {
    const runStart = cursor;
    cursor += run.text.length;

    const nonWsCount = run.text.replace(/\s+/g, "").length;
    if (nonWsCount === 0) continue;

    totalChars += nonWsCount;
    if (run.format.bold) boldChars += nonWsCount;
    if (run.format.underline) underlineChars += nonWsCount;
    if (!firstHighlight && run.format.highlight) firstHighlight = run.format.highlight;
    if (!firstShading && run.format.shading) firstShading = run.format.shading;
    if (run.format.fontColor) {
      colorCharCounts.set(
        run.format.fontColor,
        (colorCharCounts.get(run.format.fontColor) ?? 0) + nonWsCount,
      );
    }

    // Compute portion of run inside option body
    const overlapStart = Math.max(runStart, bodyStartOffset);
    if (overlapStart < cursor) {
      const bodySlice = run.text.slice(overlapStart - runStart);
      const bodyNonWs = bodySlice.replace(/\s+/g, "").length;
      if (bodyNonWs > 0) {
        bodyTotalChars += bodyNonWs;
        if (run.format.bold) bodyBoldChars += bodyNonWs;
      }
    }
  }

  // Pick dominant non-default font color if any
  let dominantColor: string | null = null;
  let maxColorChars = 0;
  for (const [hex, count] of colorCharCounts.entries()) {
    if (count > maxColorChars) {
      maxColorChars = count;
      dominantColor = hex;
    }
  }

  const bodyBold = bodyTotalChars > 0 && bodyBoldChars / bodyTotalChars >= 0.55;
  const anyBold = totalChars > 0 && boldChars > 0;
  const hasHighlight = Boolean(firstHighlight || firstShading);
  const hasUnderline = totalChars > 0 && underlineChars > 0;

  return {
    meta: {
      bold: bodyBold || anyBold,
      underline: hasUnderline,
      highlight: firstHighlight,
      shading: firstShading,
      fontColor: dominantColor,
    },
    bodyBold,
    anyBold,
    hasHighlight,
    highlightColor: firstHighlight ?? firstShading,
    fontColor: dominantColor,
    hasUnderline,
  };
}

interface DraftDocxOption {
  label: string;
  contentLines: string[];
  hasAsterisk: boolean;
  runs: DocxRun[];
  paragraphShading: string | null;
  imageUrl: string | null;
  media: ParsedMediaAttachment[];
}

interface DraftDocxQuestion {
  chapter: string | null;
  chapterIndex: number;
  localQuestionNumber: number | null;
  promptLines: string[];
  promptImageUrl: string | null;
  promptMedia: ParsedMediaAttachment[];
  options: DraftDocxOption[];
  inlineAnswerLetters: string[];
  explanationLines: string[];
  explanationMedia: ParsedMediaAttachment[];
  brokenMedia: ParsedMediaAttachment[];
  hintLines: string[];
  rawLines: string[];
}

const EMPTY_EXPLANATION_HEADER_REGEX =
  /^(?:Giải\s*thích|Giai\s*thich|Hướng\s*dẫn|Huong\s*dan|Explanation|Note|Ghi\s*chú|Ghi\s*chu|Lời\s*giải|Loi\s*giai)\s*[:\-–—]\s*$/i;

function finalizeDocxQuestion(
  draft: DraftDocxQuestion,
  globalIndex: number,
  rule: AnswerRule,
  config: DocxParserConfig,
  hasExtractedMedia: boolean,
): ParsedQuestion {
  const issues: ImportValidationIssue[] = [];
  const prompt = draft.promptLines.join("\n").trim();

  // Analyze formatting for each option
  const analyses = draft.options.map((opt) =>
    analyzeOptionFormatting(opt.runs, opt.paragraphShading),
  );

  // --- Baseline Subtraction ---
  // 1. Bold: check bodyBold first; if ALL options have bodyBold, subtract bold.
  //    If NO options have bodyBold, fall back to anyBold (e.g. only label "B." bolded) unless ALL have anyBold.
  const optionCount = draft.options.length;
  const bodyBoldCount = analyses.filter((a) => a.bodyBold).length;
  const anyBoldCount = analyses.filter((a) => a.anyBold).length;

  const boldLabels = new Set<string>();
  if (optionCount > 1) {
    if (bodyBoldCount > 0 && bodyBoldCount < optionCount) {
      analyses.forEach((a, i) => {
        if (a.bodyBold) boldLabels.add(draft.options[i].label);
      });
    } else if (bodyBoldCount === 0 && anyBoldCount > 0 && anyBoldCount < optionCount) {
      analyses.forEach((a, i) => {
        if (a.anyBold) boldLabels.add(draft.options[i].label);
      });
    }
    // If bodyBoldCount === optionCount (all options bold), boldLabels stays empty!
  }

  // 2. Highlight / Shading (with baseline subtraction & optional targetHighlightColors)
  const targetHighlights = rule.targetHighlightColors?.map((c) => c.toLowerCase());
  const matchingHighlightFlags = analyses.map((a) => {
    if (!a.hasHighlight) return false;
    if (!targetHighlights || targetHighlights.length === 0) return true;
    const hl = (a.meta.highlight ?? "").toLowerCase();
    const shd = (a.meta.shading ?? "").toLowerCase();
    return targetHighlights.includes(hl) || targetHighlights.includes(shd);
  });
  const highlightCount = matchingHighlightFlags.filter(Boolean).length;
  const highlightLabels = new Set<string>();
  if (optionCount > 1 && highlightCount > 0 && highlightCount < optionCount) {
    matchingHighlightFlags.forEach((flag, i) => {
      if (flag) highlightLabels.add(draft.options[i].label);
    });
  }

  // 3. Font Color (with baseline majority color subtraction & optional targetFontColors)
  const targetColors = rule.targetFontColors?.map((c) =>
    c.replace(/^#/, "").toUpperCase(),
  );
  const colorFreq = new Map<string, number>();
  for (const a of analyses) {
    const key = a.fontColor ?? "__DEFAULT__";
    colorFreq.set(key, (colorFreq.get(key) ?? 0) + 1);
  }
  // Baseline color is the majority color (if >= 50% of options share a color, ignore that color)
  let baselineColor = "__DEFAULT__";
  let maxFreq = 0;
  for (const [colorKey, freq] of colorFreq.entries()) {
    if (freq > maxFreq) {
      maxFreq = freq;
      baselineColor = colorKey;
    }
  }
  const colorLabels = new Set<string>();
  if (optionCount > 1 && maxFreq < optionCount) {
    analyses.forEach((a, i) => {
      const hex = a.fontColor;
      if (!hex) return;
      if (hex === baselineColor) return;
      if (targetColors && targetColors.length > 0 && !targetColors.includes(hex)) {
        return;
      }
      colorLabels.add(draft.options[i].label);
    });
  }

  // 4. Underline (with baseline subtraction)
  const underlineCount = analyses.filter((a) => a.hasUnderline).length;
  const underlineLabels = new Set<string>();
  if (optionCount > 1 && underlineCount > 0 && underlineCount < optionCount) {
    analyses.forEach((a, i) => {
      if (a.hasUnderline) underlineLabels.add(draft.options[i].label);
    });
  }

  // 5. Asterisk & Inline Answer Key
  const asteriskLabels = new Set<string>();
  for (const opt of draft.options) {
    if (opt.hasAsterisk) asteriskLabels.add(opt.label);
  }
  const inlineLabels = new Set<string>(draft.inlineAnswerLetters);

  // Collect enabled signals per AnswerRule
  const priorityOrder = rule.priorityOrder ?? DEFAULT_PRIORITY_ORDER;
  const enabledSignals: Exclude<AnswerRuleMode, "auto">[] =
    rule.mode === "auto"
      ? (rule.enabledSignals ?? DEFAULT_PRIORITY_ORDER)
      : [rule.mode];

  const signalSets = new Map<Exclude<AnswerRuleMode, "auto">, Set<string>>([
    ["inline_answer_key", inlineLabels],
    ["asterisk_prefix", asteriskLabels],
    ["docx_highlight", highlightLabels],
    ["docx_font_color", colorLabels],
    ["docx_bold", boldLabels],
    ["docx_underline", underlineLabels],
  ]);

  // Evaluate all enabled signals that produced >= 1 candidate
  const activeSignals: Array<{
    signal: Exclude<AnswerRuleMode, "auto">;
    labels: string[];
    signature: string;
  }> = [];

  for (const sig of priorityOrder) {
    if (!enabledSignals.includes(sig)) continue;
    const set = signalSets.get(sig);
    if (set && set.size > 0) {
      const sorted = Array.from(set).sort();
      activeSignals.push({
        signal: sig,
        labels: sorted,
        signature: sorted.join(","),
      });
    }
  }

  // Detect conflicts between enabled signals!
  let finalLabels = new Set<string>();
  const detectedBy: AnswerDetectionSource[] = [];

  if (activeSignals.length > 0) {
    const winner = activeSignals[0];
    finalLabels = new Set(winner.labels);
    detectedBy.push(winner.signal);

    const conflicting: string[] = [];
    for (let i = 1; i < activeSignals.length; i += 1) {
      const other = activeSignals[i];
      if (other.signature === winner.signature) {
        detectedBy.push(other.signal);
      } else {
        conflicting.push(`${other.signal}=[${other.signature}]`);
      }
    }

    if (conflicting.length > 0) {
      issues.push({
        id: generateStableId(),
        code: "ANSWER_SIGNAL_CONFLICT",
        severity: "warning",
        questionIndex: globalIndex,
        message: `Conflicting answer signals detected: ${winner.signal} (${winner.signature}) disagrees with ${conflicting.join(", ")}. Review and confirm the correct option.`,
        details: `${winner.signal}=[${winner.signature}] vs ${conflicting.join(", ")}`,
      });
    }
  }

  // Validate inline answer letters exist
  if (inlineLabels.size > 0 && draft.options.length > 0) {
    const labelSet = new Set(draft.options.map((o) => o.label));
    for (const letter of inlineLabels) {
      if (!labelSet.has(letter)) {
        const idx = optionLabelToIndex(letter);
        if (idx < 0 || idx >= draft.options.length) {
          issues.push({
            id: generateStableId(),
            code: "INVALID_CORRECT_ANSWER",
            severity: "error",
            questionIndex: globalIndex,
            message: `Inline answer key references non-existent option "${letter}".`,
          });
        }
      }
    }
  }

  const skippedMediaFiles: string[] = [];
  const preservePreviewDataUrls = Boolean(config.preservePreviewDataUrls);
  const stripLegacy = Boolean(config.stripUnuploadedMedia) && !preservePreviewDataUrls;

  const resolveOutputMediaUrl = (url: string | null): string | null => {
    if (!url) return null;
    if (stripLegacy && url.startsWith("/docx-media/")) {
      skippedMediaFiles.push(url.replace(/^\/docx-media\//, ""));
      return null;
    }
    if (preservePreviewDataUrls && url.startsWith("/docx-media/")) {
      // Keep raw `/docx-media/*` out of legacy DB URL column; preview & upload use `promptMedia`/`opt.media`
      return null;
    }
    return url;
  };

  const promptMedia: ParsedMediaAttachment[] = stripLegacy ? [] : draft.promptMedia;
  const explanationMedia: ParsedMediaAttachment[] = stripLegacy
    ? []
    : draft.explanationMedia;
  const brokenMedia: ParsedMediaAttachment[] = draft.brokenMedia;
  const promptImageUrl = resolveOutputMediaUrl(draft.promptImageUrl);

  const options: ParsedOption[] = draft.options.map((opt, idx) => {
    const label = opt.label || indexToOptionLabel(idx);
    const isCorrect = finalLabels.has(label);
    const optSources: AnswerDetectionSource[] = [];
    if (isCorrect) {
      for (const act of activeSignals) {
        if (act.labels.includes(label)) {
          optSources.push(act.signal);
        }
      }
    }
    const optMedia: ParsedMediaAttachment[] = stripLegacy ? [] : opt.media;
    return {
      id: generateStableId(),
      label,
      content: opt.contentLines.join("\n").trim(),
      isCorrect,
      imageUrl: resolveOutputMediaUrl(opt.imageUrl),
      media: optMedia.length > 0 ? optMedia : undefined,
      detectedBy: optSources,
      formatting: analyses[idx]?.meta,
    };
  });

  if (skippedMediaFiles.length > 0) {
    const uniqueNames = Array.from(new Set(skippedMediaFiles));
    issues.push({
      id: generateStableId(),
      code: "EMBEDDED_IMAGE_SKIPPED",
      severity: "warning",
      questionIndex: globalIndex,
      message: `Embedded Word image (${uniqueNames.join(", ")}) was not attached automatically. Upload it in the Question Editor after import if needed.`,
    });
  }

  if (brokenMedia.length > 0) {
    const brokenNames = Array.from(new Set(brokenMedia.map((m) => m.fileName)));
    issues.push({
      id: generateStableId(),
      code: "BROKEN_OR_MISSING_IMAGE",
      severity: "warning",
      questionIndex: globalIndex,
      message: `Broken or missing embedded Word image (${brokenNames.join(", ")}). Replace or remove it before importing.`,
      details: brokenMedia
        .map((m) => `${m.fileName}: ${m.errorReason ?? "unavailable"}`)
        .join("; "),
    });
  }

  // Flag floating (`wp:anchor`) images transparently so the user verifies placement before commit
  const floatingAttachments = [
    ...promptMedia.filter((m) => m.anchorType === "floating"),
    ...options.flatMap((o) => (o.media ?? []).filter((m) => m.anchorType === "floating")),
    ...explanationMedia.filter((m) => m.anchorType === "floating"),
  ];
  const ambiguousMedia = floatingAttachments.length > 0;
  if (ambiguousMedia) {
    const names = Array.from(new Set(floatingAttachments.map((m) => m.fileName)));
    issues.push({
      id: generateStableId(),
      code: "AMBIGUOUS_MEDIA_MAPPING",
      severity: "warning",
      questionIndex: globalIndex,
      message: `Floating Word image (${names.join(", ")}) may not be strictly anchored to this question. Review and reassign if needed before importing.`,
    });
  }

  const correctCount = options.filter((o) => o.isCorrect).length;
  const optionsWithMediaCount = options.filter(
    (o) => Boolean(o.imageUrl) || (o.media !== undefined && o.media.length > 0),
  ).length;
  const imageOnlyOptionsCount = options.filter(
    (o) =>
      o.content.trim().length === 0 &&
      (Boolean(o.imageUrl) || (o.media !== undefined && o.media.length > 0)),
  ).length;

  let questionType: ParsedQuestion["questionType"] =
    correctCount > 1 ? "multiple_choice" : "single_choice";
  if (
    options.length >= 2 &&
    optionsWithMediaCount >= 2 &&
    (imageOnlyOptionsCount >= 2 || optionsWithMediaCount === options.length)
  ) {
    questionType = "image_choice";
  }

  const explanation =
    draft.explanationLines.length > 0
      ? draft.explanationLines.join("\n").trim()
      : null;

  const missingDiag = detectSuspectedMissingImage({
    prompt,
    explanation,
    options,
    promptImageUrl,
    promptMedia,
    explanationMedia,
    backImageUrl: null,
    mediaReviewDismissed: false,
  });

  if (missingDiag.suspected) {
    issues.push({
      id: generateStableId(),
      code: "SUSPECTED_MISSING_IMAGE",
      severity: "warning",
      questionIndex: globalIndex,
      message:
        missingDiag.reason ??
        `Question #${globalIndex + 1} mentions visual content ("${missingDiag.matchedPhrase ?? "figure"}") but has no attached image.`,
    });
  }

  const sourceFormat: ImportFormat =
    config.preservePreviewDataUrls && hasExtractedMedia
      ? "docx_multimedia"
      : "docx_ooxml";

  const occurrenceId = generateStableId();

  return {
    tempId: occurrenceId,
    occurrenceId,
    occurrenceIndex: globalIndex,
    index: globalIndex,
    chapter: draft.chapter ?? config.defaultChapter ?? null,
    chapterIndex: draft.chapterIndex,
    localQuestionNumber: draft.localQuestionNumber,
    questionType,
    prompt,
    promptImageUrl,
    promptMedia: promptMedia.length > 0 ? promptMedia : undefined,
    ambiguousMedia: ambiguousMedia ? true : undefined,
    explanation,
    explanationMedia: explanationMedia.length > 0 ? explanationMedia : undefined,
    brokenMedia: brokenMedia.length > 0 ? brokenMedia : undefined,
    suspectedMissingImage: missingDiag.suspected ? true : undefined,
    suspectedMissingImageReason: missingDiag.suspected
      ? missingDiag.reason
      : undefined,
    hint:
      draft.hintLines.length > 0 ? draft.hintLines.join("\n").trim() : null,
    difficulty: "medium",
    tags: config.defaultTags ? [...config.defaultTags] : [],
    options,
    detectedBy: detectedBy.length > 0 ? detectedBy : ["none"],
    userDecision: { action: "keep" },
    excluded: false,
    rawSource: draft.rawLines.join("\n"),
    issues,
    source: {
      fileName: config.fileName ? sanitizeFileName(config.fileName) : "document.docx",
      questionIndexInFile: globalIndex + 1,
      sourceFormat,
    },
  };
}

/**
 * Check if a Word table has standard structured Q&A column headers (Question | A | B | C | D | Answer).
 */
function isStructuredQaTable(rows: string[][]): boolean {
  if (rows.length < 2) return false;
  const header = rows[0];
  if (header.length < 3) return false;
  const mapping = suggestColumnMapping(header);
  return Boolean(mapping.prompt && (mapping.optionA || mapping.backText));
}

/**
 * Check if a Word table is an answer-key grid (cells alternating question numbers and letters,
 * or header containing "Câu" / "Đáp án" / "Question" / "Answer").
 */
function isAnswerKeyTable(rows: string[][]): boolean {
  if (rows.length === 0) return false;
  let pairHits = 0;
  let totalPairs = 0;
  for (const row of rows) {
    if (row.length >= 2 && row.length % 2 === 0) {
      for (let c = 0; c < row.length; c += 2) {
        const left = row[c].trim();
        const right = row[c + 1].trim();
        if (!left && !right) continue;
        totalPairs += 1;
        if (
          /^(?:(?:Câu|Cau|Q)\s*)?\d{1,6}\.?$/i.test(left) &&
          /^[A-Ja-j](?:\s*[,;&/]\s*[A-Ja-j])*$/.test(right)
        ) {
          pairHits += 1;
        }
      }
    }
  }
  return totalPairs > 0 && pairHits / totalPairs >= 0.7;
}

function flattenBodyXmlNodes(nodes: XmlNode[]): XmlNode[] {
  const out: XmlNode[] = [];
  for (const node of nodes) {
    const tag = getTagName(node);
    if (!tag) continue;
    if (tag === "w:sdt") {
      const sdtChildren = getChildren(node, "w:sdt");
      const contentNode = findFirstChild(sdtChildren, "w:sdtContent");
      if (contentNode) {
        out.push(...flattenBodyXmlNodes(getChildren(contentNode, "w:sdtContent")));
      }
      continue;
    }
    out.push(node);
  }
  return out;
}

function isPureAnswerKeyTextLine(trimmed: string): boolean {
  if (!trimmed) return true;
  if (END_ANSWER_KEY_HEADER_REGEX.test(trimmed)) return true;
  const cleaned = trimmed
    .replace(
      /(?:(?:Câu|Cau|CÂU|Question|Q)\s*)?\d{1,6}\s*(?:[:.)\-–—]\s*|\s+)[A-Ja-j](?:\s*(?:,|;|&|\+|\/)\s*[A-Ja-j])*(?=\s|$|\||;)/gi,
      " ",
    )
    .replace(/\b\d{1,6}[A-Ja-j]\b/g, " ");
  return cleaned.replace(/[\s|;,.\-–—]+/g, "").length === 0;
}

/**
 * Full deterministic OOXML `.docx` parser using `jszip` + `fast-xml-parser` (XXE disabled).
 * Inspects `word/document.xml`, `word/styles.xml`, `word/numbering.xml`,
 * `word/_rels/document.xml.rels`, and `word/media/*`.
 */
export async function parseDocxBuffer(
  bytes: Uint8Array,
  config: DocxParserConfig = {},
): Promise<DocxParseOutput> {
  const ruleUsed: AnswerRule = config.answerRule ?? { mode: "auto" };
  const { zip, compressedSizes } = await inspectAndLoadZip(bytes, "docx");

  const budget = { remainingBytes: MAX_UNCOMPRESSED_BYTES };

  const docEntry = zip.file("word/document.xml")!;
  const documentXml = await readSafeZipTextEntry(docEntry, budget, {
    compressedSize: compressedSizes.get("word/document.xml"),
    entryName: "word/document.xml",
  });
  assertNoXxeDeclarations(documentXml);

  const stylesEntry = zip.file("word/styles.xml");
  const stylesXml = stylesEntry
    ? await readSafeZipTextEntry(stylesEntry, budget, {
        compressedSize: compressedSizes.get("word/styles.xml"),
        entryName: "word/styles.xml",
      })
    : null;

  const numberingEntry = zip.file("word/numbering.xml");
  const numberingXml = numberingEntry
    ? await readSafeZipTextEntry(numberingEntry, budget, {
        compressedSize: compressedSizes.get("word/numbering.xml"),
        entryName: "word/numbering.xml",
      })
    : null;

  const relsEntry = zip.file("word/_rels/document.xml.rels");
  const relsXml = relsEntry
    ? await readSafeZipTextEntry(relsEntry, budget, {
        compressedSize: compressedSizes.get("word/_rels/document.xml.rels"),
        entryName: "word/_rels/document.xml.rels",
      })
    : null;

  const { docDefaults, styles } = parseStylesXml(stylesXml);
  const numbering = parseNumberingXml(numberingXml);
  const rels = parseRelationshipsXml(relsXml);

  // Extract and validate safe raster embedded images from word/media/*
  const extractedMedia: ExtractedDocxMedia[] = [];
  const rIdToMedia = new Map<string, ExtractedDocxMedia>();
  const brokenMediaByRId = new Map<string, { fileName: string; reason: string }>();
  const globalIssues: ImportValidationIssue[] = [];
  let previewDataUrlBytesUsed = 0;
  let previewBudgetWarned = false;

  for (const [rId, rel] of rels.entries()) {
    const isImageRel =
      rel.type.toLowerCase().includes("/image") ||
      rel.target.toLowerCase().includes("media/");
    if (rel.targetMode.toLowerCase() === "external") {
      if (isImageRel) {
        const externalName = sanitizeFileName(
          rel.target.split(/[\\/]/).pop() ?? `${rId}.bin`,
        );
        brokenMediaByRId.set(rId, {
          fileName: externalName,
          reason: `External linked image "${rel.target.slice(0, 80)}" cannot be extracted from the Word archive.`,
        });
      }
      continue;
    }

    const normalizedTarget = rel.target.replace(/\\/g, "/").replace(/^\/+/, "");
    const cleanedTarget = normalizedTarget.replace(/^(?:\.\.\/)+/, "");
    const zipPath = cleanedTarget.startsWith("word/")
      ? cleanedTarget
      : `word/${cleanedTarget}`;
    if (!zipPath.toLowerCase().startsWith("word/media/")) {
      if (isImageRel) {
        brokenMediaByRId.set(rId, {
          fileName: sanitizeFileName(zipPath.split("/").pop() ?? `${rId}.bin`),
          reason: `Image relationship "${rel.target}" points outside word/media/.`,
        });
      }
      continue;
    }

    const mediaEntry = zip.file(zipPath);
    if (!mediaEntry) {
      brokenMediaByRId.set(rId, {
        fileName: sanitizeFileName(zipPath.split("/").pop() ?? `${rId}.bin`),
        reason: `Missing embedded image entry "${zipPath}" inside the Word archive.`,
      });
      continue;
    }

    let mediaBytes: Uint8Array;
    try {
      mediaBytes = await readSafeZipEntryBytes(mediaEntry, budget, {
        compressedSize: compressedSizes.get(zipPath),
        entryName: zipPath,
      });
    } catch {
      brokenMediaByRId.set(rId, {
        fileName: sanitizeFileName(zipPath.split("/").pop() ?? `${rId}.bin`),
        reason: "Embedded media exceeded 50 MB or archive safety budget.",
      });
      globalIssues.push({
        id: generateStableId(),
        code: "INVALID_FORMAT",
        severity: "warning",
        message: "Embedded media exceeded 50 MB or safety budget; remaining media skipped.",
      });
      break;
    }

    const check = inspectRasterImageBytes(mediaBytes);
    if (!check.valid || !check.mime || !check.ext) {
      const badName = sanitizeFileName(zipPath.split("/").pop() ?? `${rId}.bin`);
      const reason = check.reason ?? "unsupported format";
      brokenMediaByRId.set(rId, {
        fileName: badName,
        reason,
      });
      globalIssues.push({
        id: generateStableId(),
        code: "INVALID_FORMAT",
        severity: "warning",
        message: `Skipped unsafe or unsupported embedded image "${zipPath}": ${reason}.`,
      });
      continue;
    }

    const safeFileName = sanitizeFileName(zipPath.split("/").pop() ?? `${rId}.${check.ext}`);
    const previewPath = `/docx-media/${safeFileName}`;
    const contentHash = createHash("sha256").update(mediaBytes).digest("hex");
    const dims = extractImageDimensionsFromBytes(mediaBytes);
    let dataUrl: string | undefined;
    if (config.preservePreviewDataUrls) {
      if (previewDataUrlBytesUsed + mediaBytes.byteLength <= MAX_PREVIEW_DATA_URL_TOTAL_BYTES) {
        dataUrl = `data:${check.mime};base64,${bytesToBase64(mediaBytes)}`;
        previewDataUrlBytesUsed += mediaBytes.byteLength;
      } else if (!previewBudgetWarned) {
        previewBudgetWarned = true;
        globalIssues.push({
          id: generateStableId(),
          code: "MEDIA_PREVIEW_BUDGET_EXCEEDED",
          severity: "warning",
          message:
            "Embedded images exceeded the 10 MB inline preview cap; remaining images can be uploaded manually in the Question Editor after import.",
        });
      }
    }

    const extractedItem: ExtractedDocxMedia = {
      rId,
      fileName: safeFileName,
      mimeType: check.mime,
      ext: check.ext,
      byteLength: mediaBytes.byteLength,
      bytes: mediaBytes,
      previewPath,
      dataUrl,
      contentHash,
      width: dims?.width ?? null,
      height: dims?.height ?? null,
    };
    extractedMedia.push(extractedItem);
    rIdToMedia.set(rId, extractedItem);
  }

  // Parse word/document.xml preserving exact body order (paragraphs + tables)
  const xmlParser = createSafeXmlParser({ preserveOrder: true });
  const parsedDoc = xmlParser.parse(documentXml) as XmlNode[];
  const docRoot = findFirstChild(parsedDoc, "w:document");
  const bodyNode = docRoot
    ? findFirstChild(getChildren(docRoot, "w:document"), "w:body")
    : undefined;

  if (!bodyNode) {
    return {
      questions: [],
      issues: [
        {
          id: generateStableId(),
          code: "INVALID_FORMAT",
          severity: "error",
          message: "DOCX document.xml is missing <w:body>.",
        },
      ],
      extractedMedia,
      ruleUsed,
    };
  }

  const bodyChildren = flattenBodyXmlNodes(getChildren(bodyNode, "w:body"));
  const numCounters = new Map<string, number>();

  const questions: ParsedQuestion[] = [];
  const endKeyLines: string[] = [];
  let inEndKeySection = false;
  let currentChapter: string | null = config.defaultChapter ?? null;
  let lastKeyInjectedChapter: string | null = null;
  let chapterIndex = 0;
  let currentBodyIdx = 0;
  let current: DraftDocxQuestion | null = null;
  let state: "idle" | "prompt" | "options" | "explanation" | "hint" = "idle";
  let sawBlankParagraph = false;

  const hasExtractedMedia = extractedMedia.length > 0;
  const sourceFormat: ImportFormat =
    config.preservePreviewDataUrls && hasExtractedMedia
      ? "docx_multimedia"
      : "docx_ooxml";
  const resolvedSourceFileName = config.fileName
    ? sanitizeFileName(config.fileName)
    : "document.docx";

  const flushCurrent = (): void => {
    if (!current) return;
    const hasPrompt =
      current.promptLines.join("").trim().length > 0 ||
      current.promptMedia.length > 0 ||
      current.brokenMedia.length > 0;
    const hasOptions = current.options.length > 0;
    if (hasPrompt || hasOptions) {
      questions.push(
        finalizeDocxQuestion(
          current,
          questions.length,
          ruleUsed,
          config,
          hasExtractedMedia,
        ),
      );
    }
    current = null;
    state = "idle";
  };

  const splitParagraphOnLineBreaks = (para: DocxParagraph): DocxParagraph[] => {
    if (!para.runs.some((r) => r.text.includes("\n") || r.text.includes("\r"))) {
      return [para];
    }

    const linesRuns: DocxRun[][] = [[]];
    for (const run of para.runs) {
      const normalizedRunText = run.text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      const parts = normalizedRunText.split("\n");
      for (let i = 0; i < parts.length; i += 1) {
        if (i > 0) {
          linesRuns.push([]);
        }
        if (parts[i].length > 0) {
          linesRuns[linesRuns.length - 1].push({
            text: parts[i],
            format: run.format,
          });
        }
      }
    }

    const lineMedia: ParsedMediaAttachment[][] = linesRuns.map(() => []);
    const lineBroken: ParsedMediaAttachment[][] = linesRuns.map(() => []);
    const maxLineIdx = Math.max(0, linesRuns.length - 1);

    para.mediaRefs.forEach((att, idx) => {
      const rawOffset = para.mediaLineOffsets[idx] ?? 0;
      const targetIdx = Math.max(0, Math.min(rawOffset, maxLineIdx));
      lineMedia[targetIdx].push(att);
    });
    para.brokenRefs.forEach((att, idx) => {
      const rawOffset = para.brokenLineOffsets[idx] ?? 0;
      const targetIdx = Math.max(0, Math.min(rawOffset, maxLineIdx));
      lineBroken[targetIdx].push(att);
    });

    return linesRuns.map((runs, idx) => ({
      text: normalizeText(runs.map((r) => r.text).join("")),
      runs,
      mediaRefs: lineMedia[idx],
      mediaLineOffsets: lineMedia[idx].map(() => 0),
      brokenRefs: lineBroken[idx],
      brokenLineOffsets: lineBroken[idx].map(() => 0),
      paragraphShading: para.paragraphShading,
      numId: idx === 0 ? para.numId : null,
      ilvl: idx === 0 ? para.ilvl : 0,
    }));
  };

  const createDraftQuestion = (
    overrides: Partial<DraftDocxQuestion> = {},
  ): DraftDocxQuestion => ({
    chapter: currentChapter,
    chapterIndex,
    localQuestionNumber: null,
    promptLines: [],
    promptImageUrl: null,
    promptMedia: [],
    options: [],
    inlineAnswerLetters: [],
    explanationLines: [],
    explanationMedia: [],
    brokenMedia: [],
    hintLines: [],
    rawLines: [],
    ...overrides,
  });

  const processSingleParagraph = (para: DocxParagraph): void => {
    const trimmed = para.text.trim();
    const hasAnyMedia = para.mediaRefs.length > 0 || para.brokenRefs.length > 0;
    if (!trimmed && !hasAnyMedia) {
      sawBlankParagraph = true;
      return;
    }

    // Image-only paragraph attaches embedded/broken images cleanly without dropping
    if (!trimmed && hasAnyMedia) {
      if (!current) {
        current = createDraftQuestion({
          promptImageUrl: para.mediaRefs[0]?.previewPath ?? null,
          promptMedia: [...para.mediaRefs],
          brokenMedia: [...para.brokenRefs],
        });
        state = "prompt";
        sawBlankParagraph = false;
        return;
      }

      if (state === "explanation") {
        current.explanationMedia.push(...para.mediaRefs);
        current.brokenMedia.push(...para.brokenRefs);
        sawBlankParagraph = false;
        return;
      }

      if (state === "options" && current.options.length > 0) {
        const lastOpt = current.options[current.options.length - 1];
        const lastOptHasBody =
          lastOpt.contentLines.length > 0 || lastOpt.media.length > 0;
        if (sawBlankParagraph && current.options.length >= 2 && lastOptHasBody) {
          flushCurrent();
          current = createDraftQuestion({
            promptImageUrl: para.mediaRefs[0]?.previewPath ?? null,
            promptMedia: [...para.mediaRefs],
            brokenMedia: [...para.brokenRefs],
          });
          state = "prompt";
        } else {
          if (para.mediaRefs.length > 0) {
            lastOpt.media.push(...para.mediaRefs);
            if (!lastOpt.imageUrl) lastOpt.imageUrl = para.mediaRefs[0].previewPath;
          }
          current.brokenMedia.push(...para.brokenRefs);
        }
        sawBlankParagraph = false;
        return;
      }

      if (para.mediaRefs.length > 0) {
        current.promptMedia.push(...para.mediaRefs);
        if (!current.promptImageUrl) {
          current.promptImageUrl = para.mediaRefs[0].previewPath;
        }
      }
      current.brokenMedia.push(...para.brokenRefs);
      sawBlankParagraph = false;
      return;
    }

    // End-of-document (or mid-document per-chapter) answer key section detection
    if (
      END_ANSWER_KEY_HEADER_REGEX.test(trimmed) &&
      (questions.length > 0 || current !== null)
    ) {
      flushCurrent();
      inEndKeySection = true;
      if (currentChapter && currentChapter !== lastKeyInjectedChapter) {
        endKeyLines.push(currentChapter);
        lastKeyInjectedChapter = currentChapter;
      }
      return;
    }

    if (inEndKeySection) {
      const resumesWithChapter = Boolean(matchChapterHeader(trimmed));
      const resumesWithOption = Boolean(matchOptionLine(trimmed));
      const qhResume = matchQuestionHeader(trimmed);
      const looksLikeNewQuestionStem =
        Boolean(qhResume) && !isPureAnswerKeyTextLine(trimmed);

      let hasUpcomingQuestions = false;
      if (resumesWithOption) {
        hasUpcomingQuestions = true;
      } else if (resumesWithChapter || looksLikeNewQuestionStem) {
        for (
          let lookIdx = currentBodyIdx + 1;
          lookIdx < Math.min(bodyChildren.length, currentBodyIdx + 18);
          lookIdx += 1
        ) {
          const upcomingNode = bodyChildren[lookIdx];
          if (getTagName(upcomingNode) !== "w:p") break;
          const upcomingText = parseParagraphNode(
            upcomingNode,
            docDefaults,
            styles,
            numbering,
            new Map<string, number>(),
            rIdToMedia,
            brokenMediaByRId,
          ).text.trim();
          if (!upcomingText) continue;
          if (END_ANSWER_KEY_HEADER_REGEX.test(upcomingText)) break;
          if (matchOptionLine(upcomingText) || matchInlineAnswerLine(upcomingText)) {
            hasUpcomingQuestions = true;
            break;
          }
          if (matchQuestionHeader(upcomingText) && !isPureAnswerKeyTextLine(upcomingText)) {
            hasUpcomingQuestions = true;
            break;
          }
        }
      }

      if (!hasUpcomingQuestions) {
        endKeyLines.push(trimmed);
        return;
      }
      inEndKeySection = false;
    }

    // Chapter heading detection
    const chapterMatch = matchChapterHeader(trimmed);
    if (
      chapterMatch &&
      (state === "idle" ||
        state === "options" ||
        state === "explanation" ||
        state === "hint" ||
        sawBlankParagraph)
    ) {
      flushCurrent();
      currentChapter = chapterMatch;
      chapterIndex += 1;
      sawBlankParagraph = false;
      return;
    }

    // Inline answer line
    if (current && current.options.length > 0) {
      const inlineAns = matchInlineAnswerLine(trimmed);
      if (inlineAns) {
        current.inlineAnswerLetters.push(...inlineAns);
        current.rawLines.push(para.text);
        state = "options";
        sawBlankParagraph = false;
        return;
      }
    }

    // Explanation / Hint lines (including "Giải thích:" + image-only lines)
    if (current && (current.options.length > 0 || state === "explanation")) {
      const exp = matchExplanationLine(trimmed);
      if (exp !== null) {
        current.explanationLines.push(exp);
        if (para.mediaRefs.length > 0) {
          current.explanationMedia.push(...para.mediaRefs);
        }
        current.brokenMedia.push(...para.brokenRefs);
        current.rawLines.push(para.text);
        state = "explanation";
        sawBlankParagraph = false;
        return;
      }
      if (EMPTY_EXPLANATION_HEADER_REGEX.test(trimmed)) {
        if (para.mediaRefs.length > 0) {
          current.explanationMedia.push(...para.mediaRefs);
        }
        current.brokenMedia.push(...para.brokenRefs);
        current.rawLines.push(para.text);
        state = "explanation";
        sawBlankParagraph = false;
        return;
      }
      const hint = matchHintLine(trimmed);
      if (hint !== null) {
        current.hintLines.push(hint);
        current.brokenMedia.push(...para.brokenRefs);
        current.rawLines.push(para.text);
        state = "hint";
        sawBlankParagraph = false;
        return;
      }
    }

    // Option line (supports both text options and image-only options like `A.` + <w:drawing>)
    const optMatch = matchOptionLine(trimmed);
    const isAllowedOptLabel =
      optMatch !== null &&
      ((optMatch.label !== "I" && optMatch.label !== "J") ||
        optMatch.hasAsterisk ||
        Boolean(current?.options.some((o) => o.label === "H" || o.label === "I")));
    if (optMatch && isAllowedOptLabel && current) {
      current.options.push({
        label: optMatch.label,
        contentLines: optMatch.content ? [optMatch.content] : [],
        hasAsterisk: optMatch.hasAsterisk,
        runs: para.runs,
        paragraphShading: para.paragraphShading,
        imageUrl: para.mediaRefs[0]?.previewPath ?? null,
        media: [...para.mediaRefs],
      });
      current.brokenMedia.push(...para.brokenRefs);
      current.rawLines.push(para.text);
      state = "options";
      sawBlankParagraph = false;
      return;
    }

    // Question header
    const qHeader = matchQuestionHeader(trimmed);
    if (qHeader) {
      const shouldStartNew =
        !current ||
        qHeader.isExplicitPrefix ||
        current.options.length >= 1 ||
        current.inlineAnswerLetters.length > 0 ||
        state !== "prompt" ||
        sawBlankParagraph;

      if (shouldStartNew) {
        flushCurrent();
        current = createDraftQuestion({
          localQuestionNumber: qHeader.localQuestionNumber,
          promptLines: qHeader.promptStart ? [qHeader.promptStart] : [],
          promptImageUrl: para.mediaRefs[0]?.previewPath ?? null,
          promptMedia: [...para.mediaRefs],
          brokenMedia: [...para.brokenRefs],
          rawLines: [para.text],
        });
        state = "prompt";
        sawBlankParagraph = false;
        return;
      }
    }

    // Unnumbered start or continuation
    if (!current) {
      current = createDraftQuestion({
        promptLines: [trimmed],
        promptImageUrl: para.mediaRefs[0]?.previewPath ?? null,
        promptMedia: [...para.mediaRefs],
        brokenMedia: [...para.brokenRefs],
        rawLines: [para.text],
      });
      state = "prompt";
      sawBlankParagraph = false;
      return;
    }

    if (state === "prompt") {
      current.promptLines.push(trimmed);
      if (para.mediaRefs.length > 0) {
        current.promptMedia.push(...para.mediaRefs);
        if (!current.promptImageUrl) {
          current.promptImageUrl = para.mediaRefs[0].previewPath;
        }
      }
      current.brokenMedia.push(...para.brokenRefs);
      current.rawLines.push(para.text);
      sawBlankParagraph = false;
      return;
    }

    if (state === "explanation") {
      if (sawBlankParagraph) {
        flushCurrent();
        current = createDraftQuestion({
          promptLines: [trimmed],
          promptImageUrl: para.mediaRefs[0]?.previewPath ?? null,
          promptMedia: [...para.mediaRefs],
          brokenMedia: [...para.brokenRefs],
          rawLines: [para.text],
        });
        state = "prompt";
      } else {
        current.explanationLines.push(trimmed);
        if (para.mediaRefs.length > 0) {
          current.explanationMedia.push(...para.mediaRefs);
        }
        current.brokenMedia.push(...para.brokenRefs);
        current.rawLines.push(para.text);
      }
      sawBlankParagraph = false;
      return;
    }

    if (state === "hint") {
      if (sawBlankParagraph) {
        flushCurrent();
        current = createDraftQuestion({
          promptLines: [trimmed],
          promptImageUrl: para.mediaRefs[0]?.previewPath ?? null,
          promptMedia: [...para.mediaRefs],
          brokenMedia: [...para.brokenRefs],
          rawLines: [para.text],
        });
        state = "prompt";
      } else {
        current.hintLines.push(trimmed);
        current.brokenMedia.push(...para.brokenRefs);
        current.rawLines.push(para.text);
      }
      sawBlankParagraph = false;
      return;
    }

    if (state === "options") {
      if (sawBlankParagraph && current.options.length >= 2) {
        flushCurrent();
        current = createDraftQuestion({
          promptLines: [trimmed],
          promptImageUrl: para.mediaRefs[0]?.previewPath ?? null,
          promptMedia: [...para.mediaRefs],
          brokenMedia: [...para.brokenRefs],
          rawLines: [para.text],
        });
        state = "prompt";
      } else if (current.options.length > 0) {
        const lastOpt = current.options[current.options.length - 1];
        lastOpt.contentLines.push(trimmed);
        lastOpt.runs = [...lastOpt.runs, ...para.runs];
        if (para.mediaRefs.length > 0) {
          lastOpt.media.push(...para.mediaRefs);
          if (!lastOpt.imageUrl) {
            lastOpt.imageUrl = para.mediaRefs[0].previewPath;
          }
        }
        current.brokenMedia.push(...para.brokenRefs);
        current.rawLines.push(para.text);
      }
      sawBlankParagraph = false;
    }
  };

  const processParagraph = (para: DocxParagraph): void => {
    const subParagraphs = splitParagraphOnLineBreaks(para);
    for (const sub of subParagraphs) {
      processSingleParagraph(sub);
    }
  };

  // Walk w:body children in exact document order
  for (let bIdx = 0; bIdx < bodyChildren.length; bIdx += 1) {
    currentBodyIdx = bIdx;
    const child = bodyChildren[bIdx];
    const tag = getTagName(child);
    if (!tag) continue;

    if (tag === "w:p") {
      const para = parseParagraphNode(
        child,
        docDefaults,
        styles,
        numbering,
        numCounters,
        rIdToMedia,
        brokenMediaByRId,
      );
      processParagraph(para);
    } else if (tag === "w:tbl") {
      const tableRowsParas: DocxParagraph[][][] = [];
      const tableTextRows: string[][] = [];

      for (const trNode of findAllChildren(getChildren(child, "w:tbl"), "w:tr")) {
        const rowParas: DocxParagraph[][] = [];
        const rowTexts: string[] = [];
        for (const tcNode of findAllChildren(getChildren(trNode, "w:tr"), "w:tc")) {
          const cellNodes = flattenBodyXmlNodes(getChildren(tcNode, "w:tc"));
          const cellParas = findAllChildren(cellNodes, "w:p").map(
            (p) =>
              parseParagraphNode(
                p,
                docDefaults,
                styles,
                numbering,
                numCounters,
                rIdToMedia,
                brokenMediaByRId,
              ),
          );
          rowParas.push(cellParas);
          rowTexts.push(
            cellParas
              .map((p) => p.text.trim())
              .filter(Boolean)
              .join("\n"),
          );
        }
        const rowHasMedia = rowParas.some((cell) =>
          cell.some((p) => p.mediaRefs.length > 0 || p.brokenRefs.length > 0),
        );
        if (rowTexts.some((t) => t.length > 0) || rowHasMedia) {
          tableRowsParas.push(rowParas);
          tableTextRows.push(rowTexts);
        }
      }

      if (tableTextRows.length === 0) continue;

      // Case 1: Answer-key table (inside end key section or matching (num | letter) grid)
      if (inEndKeySection || (questions.length > 0 && isAnswerKeyTable(tableTextRows))) {
        flushCurrent();
        inEndKeySection = true;
        if (currentChapter && currentChapter !== lastKeyInjectedChapter) {
          endKeyLines.push(currentChapter);
          lastKeyInjectedChapter = currentChapter;
        }
        for (const row of tableTextRows) {
          if (row.length >= 2 && row.length % 2 === 0) {
            const pairStrs: string[] = [];
            for (let c = 0; c < row.length; c += 2) {
              const left = row[c].trim();
              const right = row[c + 1].trim();
              if (left && right) {
                pairStrs.push(`${left}: ${right}`);
              }
            }
            if (pairStrs.length > 0) endKeyLines.push(pairStrs.join("  "));
          } else {
            endKeyLines.push(row.join(" "));
          }
        }
        continue;
      }

      // Case 2: Structured Q&A table (e.g. header row: Question | Option A | Option B | ... | Answer)
      if (isStructuredQaTable(tableTextRows)) {
        flushCurrent();
        const tableHeaders = tableTextRows[0];
        const mapping = suggestColumnMapping(tableHeaders);
        const colIdxOf = (headerName: string | null | undefined): number =>
          headerName ? tableHeaders.indexOf(headerName) : -1;
        const promptColIdx = colIdxOf(mapping.prompt);
        const explanationColIdx = colIdxOf(mapping.explanation);
        const correctColIdx = colIdxOf(mapping.correctAnswer);

        const IMAGE_ONLY_ROW_SENTINEL = "__DOCX_IMAGE_ONLY_ROW__";
        const nonEmptyDataPairs = tableRowsParas
          .slice(1)
          .map((cells, i) => {
            const rawTexts = tableTextRows[i + 1] ?? [];
            const rowHasText = rawTexts.some((t) => t.trim().length > 0);
            const rowHasMedia = cells.some((c) =>
              c.some((p) => p.mediaRefs.length > 0 || p.brokenRefs.length > 0),
            );
            const mapperTexts = [...rawTexts];
            if (!rowHasText && rowHasMedia && promptColIdx >= 0) {
              while (mapperTexts.length <= promptColIdx) mapperTexts.push("");
              mapperTexts[promptColIdx] = IMAGE_ONLY_ROW_SENTINEL;
            }
            return {
              cells,
              texts: rawTexts,
              mapperTexts,
              keep: rowHasText || rowHasMedia,
            };
          })
          .filter((entry) => entry.keep);

        const mapped = mapTabularRowsToQuestions({
          headers: tableHeaders,
          rows: nonEmptyDataPairs.map((entry) => entry.mapperTexts),
          mapping,
          defaultChapter: currentChapter ?? config.defaultChapter,
          defaultTags: config.defaultTags,
        });

        const optColIndices = [
          { label: "A", idx: colIdxOf(mapping.optionA) },
          { label: "B", idx: colIdxOf(mapping.optionB) },
          { label: "C", idx: colIdxOf(mapping.optionC) },
          { label: "D", idx: colIdxOf(mapping.optionD) },
          { label: "E", idx: colIdxOf(mapping.optionE) },
          { label: "F", idx: colIdxOf(mapping.optionF) },
          { label: "G", idx: colIdxOf(mapping.optionG) },
          { label: "H", idx: colIdxOf(mapping.optionH) },
          { label: "I", idx: colIdxOf(mapping.optionI) },
          { label: "J", idx: colIdxOf(mapping.optionJ) },
        ];
        const stripLegacyTbl =
          Boolean(config.stripUnuploadedMedia) && !Boolean(config.preservePreviewDataUrls);

        mapped.questions.forEach((q, rowOffset) => {
          if (q.prompt === IMAGE_ONLY_ROW_SENTINEL) {
            q.prompt = "";
            q.issues = q.issues.filter((iss) => iss.code !== "EMPTY_PROMPT");
          }
          const rowCells = nonEmptyDataPairs[rowOffset]?.cells;
          const rowTexts = nonEmptyDataPairs[rowOffset]?.texts ?? [];
          if (rowCells) {
            const rowBroken = rowCells.flatMap((cell) =>
              cell.flatMap((p) => p.brokenRefs),
            );
            if (rowBroken.length > 0) {
              q.brokenMedia = [...(q.brokenMedia ?? []), ...rowBroken];
              q.issues.push({
                id: generateStableId(),
                code: "BROKEN_OR_MISSING_IMAGE",
                severity: "warning",
                questionIndex: questions.length,
                message: `Broken or missing embedded Word image (${Array.from(new Set(rowBroken.map((m) => m.fileName))).join(", ")}). Replace or remove it before importing.`,
              });
            }

            if (!stripLegacyTbl) {
              if (promptColIdx >= 0 && rowCells[promptColIdx]) {
                const cellMedia = rowCells[promptColIdx].flatMap((p) => p.mediaRefs);
                if (cellMedia.length > 0) {
                  q.promptMedia = [...(q.promptMedia ?? []), ...cellMedia];
                  if (!config.preservePreviewDataUrls && !q.promptImageUrl) {
                    q.promptImageUrl = cellMedia[0].previewPath;
                  }
                  if (cellMedia.some((m) => m.anchorType === "floating")) {
                    q.ambiguousMedia = true;
                  }
                }
              }
              if (explanationColIdx >= 0 && rowCells[explanationColIdx]) {
                const expCellMedia = rowCells[explanationColIdx].flatMap(
                  (p) => p.mediaRefs,
                );
                if (expCellMedia.length > 0) {
                  q.explanationMedia = [
                    ...(q.explanationMedia ?? []),
                    ...expCellMedia,
                  ];
                  if (expCellMedia.some((m) => m.anchorType === "floating")) {
                    q.ambiguousMedia = true;
                  }
                }
              }

              const hasImageOnlyOptCol = optColIndices.some(
                ({ idx: cIdx }) =>
                  cIdx >= 0 &&
                  !rowTexts[cIdx]?.trim() &&
                  (rowCells[cIdx]?.some((p) => p.mediaRefs.length > 0) ?? false),
              );

              if (hasImageOnlyOptCol) {
                const rebuiltOptions: ParsedOption[] = [];
                for (const { idx: cIdx } of optColIndices) {
                  if (cIdx < 0 || !rowCells[cIdx]) continue;
                  const content = (rowTexts[cIdx] ?? "").trim();
                  const cellMedia = rowCells[cIdx].flatMap((p) => p.mediaRefs);
                  if (!content && cellMedia.length === 0) continue;
                  const label = indexToOptionLabel(rebuiltOptions.length);
                  rebuiltOptions.push({
                    id: generateStableId(),
                    label,
                    content,
                    isCorrect: false,
                    imageUrl:
                      !config.preservePreviewDataUrls && cellMedia[0]
                        ? cellMedia[0].previewPath
                        : null,
                    media: cellMedia.length > 0 ? cellMedia : undefined,
                    detectedBy: [],
                  });
                  if (cellMedia.some((m) => m.anchorType === "floating")) {
                    q.ambiguousMedia = true;
                  }
                }
                const rawCorrect =
                  correctColIdx >= 0 ? (rowTexts[correctColIdx] ?? "").trim() : "";
                const resolved = resolveTabularCorrectIndices(
                  rawCorrect,
                  rebuiltOptions,
                );
                const correctSet = new Set(resolved.indices);
                q.options = rebuiltOptions.map((opt, idx) => ({
                  ...opt,
                  isCorrect: correctSet.has(idx),
                  detectedBy: correctSet.has(idx) ? ["column_mapping"] : [],
                }));
                q.acceptedAnswers = undefined;
                q.issues = q.issues.filter(
                  (i) => i.code !== "INVALID_CORRECT_ANSWER",
                );
                if (resolved.invalidTokens.length > 0) {
                  q.issues.push({
                    id: generateStableId(),
                    code: "INVALID_CORRECT_ANSWER",
                    severity: "error",
                    questionIndex: questions.length,
                    message: `Correct answer "${rawCorrect}" does not resolve to a valid option (invalid: ${resolved.invalidTokens.join(", ")}).`,
                  });
                }
                q.detectedBy =
                  resolved.indices.length > 0 ? ["column_mapping"] : ["none"];
                q.questionType =
                  resolved.indices.length > 1 ? "multiple_choice" : "single_choice";
              } else {
                for (const { label, idx: cIdx } of optColIndices) {
                  if (cIdx < 0 || !rowCells[cIdx]) continue;
                  const cellMedia = rowCells[cIdx].flatMap((p) => p.mediaRefs);
                  if (cellMedia.length === 0) continue;
                  let opt = q.options.find((o) => o.label === label);
                  if (!opt) {
                    opt = {
                      id: generateStableId(),
                      label,
                      content: "",
                      isCorrect: false,
                      detectedBy: [],
                    };
                    q.options.push(opt);
                  }
                  opt.media = [...(opt.media ?? []), ...cellMedia];
                  if (!config.preservePreviewDataUrls && !opt.imageUrl) {
                    opt.imageUrl = cellMedia[0].previewPath;
                  }
                  if (cellMedia.some((m) => m.anchorType === "floating")) {
                    q.ambiguousMedia = true;
                  }
                }
              }
            }
          }

          if (q.ambiguousMedia && !q.issues.some((i) => i.code === "AMBIGUOUS_MEDIA_MAPPING")) {
            q.issues.push({
              id: generateStableId(),
              code: "AMBIGUOUS_MEDIA_MAPPING",
              severity: "warning",
              questionIndex: questions.length,
              message:
                "Floating Word image in table may not be strictly anchored to this question. Review and reassign if needed before importing.",
            });
          }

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
            optionsWithMediaCount >= 2 &&
            (imageOnlyOptionsCount >= 2 || optionsWithMediaCount === q.options.length)
          ) {
            q.questionType = "image_choice";
          }

          const missingDiag = detectSuspectedMissingImage(q);
          if (missingDiag.suspected) {
            q.suspectedMissingImage = true;
            q.suspectedMissingImageReason = missingDiag.reason;
            q.issues.push({
              id: generateStableId(),
              code: "SUSPECTED_MISSING_IMAGE",
              severity: "warning",
              questionIndex: questions.length,
              message:
                missingDiag.reason ??
                `Question #${questions.length + 1} mentions visual content ("${missingDiag.matchedPhrase ?? "figure"}") but has no attached image.`,
            });
          }

          const occId = q.occurrenceId || q.tempId;
          q.tempId = occId;
          q.occurrenceId = occId;
          q.occurrenceIndex = questions.length;
          q.index = questions.length;
          q.chapterIndex = chapterIndex;
          q.userDecision = q.userDecision ?? { action: "keep" };
          q.excluded = q.userDecision.action === "exclude";
          q.source = {
            fileName: resolvedSourceFileName,
            questionIndexInFile: questions.length + 1,
            sourceFormat,
          };
          questions.push(q);
        });
        globalIssues.push(...mapped.issues);
        continue;
      }

      // Case 3: Document layout table (e.g. questions or 2x2 option grids in cells)
      // Flatten cell paragraphs in reading order preserving all run formatting & images!
      for (const rowCells of tableRowsParas) {
        for (const cellParas of rowCells) {
          for (const para of cellParas) {
            processParagraph(para);
          }
        }
      }
    }
  }

  flushCurrent();

  // Apply end-of-document answer key if collected and allowed by rule
  const allowEndKey =
    ruleUsed.mode === "auto" ||
    ruleUsed.mode === "end_answer_key" ||
    Boolean(ruleUsed.enabledSignals?.includes("end_answer_key"));

  if (allowEndKey && endKeyLines.length > 0) {
    const firstChapterIndex =
      questions.length > 0 ? (questions[0].chapterIndex ?? 0) : 0;
    const { entries, issues: keyIssues } = parseEndAnswerKeyBlock(
      endKeyLines,
      firstChapterIndex,
    );
    globalIssues.push(...keyIssues);
    const mapIssues = applyEndAnswerKeyToQuestions(
      questions,
      entries,
      ruleUsed.mode,
    );
    globalIssues.push(...mapIssues);
  }

  return {
    questions,
    issues: globalIssues,
    extractedMedia,
    ruleUsed,
  };
}
