import { describe, expect, it } from "vitest";
import {
  getReversedWriteAnswer,
  gradeWriteAnswer,
  isLongOpenAnswer,
  normalizeNumericCanonical,
  normalizeShortAnswerSqlCompatible,
  normalizeWriteText,
} from "@/lib/learning/write-grader";

describe("Deterministic Write Mode Grader (write-grader.ts)", () => {
  it("supports multiple pre-defined accepted answers", () => {
    const accepted = [
      { answer_text: "Hà Nội", match_mode: "case_insensitive" as const },
      { answer_text: "Thủ đô Hà Nội", match_mode: "case_insensitive" as const },
    ];

    expect(gradeWriteAnswer("hà nội", accepted, { strict: false }).isCorrect).toBe(true);
    expect(gradeWriteAnswer("Thủ đô Hà Nội", accepted, { strict: false }).isCorrect).toBe(true);
    expect(gradeWriteAnswer("Đà Nẵng", accepted, { strict: false }).isCorrect).toBe(false);
  });

  it("enforces strict mode (case-sensitive & punctuation-sensitive) vs flexible mode", () => {
    const accepted = [{ answer_text: "HyperText Markup Language.", match_mode: "case_insensitive" as const }];

    // Strict mode rejects casing/punctuation mismatch
    expect(
      gradeWriteAnswer("hypertext markup language", accepted, { strict: true }).isCorrect,
    ).toBe(false);
    expect(
      gradeWriteAnswer("HyperText Markup Language.", accepted, { strict: true }).isCorrect,
    ).toBe(true);

    // Flexible mode ignores case, collapses whitespace, ignores punctuation
    expect(
      gradeWriteAnswer("  hypertext   markup language  ", accepted, {
        strict: false,
        ignoreCase: true,
        collapseWhitespace: true,
        ignorePunctuation: true,
      }).isCorrect,
    ).toBe(true);
  });

  it("handles Vietnamese diacritics strictly by default and optionally ignores them when configured", () => {
    const accepted = [{ answer_text: "Giải tích", match_mode: "case_insensitive" as const }];

    // Default flexible does NOT drop diacritics (no arbitrary fuzzy matching!)
    expect(
      gradeWriteAnswer("giai tich", accepted, {
        strict: false,
        ignoreDiacritics: false,
      }).isCorrect,
    ).toBe(false);

    // Explicit ignoreDiacritics flag or match_mode: 'ignore_diacritics' matches deterministically (including đ -> d)
    expect(
      gradeWriteAnswer("giai tich", accepted, {
        strict: false,
        ignoreDiacritics: true,
      }).isCorrect,
    ).toBe(true);

    const acceptedWithD = [{ answer_text: "Định lý", match_mode: "ignore_diacritics" as const }];
    expect(gradeWriteAnswer("dinh ly", acceptedWithD, { strict: false }).isCorrect).toBe(true);
  });

  it("keeps typo tolerance off unless the caller opts in", () => {
    const accepted = [{ answer_text: "mitochondria", match_mode: "case_insensitive" as const }];
    expect(gradeWriteAnswer("mitochondra", accepted, { strict: false }).isCorrect).toBe(false);
  });

  it("accepts a small typo when Write mode opts in", () => {
    const accepted = [{ answer_text: "environment" }];
    const options = { allowTypos: true };

    expect(gradeWriteAnswer("enviroment", accepted, options)).toMatchObject({
      isCorrect: true,
      isApproximate: true,
      matchedAnswer: "environment",
    });
    expect(gradeWriteAnswer("enviornment", accepted, options).isCorrect).toBe(true);
    expect(gradeWriteAnswer("envirment", accepted, options).isCorrect).toBe(false);
    expect(gradeWriteAnswer("hidered", [{ answer_text: "hindered" }], options).isCorrect).toBe(false);
  });

  it("prefers a listed exact answer over a near match", () => {
    const accepted = [{ answer_text: "environment" }, { answer_text: "environments" }];

    expect(gradeWriteAnswer("environments", accepted, { allowTypos: true })).toMatchObject({
      isCorrect: true,
      matchedAnswer: "environments",
    });
    expect(gradeWriteAnswer("environments", accepted, { allowTypos: true }).isApproximate).toBeUndefined();
  });

  it("keeps strict matches, numeric answers and digit-bearing answers out of typo grading", () => {
    const options = { allowTypos: true };
    expect(gradeWriteAnswer("enviroment", [{ answer_text: "environment" }], {
      ...options,
      strict: true,
    }).isCorrect).toBe(false);
    expect(gradeWriteAnswer("enviroment", [{ answer_text: "environment", match_mode: "exact" }], options).isCorrect).toBe(false);
    expect(gradeWriteAnswer("1234567891", [{ answer_text: "1234567890", match_mode: "numeric" }], options).isCorrect).toBe(false);
    expect(gradeWriteAnswer("Windows 10", [{ answer_text: "Windows 11" }], options).isCorrect).toBe(false);
  });

  it("uses the original term as the answer only for flashcards with two text faces", () => {
    const card = { question_type: "flashcard" as const, prompt: " environment ", back_text: "môi trường" };
    expect(getReversedWriteAnswer(card)).toEqual({
      answer_text: "environment",
      match_mode: "case_insensitive",
    });
    expect(getReversedWriteAnswer({ ...card, question_type: "short_answer" })).toBeNull();
    expect(getReversedWriteAnswer({ ...card, back_text: " " })).toBeNull();
    expect(getReversedWriteAnswer({ ...card, prompt: "" })).toBeNull();
  });

  it("supports deterministic numeric matching", () => {
    const accepted = [{ answer_text: "3.5", match_mode: "numeric" as const }];
    expect(gradeWriteAnswer("3.50", accepted, { strict: false }).isCorrect).toBe(true);
    expect(gradeWriteAnswer(" 3.5 ", accepted, { strict: false }).isCorrect).toBe(true);
    expect(gradeWriteAnswer("3.51", accepted, { strict: false }).isCorrect).toBe(false);
  });

  it("detects long/open-ended answers that should offer self-assessment", () => {
    expect(isLongOpenAnswer(["H2O"])).toBe(false);
    expect(isLongOpenAnswer(["Quang hợp"])).toBe(false);
    expect(
      isLongOpenAnswer([
        "Quá trình quang hợp là quá trình thực vật sử dụng ánh sáng mặt trời để tổng hợp chất hữu cơ từ CO2 và nước.",
      ]),
    ).toBe(true);
    expect(isLongOpenAnswer(["Line 1\nLine 2"])).toBe(true);
  });

  it("normalizes strings predictably", () => {
    expect(
      normalizeWriteText("  Độc   lập, Tự do! ", {
        ignoreCase: true,
        collapseWhitespace: true,
        ignorePunctuation: true,
        ignoreDiacritics: true,
      }),
    ).toBe("doc lap tu do");
  });

  it("matches Migration 0005 SQL trim_scale numeric semantics for 10, 100, 0, and 1.50 (SH-007 regression)", () => {
    expect(normalizeNumericCanonical("10")).toBe("10");
    expect(normalizeNumericCanonical("100")).toBe("100");
    expect(normalizeNumericCanonical("100.00")).toBe("100");
    expect(normalizeNumericCanonical("0")).toBe("0");
    expect(normalizeNumericCanonical("0.00")).toBe("0");
    expect(normalizeNumericCanonical("-0")).toBe("0");
    expect(normalizeNumericCanonical("1.50")).toBe("1.5");
    expect(normalizeNumericCanonical("3,50")).toBe("3.5");

    // 1 must NEVER falsely pass when correct answer is 10 or 100!
    expect(
      gradeWriteAnswer("1", [{ answer_text: "10", match_mode: "numeric" }]).isCorrect,
    ).toBe(false);
    expect(
      gradeWriteAnswer("1", [{ answer_text: "100", match_mode: "numeric" }]).isCorrect,
    ).toBe(false);
    // 0 MUST match 0 and 0.0!
    expect(
      gradeWriteAnswer("0", [{ answer_text: "0", match_mode: "numeric" }]).isCorrect,
    ).toBe(true);
    expect(
      gradeWriteAnswer("0.0", [{ answer_text: "0", match_mode: "numeric" }]).isCorrect,
    ).toBe(true);
    expect(normalizeShortAnswerSqlCompatible("0", "numeric")).toBe("0");
    expect(normalizeShortAnswerSqlCompatible("100.00", "numeric")).toBe("100");
  });
});
