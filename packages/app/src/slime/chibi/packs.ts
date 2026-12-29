import { AVATARS, packOf, type PackAvatarId } from "@getpaseo/protocol/slime/chibis";

/**
 * What a sheet of a pack is loaded from. Under the bundler of the app a static `require` of the
 * PNG gives an asset number on native and an address on web; where no bundler loads assets (the
 * tests, a plain browser), the folder of the app serves the same files by their path.
 */
export type SheetSource = number | { readonly uri: string } | string;

/** The assets folder of the app that carries the nine packs. */
export const CHIBIS_ASSETS_DIR = "assets/chibis";

/** The path of the file of one sheet, from the root of the app: `<dir>/<id>/<file>-<kind>.png`. */
export function sheetPathOf(id: PackAvatarId, kind: string): string {
  const pack = packOf(id);
  if (pack === null) throw new Error(`avatar ${id} has no pack`);
  return `${CHIBIS_ASSETS_DIR}/${id}/${pack.file}-${kind}.png`;
}

/* eslint-disable @typescript-eslint/no-require-imports, import/no-unassigned-import */
// One static require per sheet of the nine packs, as the favicon hook requires its PNGs: the
// bundler reads these literals and hands back an asset. Each pair names the sheet `<id>/<kind>`
// and holds a thunk with the literal require, so the table of the requires is readable without
// running them. Built on the first call, so that a place with no bundler never runs the thunks.
const METRO_SHEET_FACTORIES: ReadonlyArray<readonly [string, () => SheetSource]> = [
  ["sprout/idle", () => require("../../../assets/chibis/sprout/slime-idle.png")],
  ["sprout/walk", () => require("../../../assets/chibis/sprout/slime-walk.png")],
  ["sprout/attack", () => require("../../../assets/chibis/sprout/slime-attack.png")],
  ["sprout/hurt", () => require("../../../assets/chibis/sprout/slime-hurt.png")],
  ["sprout/death", () => require("../../../assets/chibis/sprout/slime-death.png")],
  ["mushroom/idle", () => require("../../../assets/chibis/mushroom/mushroom-idle.png")],
  ["mushroom/walk", () => require("../../../assets/chibis/mushroom/mushroom-walk.png")],
  ["mushroom/attack", () => require("../../../assets/chibis/mushroom/mushroom-attack.png")],
  ["mushroom/hurt", () => require("../../../assets/chibis/mushroom/mushroom-hurt.png")],
  ["mushroom/death", () => require("../../../assets/chibis/mushroom/mushroom-death.png")],
  ["king/idle", () => require("../../../assets/chibis/king/slime-boss-idle.png")],
  ["king/hop", () => require("../../../assets/chibis/king/slime-boss-hop.png")],
  ["king/split", () => require("../../../assets/chibis/king/slime-boss-split.png")],
  ["king/slam", () => require("../../../assets/chibis/king/slime-boss-slam.png")],
  ["king/death", () => require("../../../assets/chibis/king/slime-boss-death.png")],
  ["mech/idle", () => require("../../../assets/chibis/mech/mech-bot-idle.png")],
  ["mech/march", () => require("../../../assets/chibis/mech/mech-bot-march.png")],
  ["mech/laser", () => require("../../../assets/chibis/mech/mech-bot-laser.png")],
  ["mech/overheat", () => require("../../../assets/chibis/mech/mech-bot-overheat.png")],
  ["mech/shutdown", () => require("../../../assets/chibis/mech/mech-bot-shutdown.png")],
  ["golem/idle", () => require("../../../assets/chibis/golem/golem-idle.png")],
  ["golem/walk", () => require("../../../assets/chibis/golem/golem-walk.png")],
  ["golem/attack", () => require("../../../assets/chibis/golem/golem-attack.png")],
  ["golem/hurt", () => require("../../../assets/chibis/golem/golem-hurt.png")],
  ["golem/death", () => require("../../../assets/chibis/golem/golem-death.png")],
  ["pix-goblin/idle", () => require("../../../assets/chibis/pix-goblin/goblin-idle.png")],
  ["pix-goblin/run", () => require("../../../assets/chibis/pix-goblin/goblin-run.png")],
  ["pix-goblin/attack", () => require("../../../assets/chibis/pix-goblin/goblin-attack.png")],
  ["pix-goblin/takehit", () => require("../../../assets/chibis/pix-goblin/goblin-takehit.png")],
  ["pix-goblin/death", () => require("../../../assets/chibis/pix-goblin/goblin-death.png")],
  ["pix-mushroom/idle", () => require("../../../assets/chibis/pix-mushroom/mushroom-idle.png")],
  ["pix-mushroom/run", () => require("../../../assets/chibis/pix-mushroom/mushroom-run.png")],
  ["pix-mushroom/attack", () => require("../../../assets/chibis/pix-mushroom/mushroom-attack.png")],
  [
    "pix-mushroom/takehit",
    () => require("../../../assets/chibis/pix-mushroom/mushroom-takehit.png"),
  ],
  ["pix-mushroom/death", () => require("../../../assets/chibis/pix-mushroom/mushroom-death.png")],
  ["pix-eye/flight", () => require("../../../assets/chibis/pix-eye/eye-flight.png")],
  ["pix-eye/attack", () => require("../../../assets/chibis/pix-eye/eye-attack.png")],
  ["pix-eye/takehit", () => require("../../../assets/chibis/pix-eye/eye-takehit.png")],
  ["pix-eye/death", () => require("../../../assets/chibis/pix-eye/eye-death.png")],
  ["pix-skeleton/idle", () => require("../../../assets/chibis/pix-skeleton/skeleton-idle.png")],
  ["pix-skeleton/walk", () => require("../../../assets/chibis/pix-skeleton/skeleton-walk.png")],
  ["pix-skeleton/attack", () => require("../../../assets/chibis/pix-skeleton/skeleton-attack.png")],
  [
    "pix-skeleton/takehit",
    () => require("../../../assets/chibis/pix-skeleton/skeleton-takehit.png"),
  ],
  ["pix-skeleton/death", () => require("../../../assets/chibis/pix-skeleton/skeleton-death.png")],
];

