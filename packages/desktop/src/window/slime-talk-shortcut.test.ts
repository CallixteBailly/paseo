import { describe, expect, it } from "vitest";

import {
  SLIME_TALK_ACCELERATOR,
  createSlimeTalkShortcut,
  type SlimeGlobalShortcut,
} from "./slime-talk-shortcut";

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

describe("the talk shortcut of the machine", () => {
  it("registers while the companion is shown, and the combination fires the toggle", () => {
    const fake = fakeGlobalShortcut();
    let toggles = 0;
    const shortcut = createSlimeTalkShortcut({
      globalShortcut: fake.shortcut,
      sendTalkToggle: () => {
        toggles += 1;
      },
    });
    shortcut.companionVisibilityChanged(true);
    expect(fake.registered).toEqual([SLIME_TALK_ACCELERATOR]);
    expect(shortcut.isRegistered()).toBe(true);

    // The combination is pressed somewhere on the machine: the toggle goes to the renderer.
    fake.fire();
    expect(toggles).toBe(1);

    shortcut.release();
    expect(fake.unregistered).toEqual([SLIME_TALK_ACCELERATOR]);
    expect(shortcut.isRegistered()).toBe(false);
  });

  it("registers once for a companion that is asked twice, and releases at the hide", () => {
    const fake = fakeGlobalShortcut();
    const shortcut = createSlimeTalkShortcut({
      globalShortcut: fake.shortcut,
      sendTalkToggle: () => {},
    });
    shortcut.companionVisibilityChanged(true);
    shortcut.companionVisibilityChanged(true);
    expect(fake.registered).toHaveLength(1);
    shortcut.companionVisibilityChanged(false);
    expect(fake.unregistered).toEqual([SLIME_TALK_ACCELERATOR]);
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
      sendTalkToggle: () => {},
    });
    shortcut.companionVisibilityChanged(true);
    expect(fake.registered).toEqual([SLIME_TALK_ACCELERATOR]);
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
      sendTalkToggle: () => {},
    });
    shortcut.companionVisibilityChanged(true);
    shortcut.release();
    shortcut.release();
    shortcut.companionVisibilityChanged(false);
    expect(fake.unregistered).toEqual([SLIME_TALK_ACCELERATOR]);
  });
});
