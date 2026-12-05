import type { Locale, QuestionType } from "@/types/domain";
import type {
  AnswerDetectionSource,
  AnswerRuleMode,
  BatchFileStatus,
  DuplicateMatchKind,
  DuplicateScope,
  ImportFormat,
  ImportFormatGroup,
  NearDuplicateSubReason,
  OccurrencePersistenceResult,
  QuestionSourceTracking,
  QuestionUserDecision,
  SmartReviewFilterKey,
  UnimportedReasonKind,
} from "@/types/import";

export function getQuestionTypeLabel(
  questionType: QuestionType,
  locale: Locale,
): string {
  const vi: Record<QuestionType, string> = {
    single_choice: "Một đáp án",
    multiple_choice: "Nhiều đáp án",
    true_false: "Đúng / Sai",
    flashcard: "Thẻ ghi nhớ",
    short_answer: "Tự luận ngắn",
    fill_in_blank: "Điền khuyết",
    numerical: "Đáp án số",
    image_choice: "Chọn theo hình ảnh",
    ordering: "Sắp xếp thứ tự",
    matching: "Ghép cặp",
    image_hotspot: "Điểm nóng trên hình",
    reading_passage: "Đọc hiểu theo đoạn",
    listening: "Nghe hiểu",
  };
  const en: Record<QuestionType, string> = {
    single_choice: "Single Choice",
    multiple_choice: "Multiple Choice",
    true_false: "True / False",
    flashcard: "Flashcard",
    short_answer: "Short Answer",
    fill_in_blank: "Fill in the Blank",
    numerical: "Numerical",
    image_choice: "Image Choice",
    ordering: "Ordering",
    matching: "Matching",
    image_hotspot: "Image Hotspot",
    reading_passage: "Reading Passage",
    listening: "Listening",
  };
  return locale === "en" ? en[questionType] : vi[questionType];
}

export function getImportStepLabels(locale: Locale): Array<{
  step: 1 | 2 | 3;
  title: string;
  short: string;
}> {
  if (locale === "en") {
    return [
      { step: 1, title: "Choose Files or Paste", short: "Choose Files" },
      { step: 2, title: "Preview & Confirm", short: "Preview" },
      { step: 3, title: "Done", short: "Done" },
    ];
  }
  return [
    { step: 1, title: "Chọn tệp / Dán nội dung", short: "Chọn tệp" },
    { step: 2, title: "Xem trước & Xác nhận", short: "Xem trước" },
    { step: 3, title: "Hoàn tất", short: "Hoàn tất" },
  ];
}

export function getFormatLabel(format: ImportFormat, locale: Locale): string {
  const vi: Record<ImportFormat, string> = {
    eduquiz_txt: "Văn bản EduQuiz (*B.)",
    word_answer_key: "Word / Văn bản có bảng đáp án",
    docx_ooxml: "Microsoft Word (.docx)",
    docx_multimedia: "Word có hình ảnh (.docx)",
    xlsx_wayground: "Excel mẫu Wayground / Quizizz (.xlsx)",
    xlsx_generic: "Bảng tính Excel (.xlsx)",
    quizlet_tsv: "Thẻ ghi nhớ Quizlet (Tab / ký tự tách)",
    csv: "Bảng tính CSV (.csv)",
    json: "StudyHub JSON (.json)",
    txt_generic: "Văn bản trắc nghiệm (.txt)",
    pdf_text: "Tài liệu PDF (.pdf)",
  };
  const en: Record<ImportFormat, string> = {
    eduquiz_txt: "EduQuiz Text (*B.)",
    word_answer_key: "Word / Text with Answer Key",
    docx_ooxml: "Microsoft Word (.docx)",
    docx_multimedia: "Word with Images (.docx)",
    xlsx_wayground: "Wayground / Quizizz Excel (.xlsx)",
    xlsx_generic: "Excel Spreadsheet (.xlsx)",
    quizlet_tsv: "Quizlet Flashcards (TSV / Delimiter)",
    csv: "CSV Spreadsheet (.csv)",
    json: "StudyHub JSON (.json)",
    txt_generic: "Numbered Questions Text (.txt)",
    pdf_text: "PDF Document (.pdf)",
  };
  return locale === "en" ? en[format] : vi[format];
}

