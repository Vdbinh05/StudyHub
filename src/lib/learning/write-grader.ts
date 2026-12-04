import type { AnswerMatchMode, Question } from "@/types/domain";

export interface AcceptedWriteAnswer {
  answer_text: string;
  normalized_answer?: string;
  match_mode?: AnswerMatchMode;
}

export interface WriteNormalizationOptions {
  ignoreCase?: boolean;
  collapseWhitespace?: boolean;
  ignorePunctuation?: boolean;
  ignoreDiacritics?: boolean;
}

export interface WriteGradeOptions extends WriteNormalizationOptions {
  strict?: boolean;
  allowTypos?: boolean;
}

export interface WriteGradeResult {
  isCorrect: boolean;
  isApproximate?: true;
  matchedAnswer: string | null;
  normalizedUserAnswer: string;
}

/**
 * Strip Vietnamese and Latin combining diacritics deterministically.
 */
function stripDiacritics(input: string): string {
  return input
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .normalize("NFC");
}

/**
 * Deterministically normalize a typed text answer according to explicit flags.
 */
export function normalizeWriteText(
  input: string,
  options: WriteNormalizationOptions = {},
): string {
  let result = input.normalize("NFC").trim();

  if (options.ignoreDiacritics) {
    result = stripDiacritics(result);
  }
  if (options.ignorePunctuation) {
    // Remove punctuation characters while keeping letters, numbers, and whitespace
    result = result.replace(/[^\p{L}\p{N}\s]/gu, " ");
  }
  if (options.collapseWhitespace ?? true) {
    result = result.replace(/\s+/g, " ").trim();
  }
  if (options.ignoreCase) {
    result = result.toLowerCase();
  }

  return result;
}

function parseNumericStrict(input: string): number | null {
  const trimmed = input.trim().replace(/\s+/g, "").replace(/,/g, ".");
  if (!trimmed) return null;
  // Support standard decimal numbers (with optional leading sign)
  if (!/^[+-]?(\d+(\.\d+)?|\.\d+)$/.test(trimmed)) {
    return null;
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) return null;
  return Object.is(value, -0) ? 0 : value;
}

/**
 * Exact canonical numeric formatting matching PostgreSQL 13+ `trim_scale(v_num)::text`:
 * - "10" -> "10", "100.00" -> "100", "0" / "0.00" / "-0" -> "0", "1.50" -> "1.5", "3,5" -> "3.5"
 * Avoids the V1.0 SQL bug that trimmed integer trailing zeros (`10` -> `'1'`, `0` -> `''`).
 */
export function normalizeNumericCanonical(input: string): string {
  const cleaned = input.trim().replace(/\s+/g, "").replace(/,/g, ".");
  if (!cleaned) return "";
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$|^([+-]?)\.(\d+)$/.exec(cleaned);
  if (!match) {
    return cleaned.toLowerCase();
  }

  const sign = match[1] || match[4] || "";
  const intPartRaw = match[2] ?? "0";
  const fracPartRaw = match[3] ?? match[5] ?? "";

  const intPart = intPartRaw.replace(/^0+(?=\d)/, "") || "0";
  const fracPart = fracPartRaw.replace(/0+$/, "");

  if (intPart === "0" && fracPart === "") {
    return "0";
  }

  const normalizedSign = sign === "-" ? "-" : "";
  return fracPart.length > 0
    ? `${normalizedSign}${intPart}.${fracPart}`
    : `${normalizedSign}${intPart}`;
}

/**
 * Canonical short-answer normalizer aligned 1:1 with Migration 0005 `public.normalize_short_answer(p_input, p_mode)`.
 */
