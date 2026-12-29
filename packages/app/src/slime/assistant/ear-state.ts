import { createStore } from "zustand/vanilla";
import type { EarState } from "./ear-controller";

/**
 * The state of the ear of this window, as its wiring drives it. The derivation of the state of
 * the Slime and the line of status of the companion read it: the ear wears the standby while it
 * waits, the listening while one of its talks hears, and nothing while it is off. It stays at
 * off in every window that carries no ear.
 */

export interface SlimeEarStoreState {
  ear: EarState;
}

export const slimeEarStateStore = createStore<SlimeEarStoreState>(() => ({
  ear: "off",
}));
