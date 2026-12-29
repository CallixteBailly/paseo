import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  SLIME_TALK_EVENT,
  createSlimeTalkShortcut,
  slimeTalkAcceleratorOf,
  type SlimeGlobalShortcut,
} from "./slime-talk-shortcut";

const preloadPath = join(dirname(fileURLToPath(import.meta.url)), "../preload.ts");

/** A `globalShortcut` that records, and can answer false the way a taken combination does. */
function fakeGlobalShortcut(answersFalse: boolean = false): {
  shortcut: SlimeGlobalShortcut;
  registered: string[];
  unregistered: string[];
  /** Fires the callback of the last registration, as the combination being pressed would. */
  fire(): void;
} {
  const registered: string[] = [];
  const unregistered: string[] = [];
  let callback: (() => void) | null = null;
  return {
    shortcut: {
      register(accelerator, registeredCallback) {
        registered.push(accelerator);
        callback = registeredCallback;
        return !answersFalse;
      },
      unregister(accelerator) {
        unregistered.push(accelerator);
        callback = null;
      },
    },
    registered,
    unregistered,
    fire: () => callback?.(),
  };
}

describe("the accelerator of the talk, per platform", () => {
  it("is Alt+Space on macOS, and Ctrl+Shift+Space elsewhere", () => {
    expect(slimeTalkAcceleratorOf("darwin")).toBe("Alt+Space");
    expect(slimeTalkAcceleratorOf("win32")).toBe("Ctrl+Shift+Space");
    expect(slimeTalkAcceleratorOf("linux")).toBe("Ctrl+Shift+Space");
  });

  it("registers and releases the combination of the platform it was built for", () => {
    for (const [platform, accelerator] of [
      ["darwin", "Alt+Space"],
      ["win32", "Ctrl+Shift+Space"],
    ] as const) {
      const fake = fakeGlobalShortcut();
      const shortcut = createSlimeTalkShortcut({
        globalShortcut: fake.shortcut,
        accelerator,
        sendTalkToggle: () => {},
      });
      shortcut.companionVisibilityChanged(true);
      expect(fake.registered).toEqual([accelerator]);
      shortcut.companionVisibilityChanged(false);
      expect(fake.unregistered).toEqual([accelerator]);
      // The accelerator of the module and the combination of the platform agree.
      expect(slimeTalkAcceleratorOf(platform)).toBe(accelerator);
    }
  });

  it("the wording of the preload names the same key as the accelerator of the module", async () => {
    const source = readFileSync(preloadPath, "utf8");
    const match = /talkShortcut:\s*process\.platform === "darwin" \? "([^"]+)" : "([^"]+)"/.exec(
      source,
    );
    expect(
      match,
      "the talkShortcut wording of preload.ts is not in the shape the test ties",
    ).not.toBeNull();
    const [darwinWording, otherWording] = [match![1], match![2]];
    // The Apple keyboard prints Option where the accelerator says Alt: the same key.
    expect(darwinWording).toBe(slimeTalkAcceleratorOf("darwin").replace("Alt+", "Option+"));
    expect(otherWording).toBe(slimeTalkAcceleratorOf("win32"));
    expect(otherWording).toBe(slimeTalkAcceleratorOf("linux"));
  });
});

describe("the talk shortcut of the machine", () => {
  it("registers while the companion is shown, and the combination fires the toggle", () => {
    const fake = fakeGlobalShortcut();
    let toggles = 0;
    const shortcut = createSlimeTalkShortcut({
      globalShortcut: fake.shortcut,
      accelerator: slimeTalkAcceleratorOf("darwin"),
      sendTalkToggle: () => {
        toggles += 1;
      },
    });
    shortcut.companionVisibilityChanged(true);
    expect(fake.registered).toEqual(["Alt+Space"]);
    expect(shortcut.isRegistered()).toBe(true);

    // The combination is pressed somewhere on the machine: the toggle goes to the renderer.
    fake.fire();
    expect(toggles).toBe(1);

    shortcut.release();
    expect(fake.unregistered).toEqual(["Alt+Space"]);
    expect(shortcut.isRegistered()).toBe(false);
  });

  it("registers once for a companion that is asked twice, and releases at the hide", () => {
    const fake = fakeGlobalShortcut();
    const shortcut = createSlimeTalkShortcut({
      globalShortcut: fake.shortcut,
      accelerator: slimeTalkAcceleratorOf("darwin"),
      sendTalkToggle: () => {},
    });
    shortcut.companionVisibilityChanged(true);
    shortcut.companionVisibilityChanged(true);
    expect(fake.registered).toHaveLength(1);
    shortcut.companionVisibilityChanged(false);
    expect(fake.unregistered).toEqual(["Alt+Space"]);
    expect(shortcut.isRegistered()).toBe(false);
    // Shown again after a hide: the combination is asked for again.
    shortcut.companionVisibilityChanged(true);
    expect(fake.registered).toHaveLength(2);
    shortcut.release();
    expect(fake.unregistered).toHaveLength(2);
  });

  it("leaves nothing registered when another application holds the combination", () => {
    const fake = fakeGlobalShortcut(true);
    const shortcut = createSlimeTalkShortcut({
      globalShortcut: fake.shortcut,
      accelerator: slimeTalkAcceleratorOf("darwin"),
      sendTalkToggle: () => {},
    });
    shortcut.companionVisibilityChanged(true);
    expect(fake.registered).toEqual(["Alt+Space"]);
    expect(shortcut.isRegistered()).toBe(false);
    // A hide with nothing registered unregisters nothing: nothing is ours to release.
    shortcut.companionVisibilityChanged(false);
    expect(fake.unregistered).toEqual([]);
    // And the release of the application neither.
    shortcut.release();
    expect(fake.unregistered).toEqual([]);
  });

  it("releases once, whatever the calls", () => {
    const fake = fakeGlobalShortcut();
    const shortcut = createSlimeTalkShortcut({
      globalShortcut: fake.shortcut,
      accelerator: slimeTalkAcceleratorOf("darwin"),
      sendTalkToggle: () => {},
    });
    shortcut.companionVisibilityChanged(true);
    shortcut.release();
    shortcut.release();
    shortcut.companionVisibilityChanged(false);
    expect(fake.unregistered).toEqual(["Alt+Space"]);
  });

  it("names the event the companion renderer receives", () => {
    expect(SLIME_TALK_EVENT).toBe("paseo:event:slime-talk");
  });
});