export function getAnswerRuleLabel(
  mode: AnswerRuleMode,
  locale: Locale,
): { title: string; description: string } {
  const vi: Record<AnswerRuleMode, { title: string; description: string }> = {
    auto: {
      title: "Tự động nhận diện (Khuyên dùng)",
      description:
        "Tự động đọc dòng đáp án, bảng đáp án cuối, dấu *, tô sáng, màu chữ, in đậm hoặc gạch chân.",
    },
    asterisk_prefix: {
      title: "Dấu sao đầu dòng (*B.)",
      description: "Chỉ nhận diện lựa chọn bắt đầu bằng dấu *, [*] hoặc [x].",
    },
    inline_answer_key: {
      title: "Dòng đáp án ngay dưới câu hỏi",
      description: "Nhận diện Đáp án: A, ANSWER: B, Correct answer: C, Key: D.",
    },
    end_answer_key: {
      title: "Bảng đáp án cuối tài liệu",
      description:
        "Khớp theo số thứ tự từng chương (hỗ trợ đánh số lại từ Câu 1 ở mỗi chương mới).",
    },
    docx_bold: {
      title: "Chữ in đậm trong Word (Bold)",
      description:
        "Nhận diện lựa chọn in đậm trong tệp .docx (tự bỏ qua nếu cả 4 đáp án đều đậm).",
    },
    docx_highlight: {
      title: "Tô sáng / Nền màu trong Word",
      description: "Nhận diện lựa chọn được bôi vàng, tô sáng hoặc tô nền.",
    },
    docx_font_color: {
      title: "Màu chữ nổi bật trong Word",
      description:
        "Nhận diện lựa chọn có màu chữ khác biệt (VD: đỏ, xanh dương, xanh lá).",
    },
    docx_underline: {
      title: "Gạch chân trong Word",
      description: "Nhận diện lựa chọn được gạch chân trong tệp .docx.",
    },
  };

  const en: Record<AnswerRuleMode, { title: string; description: string }> = {
    auto: {
      title: "Auto-detect (Recommended)",
      description:
        "Reads inline keys, end-of-doc keys, * markers, highlight, font color, bold, or underline automatically.",
    },
    asterisk_prefix: {
      title: "Asterisk Prefix (*B.)",
      description: "Only detect options prefixed with *, [*], or [x].",
    },
    inline_answer_key: {
      title: "Inline Answer Line",
      description: "Detect ANSWER: A, Correct answer: B, Đáp án: C, Key: D.",
    },
    end_answer_key: {
      title: "End-of-Document Answer Key",
      description:
        "Maps by chapter and question number (supports multi-chapter numbering resets).",
    },
    docx_bold: {
      title: "Word Bold Formatting",
      description:
        "Detect bolded options in .docx (ignores baseline bold when all options are bold).",
    },
    docx_highlight: {
      title: "Word Highlight / Shading",
      description: "Detect highlighted or background-shaded options in .docx.",
    },
    docx_font_color: {
      title: "Word Font Color",
      description:
        "Detect options styled in a distinct font color (e.g., red, blue, green).",
    },
    docx_underline: {
      title: "Word Underline Formatting",
      description: "Detect underlined options in .docx.",
    },
  };

  return locale === "en" ? en[mode] : vi[mode];
}

