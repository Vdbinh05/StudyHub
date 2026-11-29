import * as React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { ConfidenceSelector } from "@/components/learning/ConfidenceSelector";
import { I18nProvider } from "@/lib/i18n";
import type { ConfidenceLevel } from "@/types/domain";

afterEach(cleanup);

function Example(): React.JSX.Element {
  const [value, setValue] = React.useState<ConfidenceLevel | null>(null);
  return (
    <I18nProvider defaultLocale="en">
      <ConfidenceSelector value={value} onChange={setValue} keyboardMode="letters" />
    </I18nProvider>
  );
}

describe("optional confidence controls", () => {
  it("exposes native toggle buttons and allows keyboard selection and clearing", async () => {
    const user = userEvent.setup();
    render(<Example />);
    const group = screen.getByRole("group", { name: "Select confidence level" });
    expect(group).toBeVisible();
    const certain = screen.getByRole("button", { name: /certain/i });
    expect(certain).toHaveAttribute("aria-pressed", "false");
    await user.tab();
    expect(certain).toHaveFocus();
    await user.keyboard(" ");
    expect(certain).toHaveAttribute("aria-pressed", "true");
    await user.keyboard("{Enter}");
    expect(certain).toHaveAttribute("aria-pressed", "false");
  });

  it("preserves confidence shortcuts while ignoring IME composition", () => {
    render(<Example />);
    const certain = screen.getByRole("button", { name: /certain/i });
    fireEvent.keyDown(window, { key: "c", isComposing: true });
    expect(certain).toHaveAttribute("aria-pressed", "false");
    fireEvent.keyDown(window, { key: "c" });
    expect(certain).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(window, { key: "c" });
    expect(certain).toHaveAttribute("aria-pressed", "false");
  });
});
