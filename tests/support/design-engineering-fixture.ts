import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { expect, type APIRequestContext, type Page } from "@playwright/test";

interface Envelope<T> { data: T }

export interface DesignFixture {
  userId: string;
  email: string;
  password: string;
  choiceSetId: string;
  flashcardSetId: string;
  folderId: string;
  signIn: (page: Page) => Promise<void>;
  seed: (request: APIRequestContext) => Promise<void>;
  cleanup: () => Promise<void>;
}

/** Dedicated, disposable account only. Never lists or mutates existing users. */
export async function createDesignFixture(): Promise<DesignFixture> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const secret = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !secret) throw new Error("Disposable browser QA requires server-side Supabase configuration.");
  const admin: SupabaseClient = createClient(url, secret, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const token = randomUUID();
  const email = `design-qa-${token}@studyhub.local`;
  const password = `ShQA!${randomUUID()}a9`;
  const created = await admin.auth.admin.createUser({
    email, password, email_confirm: true,
    user_metadata: { display_name: "Minh An", studyhub_design_qa: token },
  });
  if (created.error || !created.data.user) throw new Error("Could not create the disposable browser QA account.");
  const userId = created.data.user.id;

  async function post<T>(request: APIRequestContext, path: string, data: unknown): Promise<T> {
    const response = await request.post(path, { data });
    expect(response.ok(), `Fixture request failed (${response.status()}): ${path}`).toBeTruthy();
    return ((await response.json()) as Envelope<T>).data;
  }

  const fixture: DesignFixture = {
    userId, email, password, choiceSetId: "", flashcardSetId: "", folderId: "",
    signIn: async (page) => {
      await page.goto("/login");
      await page.locator("#login-email").fill(email);
      await page.locator("#login-password").fill(password);
      await page.getByRole("button", { name: /^đăng nhập$|^sign in$/i }).click();
      await page.waitForURL("**/dashboard", { timeout: 40_000 });
      // App Router may retain an inactive tree during a transition; assert the
      // single main landmark exposed to users rather than matching hidden DOM.
      await expect(page.getByRole("main")).toHaveCount(1);
      await page.getByRole("main").waitFor();
    },
    seed: async (request) => {
      const folder = await post<{ id: string }>(request, "/api/folders", {
        name: "Học kỳ mùa thu", color: "indigo",
      });
      fixture.folderId = folder.id;
      const choice = await post<{ id: string }>(request, "/api/sets", {
        title: "Sinh học tế bào — Ôn tập chương 1", subject: "Sinh học",
        description: "Cấu trúc tế bào, màng sinh chất và chuyển hóa năng lượng.",
        folder_id: folder.id, set_type: "multiple_choice",
      });
      fixture.choiceSetId = choice.id;
      await post(request, `/api/sets/${choice.id}/questions/bulk`, {
        questions: [
          ["Bào quan nào cung cấp phần lớn ATP cho tế bào?", "Ti thể", "Ribosome", "Bộ máy Golgi", "Lysosome"],
          ["Thành phần chính của màng sinh chất là gì?", "Phospholipid và protein", "Cellulose", "Tinh bột", "DNA"],
          ["Ribosome đảm nhận chức năng nào?", "Tổng hợp protein", "Lưu trữ lipid", "Phân giải glucose", "Vận chuyển oxy"],
          ["Vật chất di truyền chủ yếu của tế bào là gì?", "DNA", "Lipid", "Glucose", "Nước"],
          ["Lục lạp tham gia quá trình nào?", "Quang hợp", "Hô hấp kị khí", "Tiêu hóa", "Bài tiết"],
          ["Nước đi qua màng bán thấm theo cơ chế nào?", "Thẩm thấu", "Thực bào", "Xuất bào", "Phiên mã"],
          ["Đơn phân cấu tạo nên protein là gì?", "Amino acid", "Nucleotide", "Glucose", "Glycerol"],
          ["Quá trình tạo ra hai tế bào con giống nhau được gọi là gì?", "Nguyên phân", "Giảm phân", "Dịch mã", "Lên men"],
        ].map(([prompt, ...options], position) => ({
          question_type: "single_choice", prompt, position,
          chapter: position < 4 ? "Cấu trúc tế bào" : "Hoạt động tế bào",
          explanation: `Đáp án: ${options[0]}.`,
          options: options.map((content, index) => ({ label: String.fromCharCode(65 + index), content, is_correct: index === 0 })),
        })),
      });
      const cards = await post<{ id: string }>(request, "/api/sets", {
        title: "English vocabulary — Everyday learning", subject: "Tiếng Anh",
        folder_id: folder.id, set_type: "flashcards",
      });
      fixture.flashcardSetId = cards.id;
      await post(request, `/api/sets/${cards.id}/questions/bulk`, {
        questions: [
          ["Review", "Ôn tập"], ["Recall", "Nhớ lại"], ["Practice", "Luyện tập"],
          ["Understand", "Hiểu"], ["Explain", "Giải thích"], ["Compare", "So sánh"],
        ].map(([prompt, back_text], position) => ({ question_type: "flashcard", prompt, back_text, position })),
      });
    },
    cleanup: async () => {
      // Validate the exact UUID and unique fixture marker before destructive cleanup.
      const existing = await admin.auth.admin.getUserById(userId);
      if (existing.error) throw new Error("Could not verify disposable QA account cleanup.");
      if (existing.data.user?.email !== email || existing.data.user.user_metadata.studyhub_design_qa !== token) {
        throw new Error("Refused cleanup: disposable account identity did not match.");
      }
      const deleted = await admin.auth.admin.deleteUser(userId);
      if (deleted.error) throw new Error("Disposable QA account cleanup failed.");
    },
  };
  return fixture;
}
