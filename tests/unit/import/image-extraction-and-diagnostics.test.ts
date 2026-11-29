// @vitest-environment node
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { parseDocxBuffer } from "@/lib/import/docx-ooxml-parser";
import { parseXlsxBuffer } from "@/lib/import/xlsx-parser";
import {
  countQuestionValidImages,
  detectSuspectedMissingImage,
} from "@/lib/import/media-diagnostics";
import { validateParsedQuestion } from "@/lib/import/validator";
import type { ParsedQuestion } from "@/types/import";

// Valid 1x1 PNG & 1x1 JPEG bytes
const PNG_1 = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

const PNG_2 = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x02,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x72, 0xb6, 0x0d,
  0x24, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x60, 0x00, 0x00, 0x00,
  0x02, 0x00, 0x01, 0x48, 0xaf, 0xa4, 0x71, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

const JPEG_1 = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
  0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
  0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
]);

function inlineBlip(rId: string, name: string): string {
  return `<w:drawing><wp:inline><wp:docPr id="1" name="${name}" descr="${name}"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="${rId}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`;
}

async function buildRichDocx(
  bodyXml: string,
  mediaEntries: Array<{
    rId: string;
    target: string;
    bytes?: Uint8Array;
    targetMode?: "External";
  }>,
): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Default Extension="jpg" ContentType="image/jpeg"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
  );

  const rels = mediaEntries
    .map(
      (m) =>
        `<Relationship Id="${m.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${m.target}"${m.targetMode ? ` TargetMode="${m.targetMode}"` : ""}/>`,
    )
    .join("\n");

  zip.file(
    "word/_rels/document.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${rels}
</Relationships>`,
  );

  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"
  xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"
  xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">
  <w:body>
    ${bodyXml}
  </w:body>
</w:document>`,
  );

  for (const m of mediaEntries) {
    if (m.bytes && !m.targetMode) {
      zip.file(`word/${m.target}`, m.bytes);
    }
  }

  return zip.generateAsync({ type: "uint8array" });
}