export function normalizeShortAnswerSqlCompatible(
  input: string,
  mode: AnswerMatchMode = "case_insensitive",
): string {
  const collapsed = input.normalize("NFC").trim().replace(/\s+/g, " ");

  if (mode === "exact") {
    return collapsed;
  }

  if (mode === "numeric") {
    return normalizeNumericCanonical(collapsed);
  }

  if (mode === "ignore_diacritics") {
    const stripped = stripDiacritics(collapsed.toLowerCase());
    return stripped
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  // case_insensitive: lowercased, trim leading/trailing punctuation, collapse spaces
  const lowered = collapsed
    .toLowerCase()
    .replace(/^[.,;:!?'"()[\]{}]+|[.,;:!?'"()[\]{}]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return lowered;
}

/**
 * Allow up to one edit per ten characters, counting adjacent swaps as one edit.
 */
function isWithinTypoTolerance(user: string, target: string): boolean {
  // Keep numbers and codes exact and bound the work for long pasted answers.
  if (!user || !target || /\p{N}/u.test(user) || /\p{N}/u.test(target)) return false;

  const userChars = Array.from(user);
  const targetChars = Array.from(target);
  const length = Math.max(userChars.length, targetChars.length);
  const maxEdits = Math.floor(length / 10);
  if (length > 256 || maxEdits === 0 || Math.abs(userChars.length - targetChars.length) > maxEdits) {
    return false;
  }

  let twoRowsBack: number[] = [];
  let previous = Array.from({ length: targetChars.length + 1 }, (_, i) => i);

  for (let row = 1; row <= userChars.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= targetChars.length; column += 1) {
      const substitution = userChars[row - 1] === targetChars[column - 1] ? 0 : 1;
      let distance = Math.min(
        previous[column] + 1,
        current[column - 1] + 1,
        previous[column - 1] + substitution,
      );
      if (
        row > 1 && column > 1 &&
        userChars[row - 1] === targetChars[column - 2] &&
        userChars[row - 2] === targetChars[column - 1]
      ) {
        distance = Math.min(distance, twoRowsBack[column - 2] + 1);
      }
      current.push(distance);
    }
    twoRowsBack = previous;
    previous = current;
  }

  return previous[targetChars.length] <= maxEdits;
}

/**
 * Deterministically grade a user's written answer against pre-defined accepted answers.
 */
export function gradeWriteAnswer(
  userInput: string,
  acceptedAnswers: readonly AcceptedWriteAnswer[],
  options: WriteGradeOptions = {},
): WriteGradeResult {
  const trimmedInput = userInput.trim();
  if (!trimmedInput || acceptedAnswers.length === 0) {
    return {
      isCorrect: false,
      matchedAnswer: null,
      normalizedUserAnswer: "",
    };
  }

  const strict = options.strict ?? false;
  const fallbackNormalized = normalizeWriteText(trimmedInput, {
    ignoreCase: !strict && (options.ignoreCase ?? true),
    collapseWhitespace: !strict && (options.collapseWhitespace ?? true),
    ignorePunctuation: !strict && (options.ignorePunctuation ?? true),
    ignoreDiacritics: !strict && (options.ignoreDiacritics ?? false),
  });

  let approximateMatch: WriteGradeResult | null = null;
  for (const accepted of acceptedAnswers) {
    const mode: AnswerMatchMode = accepted.match_mode ?? "case_insensitive";

    if (mode === "numeric") {
      const userNum = parseNumericStrict(trimmedInput);
      const targetNum = parseNumericStrict(accepted.answer_text);
      const userCanon = normalizeNumericCanonical(trimmedInput);
      const targetCanon = normalizeNumericCanonical(accepted.answer_text);
      if (
        (userNum !== null && targetNum !== null && userNum === targetNum) ||
        (userCanon.length > 0 && userCanon === targetCanon)
      ) {
        return {
          isCorrect: true,
          matchedAnswer: accepted.answer_text,
          normalizedUserAnswer: userCanon,
        };
      }
      continue;
    }

    if (strict || mode === "exact") {
      const normUser = trimmedInput.normalize("NFC");
      const normTarget = accepted.answer_text.trim().normalize("NFC");
      if (normUser === normTarget) {
        return {
          isCorrect: true,
          matchedAnswer: accepted.answer_text,
          normalizedUserAnswer: normUser,
        };
      }
      continue;
    }

    const normOpts: WriteNormalizationOptions = {
      ignoreCase: options.ignoreCase ?? true,
      collapseWhitespace: options.collapseWhitespace ?? true,
      ignorePunctuation: options.ignorePunctuation ?? true,
      ignoreDiacritics:
        mode === "ignore_diacritics" || (options.ignoreDiacritics ?? false),
    };

    const normUser = normalizeWriteText(trimmedInput, normOpts);
    const normTarget = normalizeWriteText(accepted.answer_text, normOpts);

    if (normUser.length > 0 && normUser === normTarget) {
      return {
        isCorrect: true,
        matchedAnswer: accepted.answer_text,
        normalizedUserAnswer: normUser,
      };
    }

    if (options.allowTypos && !approximateMatch && isWithinTypoTolerance(normUser, normTarget)) {
      approximateMatch = {
        isCorrect: true,
        isApproximate: true,
        matchedAnswer: accepted.answer_text,
        normalizedUserAnswer: normUser,
      };
    }
  }

  return approximateMatch ?? {
    isCorrect: false,
    matchedAnswer: null,
    normalizedUserAnswer: fallbackNormalized,
  };
}

/**
 * Determine whether expected answers represent long/open-ended definitions
 * where offering explicit self-assessment ("Tôi trả lời đúng" / "Cần ôn lại") is helpful.
 */
export function isLongOpenAnswer(expectedAnswers: readonly string[]): boolean {
  if (expectedAnswers.length === 0) return false;
  return expectedAnswers.every((answer) => {
    const trimmed = answer.trim();
    if (trimmed.includes("\n")) return true;
    if (trimmed.length >= 80) return true;
    const words = trimmed.split(/\s+/).filter(Boolean);
    return words.length >= 12;
  });
}

/**
 * The front of a two-sided text flashcard becomes the answer when shown back-first.
 */
export function getReversedWriteAnswer(
  question: Pick<Question, "question_type" | "prompt" | "back_text">,
): AcceptedWriteAnswer | null {
  if (question.question_type !== "flashcard" || !question.back_text?.trim()) return null;
  const term = question.prompt.trim();
  return term ? { answer_text: term, match_mode: "case_insensitive" } : null;
}

/**
 * Extract deterministic accepted answers for Write mode from any Question type
 * (short_answer accepted_answers, flashcard back_text, or MC correct options).
 */
export function getExpectedWriteAnswers(
  question: Pick<
    Question,
    "question_type" | "back_text" | "accepted_answers" | "options"
  >,
): AcceptedWriteAnswer[] {
  if (question.accepted_answers && question.accepted_answers.length > 0) {
    return question.accepted_answers.map((a) => ({
      answer_text: a.answer_text,
      normalized_answer: a.normalized_answer,
      match_mode: a.match_mode,
    }));
  }

  if (question.back_text && question.back_text.trim().length > 0) {
    return [
      {
        answer_text: question.back_text.trim(),
        match_mode: "case_insensitive",
      },
    ];
  }

  const correctOpts = (question.options ?? []).filter((o) => o.is_correct);
  if (correctOpts.length > 0) {
    return correctOpts.map((o) => ({
      answer_text: o.content.trim(),
      match_mode: "case_insensitive",
    }));
  }

  return [];
}
