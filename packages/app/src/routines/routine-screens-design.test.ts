import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The design rules of the owner, verified statically on the two screens this plan added: the
 * source itself is the evidence, since every rule names a thing the source either contains or
 * does not.
 */

const appRoot = join(__dirname, "..", "..");
const SCREENS = [
  join(appRoot, "src/screens/projects/project-configuration-screen.tsx"),
  join(appRoot, "src/screens/routines/routine-page-screen.tsx"),
] as const;

function sourceOf(path: string): string {
  return readFileSync(path, "utf8");
}

describe("the design rules on the two screens", () => {
  it("imports no lucide icon directly", () => {
    for (const path of SCREENS) {
      expect(sourceOf(path).includes("lucide-react-native")).toBe(false);
    }
  });

  it("carries no em dash in code or strings", () => {
    for (const path of SCREENS) {
      expect(sourceOf(path).includes("\u2014")).toBe(false);
    }
  });

  it("carries no emoji in any string", () => {
    // Any code point outside the text planes and the common punctuation is refused; the screens
    // hold only words, so even one emoji code point fails.
    const emoji = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}]/u;
    for (const path of SCREENS) {
      expect(emoji.test(sourceOf(path))).toBe(false);
    }
  });

  it("reveals nothing through the hover alone", () => {
    for (const path of SCREENS) {
      const source = sourceOf(path);
      expect(source.includes("onHoverIn")).toBe(false);
      expect(source.includes("onHoverOut")).toBe(false);
      expect(source.includes("revealsWithoutHover")).toBe(false);
    }
  });

  it("keeps every animation at 200 ms or less", () => {
    for (const path of SCREENS) {
      const source = sourceOf(path);
      const durations = [...source.matchAll(/duration:\s*(\d+)/g)].map((match) => Number(match[1]));
      const tooLong = durations.filter((ms) => ms > 200);
      expect(tooLong).toEqual([]);
    }
  });
});
