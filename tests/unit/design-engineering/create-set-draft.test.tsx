import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/lib/i18n";
import { CreateSetForm } from "@/components/library/create-set-form";

const { push, api } = vi.hoisted(() => ({ push: vi.fn(), api: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/layout/api-client", async (original) => ({
  ...(await original<typeof import("@/components/layout/api-client")>()),
  isSupabaseConfiguredClient: () => true,
  apiFetch: api,
}));

function renderForm(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><I18nProvider><CreateSetForm /></I18nProvider></QueryClientProvider>);
}

describe("set creation draft protection", () => {
  beforeEach(() => {
    localStorage.clear();
    history.replaceState(null, "", "/sets/new");
    push.mockReset();
    api.mockImplementation(async (url: string) => ({ data: url === "/api/folders" ? [] : { id: "new-set" } }));
  });
  afterEach(cleanup);

  it("keeps typed input when a learner cancels leaving and exposes optional exam defaults", async () => {
    renderForm();
    fireEvent.change(screen.getByLabelText(/Tên học phần/), { target: { value: "Sinh học" } });
    fireEvent.click(screen.getByRole("link", { name: "Thư viện học phần" }));
    await screen.findByRole("alertdialog");
    fireEvent.click(screen.getByRole("button", { name: "Tiếp tục chỉnh sửa" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(screen.getByLabelText(/Tên học phần/)).toHaveValue("Sinh học");
    expect(push).not.toHaveBeenCalled();
    expect(screen.getByText("Cài đặt thi mặc định").closest("details")).not.toHaveAttribute("open");
  });

  it("creates the real set and navigates without an unsaved-work prompt", async () => {
    renderForm();
    fireEvent.change(screen.getByLabelText(/Tên học phần/), { target: { value: "Sinh học" } });
    fireEvent.click(screen.getByRole("button", { name: /Tạo & Chỉnh sửa thủ công/ }));
    await waitFor(() => expect(push).toHaveBeenCalledExactlyOnceWith("/sets/new-set/edit"));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);
  });
});
