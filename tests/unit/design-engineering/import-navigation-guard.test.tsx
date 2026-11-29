import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/lib/i18n";
import { ImportWizard } from "@/components/import/ImportWizard";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn(), prefetch: vi.fn() }),
}));

function renderImport(): ReturnType<typeof render> {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <I18nProvider defaultLocale="vi">
        <ImportWizard studySetId="set-1" studySetTitle="Sinh học" />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

function enterDraft(): void {
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Dán văn bản" }), { button: 0, ctrlKey: false });
  fireEvent.change(screen.getByLabelText(/Dán nội dung câu hỏi/i), {
    target: { value: "Câu 1: Nội dung đang soạn" },
  });
}

function unloadIsBlocked(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("Import unsaved-work navigation", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState(null, "", "/sets/set-1/import");
    push.mockReset();
  });
  afterEach(cleanup);

  it("prompts before leaving a text draft, defaults to Cancel, and restores focus on Escape", async () => {
    renderImport();
    enterDraft();
    const link = screen.getByRole("link", { name: "Sinh học" });
    link.focus();
    fireEvent.click(link);

    const dialog = await screen.findByRole("alertdialog");
    expect(push).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Tiếp tục chỉnh sửa" })).toHaveFocus();
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(screen.getByLabelText(/Dán nội dung câu hỏi/i)).toHaveValue("Câu 1: Nội dung đang soạn");
    await waitFor(() => expect(link).toHaveFocus());
  });

  it("navigates once to the requested destination only after confirming draft loss", async () => {
    renderImport();
    enterDraft();
    fireEvent.click(screen.getByRole("link", { name: "Sinh học" }));
    await screen.findByRole("alertdialog");
    fireEvent.click(screen.getByRole("button", { name: "Rời trang" }));
    expect(push).toHaveBeenCalledExactlyOnceWith("/sets/set-1");
  });

  it("warns on refresh/close only while the text draft is nonempty", () => {
    renderImport();
    expect(unloadIsBlocked()).toBe(false);
    enterDraft();
    expect(unloadIsBlocked()).toBe(true);
    fireEvent.change(screen.getByLabelText(/Dán nội dung câu hỏi/i), { target: { value: "" } });
    expect(unloadIsBlocked()).toBe(false);
  });
});