export function getDetectionSourceBadge(
  source: AnswerDetectionSource,
  locale: Locale,
): string {
  const vi: Record<AnswerDetectionSource, string> = {
    asterisk_prefix: "Dấu *",
    inline_answer_key: "Dòng đáp án",
    end_answer_key: "Bảng đáp án",
    docx_bold: "In đậm",
    docx_highlight: "Tô sáng",
    docx_font_color: "Màu chữ",
    docx_underline: "Gạch chân",
    column_mapping: "Cột bảng tính",
    json_explicit: "JSON",
    manual: "Chỉnh tay",
    none: "Chưa có đáp án",
  };
  const en: Record<AnswerDetectionSource, string> = {
    asterisk_prefix: "Asterisk *",
    inline_answer_key: "Inline Key",
    end_answer_key: "Answer Key",
    docx_bold: "Bold",
    docx_highlight: "Highlight",
    docx_font_color: "Font Color",
    docx_underline: "Underline",
    column_mapping: "Column",
    json_explicit: "JSON",
    manual: "Manual",
    none: "No Answer",
  };
  return locale === "en" ? en[source] : vi[source];
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function getFormatGroupLabel(
  group: ImportFormatGroup | null,
  locale: Locale,
): string {
  if (!group) {
    return locale === "en" ? "Unsupported" : "Chưa hỗ trợ";
  }
  const labels: Record<ImportFormatGroup, { vi: string; en: string }> = {
    word: { vi: "Word (.docx)", en: "Word (.docx)" },
    excel: { vi: "Excel (.xlsx)", en: "Excel (.xlsx)" },
    pdf: { vi: "PDF (.pdf)", en: "PDF (.pdf)" },
    csv: { vi: "CSV (.csv)", en: "CSV (.csv)" },
    tsv: { vi: "Quizlet (.tsv)", en: "Quizlet (.tsv)" },
    txt: { vi: "Văn bản (.txt, .md)", en: "Text (.txt, .md)" },
    json: { vi: "JSON (.json)", en: "JSON (.json)" },
  };
  return locale === "en" ? labels[group].en : labels[group].vi;
}

export function getBatchFileStatusLabel(
  status: BatchFileStatus,
  locale: Locale,
): string {
  const map: Record<BatchFileStatus, { vi: string; en: string }> = {
    queued: { vi: "Đang chờ", en: "Queued" },
    validating: { vi: "Kiểm tra tệp", en: "Validating" },
    uploading: { vi: "Đang tải lên", en: "Uploading" },
    parsing: { vi: "Đang phân tích", en: "Parsing" },
    done: { vi: "Hoàn tất", en: "Done" },
    error: { vi: "Lỗi", en: "Error" },
    duplicate_file: { vi: "Tệp trùng", en: "Duplicate file" },
    cancelled: { vi: "Đã hủy", en: "Cancelled" },
  };
  return locale === "en" ? map[status].en : map[status].vi;
}

export function localizeBatchFileError(
  errorCode: string | undefined,
  fallbackMessage: string | undefined,
  fileName: string,
  locale: Locale,
): string {
  const vi = locale !== "en";
  switch (errorCode) {
    case "LEGACY_DOC_UNSUPPORTED": {
      const isXls = fileName.toLowerCase().endsWith(".xls");
      if (vi) {
        return isXls
          ? `Không hỗ trợ tệp Excel cũ (.xls). Vui lòng mở "${fileName}" và lưu lại dưới dạng .xlsx (Excel Workbook) rồi tải lên lại.`
          : `Không hỗ trợ tệp Word cũ (.doc). Vui lòng mở "${fileName}" và lưu lại dưới dạng .docx (Word Document) rồi tải lên lại.`;
      }
      return (
        fallbackMessage ??
        `Legacy binary Office file is unsupported. Please save "${fileName}" as ${isXls ? ".xlsx" : ".docx"} and re-upload.`
      );
    }
    case "MACRO_FILE_REJECTED":
      return vi
        ? `Tệp chứa macro (${fileName}) bị từ chối vì lý do bảo mật. Vui lòng lưu lại không kèm macro dưới dạng .docx hoặc .xlsx.`
        : fallbackMessage ??
          `Macro-enabled file "${fileName}" was rejected for security. Save without macros as .docx or .xlsx.`;
    case "UNSUPPORTED_EXTENSION":
      return vi
        ? `Định dạng tệp "${fileName}" chưa được hỗ trợ. Chỉ chấp nhận: .docx, .xlsx, .pdf, .csv, .tsv, .txt, .md, .json.`
        : fallbackMessage ??
          `Unsupported format for "${fileName}". Allowed: .docx, .xlsx, .pdf, .csv, .tsv, .txt, .md, .json.`;
    case "EMPTY_FILE":
      return vi
        ? `Tệp "${fileName}" bị rỗng (0 bytes).`
        : fallbackMessage ?? `File "${fileName}" is empty (0 bytes).`;
    case "FILE_TOO_LARGE":
      return vi
        ? `Tệp "${fileName}" vượt quá giới hạn tối đa 15 MB.`
        : fallbackMessage ?? `File "${fileName}" exceeds the 15 MB limit.`;
    case "INCOMPATIBLE_FORMAT_GROUP":
      return vi
        ? `Tệp "${fileName}" khác nhóm định dạng với các tệp đang chọn trong đợt này. Hãy nhập riêng hoặc xóa các tệp trước đó.`
        : fallbackMessage ??
          `File "${fileName}" belongs to a different format group and cannot be mixed in this batch.`;
    case "DUPLICATE_FILE":
      return vi
        ? `Tệp "${fileName}" trùng nội dung hoặc đã có trong hàng đợi hiện tại.`
        : fallbackMessage ?? `File "${fileName}" is already queued in this batch.`;
    case "BATCH_CANCELLED":
      return vi ? "Đã hủy xử lý tệp này." : "Processing cancelled.";
    default:
      return (
        fallbackMessage ??
        (vi
          ? `Không thể đọc tệp "${fileName}". Vui lòng kiểm tra lại định dạng.`
          : `Failed to parse "${fileName}".`)
      );
  }
}

export function getSmartReviewFilterMeta(
  key: SmartReviewFilterKey,
  locale: Locale,
): { label: string; shortLabel: string; description: string } {
  const vi = locale !== "en";
  switch (key) {
    case "all":
      return {
        label: vi ? "Tất cả câu hỏi" : "All Questions",
        shortLabel: vi ? "Tất cả" : "All",
        description: vi ? "Toàn bộ câu hỏi đã trích xuất" : "All detected questions",
      };
    case "ready":
      return {
        label: vi ? "Hợp lệ, sẵn sàng" : "Ready to Import",
        shortLabel: vi ? "Sẵn sàng" : "Ready",
        description: vi ? "Đủ dữ liệu và không bị loại trừ" : "Valid and included",
      };
    case "has_images":
      return {
        label: vi ? "Có hình ảnh" : "Has Images",
        shortLabel: vi ? "Có ảnh" : "Has Images",
        description: vi ? "Câu hỏi có ít nhất 1 ảnh hợp lệ" : "At least 1 valid image",
      };
    case "has_option_images":
      return {
        label: vi ? "Có ảnh đáp án" : "Option Images",
        shortLabel: vi ? "Ảnh đáp án" : "Option Images",
        description: vi ? "Ít nhất một phương án có ảnh" : "Options contain images",
      };
    case "has_explanation_images":
      return {
        label: vi ? "Có ảnh lời giải" : "Explanation Images",
        shortLabel: vi ? "Ảnh lời giải" : "Explanation Images",
        description: vi ? "Phần giải thích có hình ảnh" : "Explanation contains images",
      };
    case "media_issues":
      return {
        label: vi ? "Ảnh lỗi / Nghi ngờ thiếu" : "Media Issues",
        shortLabel: vi ? "Lỗi / thiếu ảnh" : "Media Issues",
        description: vi
          ? "Ảnh hỏng, vị trí nổi hoặc nhắc tới hình chưa đính kèm"
          : "Broken, floating, or suspected missing images",
      };
    case "duplicates":
      return {
        label: vi ? "Trùng lặp" : "Duplicates",
        shortLabel: vi ? "Trùng lặp" : "Duplicates",
        description: vi
          ? "Trùng trong tệp, giữa các tệp, gần giống hoặc trùng bộ cũ"
          : "Exact, cross-file, near-duplicate, or existing bank matches",
      };
    case "exact_duplicates":
      return {
        label: vi ? "Trùng lặp chính xác" : "Exact Duplicates",
        shortLabel: vi ? "Trùng chính xác" : "Exact Dup",
        description: vi
          ? "Trùng khớp 100% nội dung và hình ảnh trong lô hoặc học phần"
          : "100% matching text and media in batch or existing bank",
      };
    case "missing_answer":
      return {
        label: vi ? "Thiếu đáp án đúng" : "Missing Answer",
        shortLabel: vi ? "Thiếu đáp án" : "Missing Answer",
        description: vi ? "Chưa xác định được đáp án đúng" : "No correct answer marked",
      };
    case "format_errors":
      return {
        label: vi ? "Lỗi định dạng" : "Format Errors",
        shortLabel: vi ? "Lỗi định dạng" : "Format Errors",
        description: vi ? "Thiếu đề bài, ít lựa chọn hoặc sai cấu trúc" : "Structural or format errors",
      };
    case "excluded":
      return {
        label: vi ? "Đã loại trừ" : "Excluded",
        shortLabel: vi ? "Đã loại" : "Excluded",
        description: vi
          ? "Câu hỏi bạn đã chọn bỏ qua khỏi lần nhập này (có thể khôi phục)"
          : "Occurrences excluded from this import (reversible)",
      };
    case "merged":
      return {
        label: vi ? "Đã gộp câu hỏi" : "Merged",
        shortLabel: vi ? "Đã gộp" : "Merged",
        description: vi
          ? "Câu hỏi đã được chọn gộp vào một bản ghi đích"
          : "Occurrences merged into a target question",
      };
  }
}

export function getDuplicateMatchLabel(
  kind: DuplicateMatchKind,
  scope: DuplicateScope | undefined,
  similarity: number | undefined,
  locale: Locale,
  subReason?: NearDuplicateSubReason,
): string {
  const vi = locale !== "en";
  if (kind === "none") {
    return vi ? "Bản gốc" : "Original";
  }
  if (kind === "same_text_different_image") {
    return vi
      ? "Giống văn bản — Khác hình ảnh"
      : "Same text — Different image";
  }
  if (kind === "near_duplicate") {
    if (subReason === "reordered_options") {
      return vi
        ? "Giống câu hỏi — Đảo thứ tự đáp án"
        : "Same question — Reordered options";
    }
    if (subReason === "different_correct_answer") {
      return vi
        ? "Nội dung tương tự — Khác đáp án đúng"
        : "Similar content — Different correct answer";
    }
    const pct = Math.round((similarity ?? 0.82) * 100);
    return vi ? `Nội dung tương tự ${pct}%` : `${pct}% Similar content`;
  }
  if (scope === "existing_bank") {
    return vi ? "Trùng hoàn toàn bộ cũ" : "100% Match in study set";
  }
  if (scope === "cross_file") {
    return vi ? "Trùng hoàn toàn giữa các tệp" : "100% Cross-file duplicate";
  }
  return vi ? "Trùng hoàn toàn trong tệp" : "100% Exact duplicate";
}

export function formatSourceLocation(
  source: QuestionSourceTracking | null | undefined,
  locale: Locale,
): string | null {
  if (!source?.fileName?.trim()) return null;
  const vi = locale !== "en";
  const parts: string[] = [source.fileName.trim()];
  if (source.sheetName?.trim()) {
    parts.push(source.sheetName.trim());
  }
  if (typeof source.rowNumber === "number" && Number.isFinite(source.rowNumber)) {
    parts.push(vi ? `D${source.rowNumber}` : `Row ${source.rowNumber}`);
  } else if (
    typeof source.pageNumber === "number" &&
    Number.isFinite(source.pageNumber)
  ) {
    parts.push(vi ? `Tr.${source.pageNumber}` : `P.${source.pageNumber}`);
  }
  if (
    typeof source.questionIndexInFile === "number" &&
    Number.isFinite(source.questionIndexInFile)
  ) {
    parts.push(
      vi ? `Câu #${source.questionIndexInFile}` : `Q#${source.questionIndexInFile}`,
    );
  }
  return parts.join(" · ");
}

export function formatSourceMetadataBadge(
  meta: Record<string, unknown> | null | undefined,
  locale: Locale,
): { shortLabel: string; fullTitle: string } | null {
  if (!meta) return null;
  const rawFile = meta.source_file_name;
  if (typeof rawFile !== "string" || !rawFile.trim()) return null;
  const vi = locale !== "en";
  const fileName = rawFile.trim();
  const sheetName =
    typeof meta.source_sheet_name === "string" && meta.source_sheet_name.trim()
      ? meta.source_sheet_name.trim()
      : null;
  const rowNumber =
    typeof meta.source_row_number === "number" && Number.isFinite(meta.source_row_number)
      ? meta.source_row_number
      : null;
  const pageNumber =
    typeof meta.source_page_number === "number" &&
    Number.isFinite(meta.source_page_number)
      ? meta.source_page_number
      : null;
  const qIndex =
    typeof meta.source_question_index === "number" &&
    Number.isFinite(meta.source_question_index)
      ? meta.source_question_index
      : null;

  const parts: string[] = [fileName];
  if (sheetName) parts.push(sheetName);
  if (rowNumber !== null) {
    parts.push(vi ? `D${rowNumber}` : `R${rowNumber}`);
  } else if (pageNumber !== null) {
    parts.push(vi ? `Tr.${pageNumber}` : `P.${pageNumber}`);
  } else if (qIndex !== null) {
    parts.push(`#${qIndex}`);
  }

  const fullParts = [...parts];
  if (qIndex !== null && (rowNumber !== null || pageNumber !== null)) {
    fullParts.push(vi ? `Câu #${qIndex}` : `Q#${qIndex}`);
  }

  return {
    shortLabel: parts.join(" · "),
    fullTitle: fullParts.join(" · "),
  };
}

export function getUserDecisionLabel(
  decision: QuestionUserDecision,
  locale: Locale,
): string {
  const vi = locale !== "en";
  switch (decision.action) {
    case "keep":
      return vi ? "Giữ tất cả" : "Keep";
    case "merge_into":
      return vi ? "Gộp vào câu đích" : "Merge into target";
    case "exclude":
      if (decision.reason === "duplicate_skip") {
        return vi ? "Bỏ qua trùng lặp" : "Excluded (duplicate)";
      }
      if (decision.reason === "invalid_skip") {
        return vi ? "Bỏ qua lỗi" : "Excluded (invalid)";
      }
      return vi ? "Đã loại trừ" : "Excluded";
  }
}

export function getPersistenceResultLabel(
  result: OccurrencePersistenceResult,
  locale: Locale,
): string {
  const vi = locale !== "en";
  switch (result) {
    case "persisted":
      return vi ? "Đã lưu mới" : "Persisted";
    case "excluded":
      return vi ? "Đã loại trừ theo lựa chọn" : "Excluded by user";
    case "consolidated":
      return vi ? "Đã gộp câu hỏi" : "Consolidated";
    case "pending_correction":
      return vi ? "Chờ sửa lỗi" : "Pending correction";
    case "failed":
      return vi ? "Lưu thất bại" : "Failed";
  }
}

export function getImportErrorCodeLabel(
  code: string | null | undefined,
  locale: Locale,
): string {
  const vi = locale !== "en";
  const normalized = (code ?? "").trim().toUpperCase();
  switch (normalized) {
    case "EMPTY_PROMPT":
      return vi ? "Đề bài đang trống." : "Question prompt is empty.";
    case "PROMPT_TOO_LONG":
      return vi
        ? "Đề bài vượt giới hạn ký tự cho phép (tối đa 10.000 ký tự)."
        : "Prompt exceeds maximum allowed length (10,000 characters).";
    case "TOO_FEW_OPTIONS":
      return vi
        ? "Cần ít nhất 2 phương án hợp lệ."
        : "At least 2 valid options are required.";
    case "TOO_MANY_OPTIONS":
      return vi
        ? "Số lượng phương án vượt giới hạn tối đa (tối đa 10 phương án)."
        : "Too many options (maximum 10 per question).";
    case "TOO_MANY_MEDIA":
      return vi
        ? "Số hình ảnh đính kèm vượt quá giới hạn cho phép."
        : "Too many media attachments on this question.";
    case "NO_CORRECT_ANSWER":
    case "INVALID_CORRECT_ANSWER":
      return vi
        ? "Chưa có đáp án đúng hợp lệ."
        : "No valid correct answer marked.";
    case "EMPTY_FLASHCARD_BACK":
      return vi
        ? "Thẻ ghi nhớ đang thiếu nội dung mặt sau."
        : "Flashcard is missing back-side content.";
    case "MERGE_TARGET_NOT_FOUND":
    case "MERGE_TARGET_UNAVAILABLE":
      return vi
        ? "Không tìm thấy câu hỏi đích để gộp."
        : "Merge target question was not found.";
    case "EXACT_DUPLICATE_SKIPPED":
      return vi
        ? "Bỏ qua theo lựa chọn bỏ câu trùng hoàn toàn (trùng 100%)."
        : "Skipped exact 100% duplicate per selected duplicate option.";
    case "MEDIA_UPLOAD_FAILED":
      return vi
        ? "Lỗi tải lưu hình ảnh đính kèm của câu hỏi."
        : "Failed to upload or save attached question media.";
    case "DB_WRITE_ERROR":
    case "COMMIT_FAILED":
      return vi
        ? "Lỗi ghi cơ sở dữ liệu khi lưu câu hỏi."
        : "Database write error while saving this question.";
    case "UNACCOUNTED_OCCURRENCE":
      return vi
        ? "Câu hỏi chưa được ghi nhận trong phản hồi máy chủ."
        : "Question was not confirmed persisted by the server.";
    case "VALIDATION_ERROR":
      return vi
        ? "Dữ liệu câu hỏi không đạt kiểm tra hợp lệ."
        : "Question failed server validation.";
    case "CHUNK_TIMEOUT":
    case "NETWORK_ERROR":
      return vi
        ? "Mất kết nối hoặc quá thời gian xử lý gói dữ liệu."
        : "Network error or chunk processing timed out.";
    default:
      return normalized
        ? vi
          ? `Mã lỗi: ${normalized}`
          : `Error code: ${normalized}`
        : vi
          ? "Không thể lưu câu hỏi này."
          : "Could not save this question.";
  }
}

export function getUnimportedReasonLabel(
  params: {
    reasonKind?: UnimportedReasonKind | null;
    errorCode?: string | null;
    reasonDetail?: string | null;
    isDuplicateSkipManual?: boolean;
  },
  locale: Locale,
): string {
  const vi = locale !== "en";
  switch (params.reasonKind) {
    case "manual_excluded":
      if (params.isDuplicateSkipManual) {
        return vi
          ? "Người dùng chọn bỏ bản trùng này khi xem xét cặp câu trùng."
          : "Excluded by user during duplicate comparison.";
      }
      return vi
        ? "Người dùng chủ động chọn bỏ qua câu hỏi này ở bước xem trước."
        : "Manually excluded by user in preview.";
    case "duplicate_policy_skip":
      return vi
        ? "Người dùng chọn chế độ bỏ qua câu trùng lặp (trùng hoàn toàn 100%)."
        : "Skipped exact 100% duplicate per selected duplicate option.";
    case "missing_correct_answer":
      return vi
        ? "Chưa có đáp án đúng hợp lệ (đang chờ bổ sung đáp án)."
        : "Missing a valid correct answer (waiting for correction).";
    case "validation_error":
      if (params.errorCode) {
        return getImportErrorCodeLabel(params.errorCode, locale);
      }
      return vi
        ? "Lỗi định dạng câu hỏi (thiếu đề bài hoặc chưa đủ phương án hợp lệ)."
        : "Format validation error (missing prompt or insufficient valid options).";
    case "media_upload_failed":
      return vi
        ? "Lỗi lưu tệp hình ảnh / âm thanh đính kèm của câu hỏi."
        : "Failed to save attached image or media file.";
    case "merge_target_unavailable":
      return vi
        ? "Không tìm thấy câu hỏi đích để gộp nội dung."
        : "Target question for merge was unavailable.";
    case "db_write_error":
      if (params.errorCode && params.errorCode !== "DB_WRITE_ERROR") {
        return getImportErrorCodeLabel(params.errorCode, locale);
      }
      return vi
        ? "Lỗi lưu dữ liệu vào cơ sở dữ liệu."
        : "Database error while saving question.";
    default:
      if (params.errorCode) {
        return getImportErrorCodeLabel(params.errorCode, locale);
      }
      if (params.reasonDetail?.trim()) {
        return params.reasonDetail.trim();
      }
      return vi ? "Chưa được lưu vào học phần." : "Not saved to study set.";
  }
}
