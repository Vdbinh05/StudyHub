import * as React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LandingThemeMenu } from "@/components/layout/landing-locale-shell";

const { setTheme } = vi.hoisted(() => ({ setTheme: vi.fn() }));

vi.mock("next-themes", () => ({
  useTheme: () => ({ theme: "dark", resolvedTheme: "dark", setTheme }),
}));

vi.mock("@/lib/i18n", () => ({
  useI18n: () => ({
    locale: "en",
    t: (key: string) => ({
      "settings.themeLight": "Light",
      "settings.themeDark": "Dark",
      "settings.themeSystem": "System",
    })[key] ?? key,
  }),
}));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("Public theme menu keyboard navigation", () => {
  it("moves Enter focus to the checked theme, supports menu keys and returns focus on Escape", async () => {
    const user = userEvent.setup();
    render(<LandingThemeMenu />);
    const trigger = screen.getByRole("button", { name: "Switch color theme" });
    trigger.focus();
    await user.keyboard("{Enter}");

    expect(screen.getByRole("menuitemradio", { name: "Dark" })).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitemradio", { name: "System" })).toHaveFocus();
    await user.keyboard("{Home}");
    expect(screen.getByRole("menuitemradio", { name: "Light" })).toHaveFocus();
    await user.keyboard("{End}");
    expect(screen.getByRole("menuitemradio", { name: "System" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("applies the keyboard-selected theme and restores trigger focus", async () => {
    const user = userEvent.setup();
    render(<LandingThemeMenu />);
    const trigger = screen.getByRole("button", { name: "Switch color theme" });
    trigger.focus();
    await user.keyboard("{Enter}{Home}{Enter}");
    expect(setTheme).toHaveBeenCalledWith("light");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
});
