/**
 * The reading of the drawer: what stops the voice of the Slime when its owner dictates a new
 * order from the composer. A thin adapter of the app's own, so the drawer needs none of the
 * module of the reading to draw.
 */

import { stopSlimeSpeech } from "./voice";

export function stopReading(): void {
  stopSlimeSpeech();
}