let METRO_SHEETS: Record<string, SheetSource> | null = null;
let METRO_FAILED = false;

function metroSheets(): Record<string, SheetSource> | null {
  if (METRO_SHEETS !== null) return METRO_SHEETS;
  if (METRO_FAILED || typeof require !== "function") return null;
  try {
    const sheets: Record<string, SheetSource> = {};
    for (const [key, load] of METRO_SHEET_FACTORIES) {
      sheets[key] = load();
    }
    METRO_SHEETS = sheets;
  } catch {
    // A runner that has a require but loads no assets: the path table answers instead.
    METRO_FAILED = true;
    return null;
  }
  return METRO_SHEETS;
}
/* eslint-enable @typescript-eslint/no-require-imports */

/** The pairs `<id>/<kind>` the table of the requires names: every sheet a bundler loads, named
 * without running the requires. A sheet the registry declares but this table misses would fall in
 * silence to the served path, so the test of the resolver holds the two against each other. */
export function requiredSheetKeys(): readonly string[] {
  return METRO_SHEET_FACTORIES.map(([key]) => key);
}

/** What an avatar drawn from images loads the file of one sheet from. */
export function sheetSourceOf(id: PackAvatarId, kind: string): SheetSource {
  const metro = metroSheets();
  const loaded = metro?.[`${id}/${kind}`];
  if (loaded !== undefined) return loaded;
  return `/${sheetPathOf(id, kind)}`;
}

/** The ids of the avatars drawn from images, in the order of the registry. */
export function packAvatarIds(): readonly PackAvatarId[] {
  return AVATARS.flatMap((avatar) => (avatar.pack === null ? [] : [avatar.id as PackAvatarId]));
}

/** Every sheet of the packs, as the pairs the resolver answers: the avatar id and the kind. */
export function everySheetKey(): ReadonlyArray<{
  readonly id: PackAvatarId;
  readonly kind: string;
}> {
  const keys: { id: PackAvatarId; kind: string }[] = [];
  for (const avatar of AVATARS) {
    if (avatar.pack === null) continue;
    for (const entry of avatar.pack.sheets) {
      keys.push({ id: avatar.id as PackAvatarId, kind: entry.kind });
    }
  }
  return keys;
}
