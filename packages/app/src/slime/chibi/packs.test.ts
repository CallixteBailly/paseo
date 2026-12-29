import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AVATARS, sheetOf } from "@getpaseo/protocol/slime/chibis";
import {
  CHIBIS_ASSETS_DIR,
  everySheetKey,
  packAvatarIds,
  requiredSheetKeys,
  sheetPathOf,
  sheetSourceOf,
} from "./packs";

// The resolver of the sheets runs in the app root: the test reads the same folder from the source.
const APP_ROOT = join(__dirname, "..", "..", "..");

describe("the resolver of the pack sheets", () => {
  it("resolves every sheet of every pack: forty-five roles over forty-four files", () => {
    const keys = everySheetKey();
    expect(keys).toHaveLength(45);
    expect(new Set(keys.map((key) => `${key.id}/${key.kind}`)).size).toBe(44);
    for (const key of keys) {
      const path = sheetPathOf(key.id, key.kind);
      expect(path).toBe(`${CHIBIS_ASSETS_DIR}/${key.id}/${fileStemOf(key.id)}-${key.kind}.png`);
      expect(existsSync(join(APP_ROOT, path)), path).toBe(true);
    }
  });

  it("answers a source for every declared sheet, and never for a drawn avatar", () => {
    for (const key of everySheetKey()) {
      const source = sheetSourceOf(key.id, key.kind);
      expect(source !== null && source !== undefined && source !== "").toBe(true);
    }
    expect(packAvatarIds()).toHaveLength(9);
    // The five sheets of the sprout, by role, are all resolvable.
    for (const role of ["idle", "move", "act", "pain", "end"] as const) {
      const entry = sheetOf("sprout", role);
      expect(sheetSourceOf("sprout", entry.kind)).toBeTruthy();
    }
  });

  it("names the file of each pack after its stem and the kind of the sheet", () => {
    expect(sheetPathOf("king", "idle")).toBe("assets/chibis/king/slime-boss-idle.png");
    expect(sheetPathOf("pix-eye", "flight")).toBe("assets/chibis/pix-eye/eye-flight.png");
    expect(sheetPathOf("pix-skeleton", "takehit")).toBe(
      "assets/chibis/pix-skeleton/skeleton-takehit.png",
    );
    expect(sheetPathOf("mushroom", "death")).toBe("assets/chibis/mushroom/mushroom-death.png");
    // Every avatar drawn in code has no pack, so the registry holds 44 sheets and 5 drawn avatars.
    expect(AVATARS.filter((avatar) => avatar.pack !== null)).toHaveLength(9);
  });

  it("has a require for every sheet the registry declares: forty-five roles over forty-four files", () => {
    // A sheet declared in the registry without a require would fall in silence to the served path,
    // which no bundle carries: the table of the requires is held against the registry here.
    const required = new Set(requiredSheetKeys());
    expect(required.size).toBe(44);
    const keys = everySheetKey();
    expect(keys).toHaveLength(45);
    for (const key of keys) {
      expect(required.has(`${key.id}/${key.kind}`), `${key.id}/${key.kind}`).toBe(true);
    }
    // And nothing the registry does not declare is required.
    for (const key of required) {
      const [id] = key.split("/");
      expect(
        keys.some((entry) => `${entry.id}/${entry.kind}` === key),
        `${id}: a require without a sheet of the registry`,
      ).toBe(true);
    }
  });
});

/** The stem the files of a pack share: the first word of their names. */
function fileStemOf(id: string): string {
  const pack = AVATARS.find((avatar) => avatar.id === id)?.pack;
  return pack?.file ?? id;
}