describe("V3.3 Image Extraction (DOCX + XLSX) & Media Diagnostics", () => {
  it("extracts multiple ordered images across prompt, options, and explanation in DOCX with contentHash and dimensions", async () => {
    const bodyXml = `
      <w:p>
        <w:r><w:t>Câu 1: So sánh hai mạch điện sau:</w:t></w:r>
        <w:r>${inlineBlip("rIdP1", "prompt-1")}</w:r>
        <w:r>${inlineBlip("rIdP2", "prompt-2")}</w:r>
      </w:p>
      <w:p>
        <w:r><w:t>*A. Mạch song song</w:t></w:r>
        <w:r>${inlineBlip("rIdOptA1", "optA-1")}</w:r>
        <w:r>${inlineBlip("rIdOptA2", "optA-2")}</w:r>
      </w:p>
      <w:p><w:r><w:t>B. Mạch nối tiếp</w:t></w:r></w:p>
      <w:p>
        <w:r><w:t>Giải thích: Xem 2 biểu đồ giải thích:</w:t></w:r>
        <w:r>${inlineBlip("rIdExp1", "exp-1")}</w:r>
      </w:p>
      <w:p><w:r>${inlineBlip("rIdExp2", "exp-2")}</w:r></w:p>
    `;

    const bytes = await buildRichDocx(bodyXml, [
      { rId: "rIdP1", target: "media/p1.png", bytes: PNG_1 },
      { rId: "rIdP2", target: "media/p2.png", bytes: PNG_2 },
      { rId: "rIdOptA1", target: "media/oa1.png", bytes: PNG_1 },
      { rId: "rIdOptA2", target: "media/oa2.jpg", bytes: JPEG_1 },
      { rId: "rIdExp1", target: "media/exp1.png", bytes: PNG_1 },
      { rId: "rIdExp2", target: "media/exp2.png", bytes: PNG_2 },
    ]);

    const out = await parseDocxBuffer(bytes, {
      fileName: "multi-images.docx",
      preservePreviewDataUrls: true,
    });
    expect(out.questions).toHaveLength(1);
    const q = out.questions[0];

    expect(q.promptMedia?.map((m) => m.fileName)).toEqual(["p1.png", "p2.png"]);
    expect(q.promptMedia?.[0].width).toBe(1);
    expect(q.promptMedia?.[0].height).toBe(1);
    expect(q.promptMedia?.[1].width).toBe(2);
    expect(q.promptMedia?.[1].height).toBe(2);
    expect(q.promptMedia?.[0].contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(q.promptMedia?.[0].contentHash).not.toBe(q.promptMedia?.[1].contentHash);

    expect(q.options[0].media?.map((m) => m.fileName)).toEqual([
      "oa1.png",
      "oa2.jpg",
    ]);
    expect(q.explanationMedia?.map((m) => m.fileName)).toEqual([
      "exp1.png",
      "exp2.png",
    ]);
    expect(q.source).toMatchObject({
      fileName: "multi-images.docx",
      questionIndexInFile: 1,
    });

    const counts = countQuestionValidImages(q);
    expect(counts).toEqual({
      total: 6,
      prompt: 2,
      options: 2,
      explanation: 2,
      broken: 0,
    });
  });

  it("supports image-only DOCX question prompt (empty text + promptMedia > 0) and mc:AlternateContent Choice-first without duplicating Fallback", async () => {
    const bodyXml = `
      <w:p>
        <w:r><w:t>Câu 1:</w:t></w:r>
        <w:r>
          <mc:AlternateContent>
            <mc:Choice Requires="wps">${inlineBlip("rIdChoice", "choice-img")}</mc:Choice>
            <mc:Fallback>${inlineBlip("rIdFallback", "fallback-img")}</mc:Fallback>
          </mc:AlternateContent>
        </w:r>
      </w:p>
      <w:p><w:r><w:t>*A. Đáp án A</w:t></w:r></w:p>
      <w:p><w:r><w:t>B. Đáp án B</w:t></w:r></w:p>
    `;

    const bytes = await buildRichDocx(bodyXml, [
      { rId: "rIdChoice", target: "media/choice.png", bytes: PNG_1 },
      { rId: "rIdFallback", target: "media/fallback.png", bytes: PNG_2 },
    ]);

    const out = await parseDocxBuffer(bytes, { preservePreviewDataUrls: true });
    expect(out.questions).toHaveLength(1);
    const q = out.questions[0];
    expect(q.prompt.trim()).toBe("");
    expect(q.promptMedia).toHaveLength(1);
    expect(q.promptMedia?.[0].fileName).toBe("choice.png");

    // Image-only prompt MUST NOT fail EMPTY_PROMPT validation
    const validated = validateParsedQuestion(q, 0);
    expect(validated.issues.some((i) => i.code === "EMPTY_PROMPT")).toBe(false);
    expect(validated.issues.filter((i) => i.severity === "error")).toHaveLength(0);
  });

  it("tracks broken/corrupted/missing-zip/external DOCX images in brokenMedia with BROKEN_OR_MISSING_IMAGE warning", async () => {
    const bodyXml = `
      <w:p>
        <w:r><w:t>Câu 1: Câu hỏi có ảnh hỏng và ảnh hợp lệ</w:t></w:r>
        <w:r>${inlineBlip("rIdGood", "good")}</w:r>
        <w:r>${inlineBlip("rIdCorrupt", "corrupt")}</w:r>
        <w:r>${inlineBlip("rIdMissing", "missing")}</w:r>
        <w:r><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:link="rIdExt"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>
      </w:p>
      <w:p><w:r><w:t>*A. Có</w:t></w:r></w:p>
      <w:p><w:r><w:t>B. Không</w:t></w:r></w:p>
    `;

    const bytes = await buildRichDocx(bodyXml, [
      { rId: "rIdGood", target: "media/good.png", bytes: PNG_1 },
      {
        rId: "rIdCorrupt",
        target: "media/corrupt.png",
        bytes: new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07]),
      },
      { rId: "rIdMissing", target: "media/not-in-zip.png" },
      {
        rId: "rIdExt",
        target: "https://external.example.com/linked.png",
        targetMode: "External",
      },
    ]);

    const out = await parseDocxBuffer(bytes, { preservePreviewDataUrls: true });
    expect(out.questions).toHaveLength(1);
    const q = out.questions[0];

    expect(q.promptMedia?.map((m) => m.fileName)).toEqual(["good.png"]);
    expect(q.brokenMedia?.length).toBeGreaterThanOrEqual(2);
    expect(q.issues.some((i) => i.code === "BROKEN_OR_MISSING_IMAGE")).toBe(true);
    expect(
      q.issues.find((i) => i.code === "BROKEN_OR_MISSING_IMAGE")?.severity,
    ).toBe("warning");
  });

  it("maps XLSX twoCellAnchor/oneCellAnchor exact cells, image-only options, multi-row ambiguous span, and broken Excel media", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("MediaQuiz");
    // Columns (0-based):
    // 0: Question Text, 1: Option 1, 2: Option 2, 3: Correct Answer, 4: Answer Explanation
    ws.addRow([
      "Question Text",
      "Option 1",
      "Option 2",
      "Correct Answer",
      "Answer Explanation",
    ]);
    // Row 2: Prompt image in col 0, image-only options in col 1 & 2, explanation image in col 4
    ws.addRow(["Câu hỏi ảnh Excel", "", "", 2, "Xem lời giải"]);
    // Row 3: Multi-row spanning image -> flagged ambiguous
    ws.addRow(["Câu hỏi ảnh tràn nhiều dòng", "Đáp án 1", "Đáp án 2", 1, ""]);
    ws.addRow(["Câu hỏi tiếp theo", "A1", "B1", 1, ""]);

    const toBase64 = (bytes: Uint8Array) =>
      Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(
        "base64",
      );
    const idP = wb.addImage({ base64: toBase64(PNG_1), extension: "png" });
    const idOptA = wb.addImage({ base64: toBase64(PNG_2), extension: "png" });
    const idOptB = wb.addImage({ base64: toBase64(JPEG_1), extension: "jpeg" });
    const idExp = wb.addImage({ base64: toBase64(PNG_1), extension: "png" });
    const idSpan = wb.addImage({ base64: toBase64(PNG_2), extension: "png" });
    const idBroken = wb.addImage({
      base64: Buffer.from(
        "<svg><script>alert(1)</script></svg>",
        "utf8",
      ).toString("base64"),
      extension: "png",
    });

    const twoCellRange = (
      tlCol: number,
      tlRow: number,
      brCol: number,
      brRow: number,
    ): ExcelJS.ImageRange =>
      ({
        tl: { col: tlCol, row: tlRow },
        br: { col: brCol, row: brRow },
      }) as ExcelJS.ImageRange;

    // ExcelJS tl/br uses 0-based row/col (row 1 = Excel Row 2!)
    // Exact oneCellAnchor in Row 2, Col 0 (Prompt)
    ws.addImage(idP, {
      tl: { col: 0, row: 1 },
      ext: { width: 40, height: 40 },
    });
    // Exact twoCellAnchor inside Row 2, Col 1 (Option 1)
    ws.addImage(idOptA, twoCellRange(1, 1, 1.8, 1.8));
    // Exact twoCellAnchor inside Row 2, Col 2 (Option 2)
    ws.addImage(idOptB, twoCellRange(2, 1, 2.8, 1.8));
    // Exact explanation image in Row 2, Col 4
    ws.addImage(idExp, {
      tl: { col: 4, row: 1 },
      ext: { width: 32, height: 32 },
    });
    // Multi-row span across Row 3..4 (0-based row 2 -> 3.6) -> spansMultipleRows = true!
    ws.addImage(idSpan, twoCellRange(0, 2, 0.9, 3.6));
    // Broken/SVG-disguised image in Row 4, Col 0
    ws.addImage(idBroken, {
      tl: { col: 0, row: 3 },
      ext: { width: 32, height: 32 },
    });

    const xlsxBytes = new Uint8Array(await wb.xlsx.writeBuffer());
    const out = await parseXlsxBuffer(xlsxBytes, {
      fileName: "images-batch.xlsx",
      preservePreviewDataUrls: true,
    });

    expect(out.questions).toHaveLength(3);

    // Row 2: Prompt + 2 image-only options (promoted to image_choice) + Explanation image
    const qRow2 = out.questions[0];
    expect(qRow2.source).toMatchObject({
      fileName: "images-batch.xlsx",
      sheetName: "MediaQuiz",
      rowNumber: 2,
    });
    expect(qRow2.questionType).toBe("image_choice");
    expect(qRow2.promptMedia).toHaveLength(1);
    expect(qRow2.promptMedia?.[0].sourceAnchor?.cellRef).toBe("A2");
    expect(qRow2.options).toHaveLength(2);
    expect(qRow2.options[0].media).toHaveLength(1);
    expect(qRow2.options[1].media).toHaveLength(1);
    expect(qRow2.options[1].isCorrect).toBe(true);
    expect(qRow2.explanationMedia).toHaveLength(1);

    // Multi-row span flagged ambiguous + AMBIGUOUS_MEDIA_MAPPING
    const spanningQuestion = out.questions.find((q) => q.ambiguousMedia);
    expect(spanningQuestion).toBeDefined();
    expect(
      spanningQuestion?.issues.some((i) => i.code === "AMBIGUOUS_MEDIA_MAPPING"),
    ).toBe(true);

    // Disguised SVG in Row 4 rejected into brokenMedia + BROKEN_OR_MISSING_IMAGE
    const qRow4 = out.questions[2];
    expect(qRow4.brokenMedia?.length).toBeGreaterThanOrEqual(1);
    expect(qRow4.issues.some((i) => i.code === "BROKEN_OR_MISSING_IMAGE")).toBe(
      true,
    );
  });

  it("detects suspected missing image heuristically (non-fatal warning) and clears cleanly on image attach or 1-click dismissal", () => {
    const baseQ: ParsedQuestion = {
      tempId: "q-diag-1",
      index: 0,
      questionType: "single_choice",
      prompt: "Xem kết quả ở hình bên dưới và cho biết tên cơ cấu này?",
      options: [
        { id: "o1", label: "A", content: "Bánh răng", isCorrect: true, detectedBy: ["asterisk_prefix"] },
        { id: "o2", label: "B", content: "Trục khuỷu", isCorrect: false, detectedBy: [] },
      ],
      tags: [],
      difficulty: "medium",
      detectedBy: ["asterisk_prefix"],
      issues: [],
    };

    const diag = detectSuspectedMissingImage(baseQ);
    expect(diag.suspected).toBe(true);
    expect(diag.matchedPhrase?.toLowerCase()).toContain("hình bên dưới");

    const validatedWarn = validateParsedQuestion(baseQ, 0);
    const susIssue = validatedWarn.issues.find(
      (i) => i.code === "SUSPECTED_MISSING_IMAGE",
    );
    expect(susIssue).toBeDefined();
    expect(susIssue?.severity).toBe("warning");
    expect(
      validatedWarn.issues.filter((i) => i.severity === "error"),
    ).toHaveLength(0);

    // Dismissing clears suspectedMissingImage and warning issue
    const dismissed = validateParsedQuestion(
      { ...validatedWarn, mediaReviewDismissed: true },
      0,
    );
    expect(dismissed.suspectedMissingImage).toBe(false);
    expect(
      dismissed.issues.some((i) => i.code === "SUSPECTED_MISSING_IMAGE"),
    ).toBe(false);

    // Attaching a valid image also clears SUSPECTED_MISSING_IMAGE
    const withImage = validateParsedQuestion(
      {
        ...validatedWarn,
        promptMedia: [
          {
            id: "m1",
            rId: "m1",
            fileName: "fig.png",
            mimeType: "image/png",
            ext: "png",
            byteLength: PNG_1.byteLength,
            previewPath: "/manual/fig.png",
            anchorType: "inline",
            status: "valid",
          },
        ],
      },
      0,
    );
    expect(withImage.suspectedMissingImage).toBe(false);
    expect(
      withImage.issues.some((i) => i.code === "SUSPECTED_MISSING_IMAGE"),
    ).toBe(false);

    // English visual cue triggers too
    expect(
      detectSuspectedMissingImage({
        ...baseQ,
        prompt: "Refer to the diagram below to calculate current I:",
      }).suspected,
    ).toBe(true);
  });

  it("extracts images inside w:txbxContent textboxes and splits <w:br/> line breaks preserving per-line image slot assignment", async () => {
    const bodyXml = `
      <w:p>
        <w:r><w:t>Câu 1: Hình trong textbox:</w:t></w:r>
        <w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox><w:txbxContent><w:p><w:r>${inlineBlip("rIdBox", "box-img")}</w:r></w:p></w:txbxContent></v:textbox></v:shape></w:pict></w:r>
        <w:r><w:br/><w:t>*A. Đáp án A </w:t>${inlineBlip("rIdBrOptA", "opt-a-img")}</w:r>
        <w:r><w:br/><w:t>B. Đáp án B</w:t></w:r>
      </w:p>
    `;

    const bytes = await buildRichDocx(bodyXml, [
      { rId: "rIdBox", target: "media/box.png", bytes: PNG_1 },
      { rId: "rIdBrOptA", target: "media/opt-a.png", bytes: PNG_2 },
    ]);

    const out = await parseDocxBuffer(bytes, { preservePreviewDataUrls: true });
    expect(out.questions).toHaveLength(1);
    const q = out.questions[0];
    expect(q.promptMedia?.map((m) => m.fileName)).toEqual(["box.png"]);
    expect(q.options[0].media?.map((m) => m.fileName)).toEqual(["opt-a.png"]);
    expect(q.options[0].isCorrect).toBe(true);
  });
});
