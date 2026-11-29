import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const css = fs.readFileSync(path.resolve("src/app/globals.css"), "utf8");

function luminance(hex: string): number {
  const components = hex.match(/[\da-f]{2}/gi)!.map((part) => {
    const channel = parseInt(part, 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return components[0] * 0.2126 + components[1] * 0.7152 + components[2] * 0.0722;
}

function contrast(foreground: string, background: string): number {
  const values = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

const inheritedTokens = Object.fromEntries(
  [...css.slice(css.indexOf(":root {"), css.indexOf(":root.light")).matchAll(/--([\w-]+):\s*(#[\da-f]{6})/gi)]
    .map((match) => [match[1], match[2]]),
);

for (const [theme, block] of [
  ["light", css.slice(css.indexOf(":root {"), css.indexOf(":root.light"))],
  ["dark", css.slice(css.indexOf(".dark,"), css.indexOf("@theme inline"))],
] as const) {
  const tokens = { ...inheritedTokens, ...Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[\da-f]{6})/gi)].map((m) => [m[1], m[2]])) };
  describe(`${theme} semantic token contrast`, () => {
    for (const [foreground, background] of [
      ["foreground", "background"], ["card-foreground", "card"],
      ["muted-foreground", "background"], ["muted-foreground", "card"],
      ["muted-foreground", "muted"], ["secondary-foreground", "secondary"],
      ["primary-foreground", "primary"], ["primary-foreground", "primary-hover"],
      ["primary", "card"], ["accent-foreground", "accent"],
      ["sidebar-foreground", "sidebar"], ["sidebar-primary", "sidebar"],
      ["sidebar-primary-foreground", "sidebar-primary"],
      ["sidebar-accent-foreground", "sidebar-accent"],
      ["cover-foreground", "cover-background"], ["cover-muted", "cover-background"],
      ["cover-foreground", "brand-blue"], ["cover-muted", "brand-blue"],
      ["success-foreground", "success"], ["success-subtle-foreground", "success-subtle"],
      ["warning-foreground", "warning"], ["warning-subtle-foreground", "warning-subtle"],
      ["destructive-foreground", "destructive"], ["destructive-subtle-foreground", "destructive-subtle"],
    ]) {
      it(`${foreground} on ${background} meets AA for normal text`, () => {
        expect(contrast(tokens[foreground], tokens[background])).toBeGreaterThanOrEqual(4.5);
      });
    }
    for (const boundary of ["input", "ring"]) {
      it(`${boundary} is distinguishable on the form surface`, () => {
        expect(contrast(tokens[boundary], tokens.card)).toBeGreaterThanOrEqual(3);
      });
    }
  });
}
