import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/lib/i18n";
import { LibraryView } from "@/components/library/library-view";

const { replace, apiFetch } = vi.hoisted(() => ({
  replace: vi.fn(),
  apiFetch: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

vi.mock("@/lib/ui/use-intent-prefetch", () => ({
  useIntentPrefetch: () => vi.fn(),
}));

vi.mock("@/components/layout/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/layout/api-client")>()),
  isSupabaseConfiguredClient: () => true,
  apiFetch,
}));

function renderLibrary(): ReturnType<typeof render> {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <I18nProvider defaultLocale="en">
        <LibraryView />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe("Library local interactions", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState(null, "", "/library");
    replace.mockReset();
    apiFetch.mockReset();
    apiFetch.mockImplementation(async (url: string) => ({
      data: url.startsWith("/api/sets?")
        ? [{
            id: "study-set-1",
            title: "Anatomy revision",
            set_type: "flashcards",
            visibility: "private",
            question_count: 12,
            updated_at: "2026-11-29T00:00:00Z",
          }]
        : [],
      meta: { total: 1 },
    }));
    Element.prototype.scrollIntoView = vi.fn();
    Element.prototype.hasPointerCapture = vi.fn(() => false);
    Element.prototype.setPointerCapture = vi.fn();
    Element.prototype.releasePointerCapture = vi.fn();
  });

  afterEach(cleanup);

  it("updates the type filter immediately without an RSC navigation, preserving other URL state", async () => {
    window.history.replaceState(null, "", "/library?action=test&search=anatomy#sets-heading");
    renderLibrary();
    const filter = screen.getByRole("group", { name: "Filter" });
    const flashcards = within(filter).getByRole("radio", { name: "Flashcards" });
    fireEvent.click(flashcards);

    expect(flashcards).toBeChecked();
    expect(window.location.search).toContain("type=flashcards");
    expect(window.location.search).toContain("action=test");
    expect(window.location.search).toContain("search=anatomy");
    expect(window.location.hash).toBe("#sets-heading");
    expect(replace).not.toHaveBeenCalled();
  });

  it("dismisses the folder dialog without a server navigation or loss of filter/hash state", async () => {
    window.history.replaceState(null, "", "/library?create=folder&type=flashcards#sets-heading");
    renderLibrary();
    const dialog = await screen.findByRole("dialog");
    fireEvent.keyDown(dialog, { key: "Escape" });

    expect(new URLSearchParams(window.location.search).has("create")).toBe(false);
    expect(window.location.search).toContain("type=flashcards");
    expect(window.location.hash).toBe("#sets-heading");
    expect(replace).not.toHaveBeenCalled();
  });

  it("shows a named direct study action for a flashcard set alongside Open", async () => {
    renderLibrary();
    const study = await screen.findByRole("link", { name: "Study Anatomy revision" });
    expect(study).toHaveAttribute("href", "/sets/study-set-1/flashcards");
    expect(study).toHaveTextContent("Study");
    await waitFor(() => expect(screen.getByRole("link", { name: "Open" })).toHaveAttribute("href", "/sets/study-set-1"));
  });

  it("includes the visible Vietnamese Study label in its accessible name", async () => {
    localStorage.setItem("studyhub-locale", "vi");
    renderLibrary();
    const study = await screen.findByRole("link", { name: /Học ngay.*Anatomy revision/ });
    expect(study).toHaveTextContent("Học ngay");
  });
});
