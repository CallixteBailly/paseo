/**
 * The gate of the wake word: what the ear of the Slime lets through. A final transcript comes in;
 * the gate says whether it woke the Slime (the text began with a wake phrase), whether it passes
 * without the phrase (the window the last wake or the last reply of the Slime opened still
 * stands), or whether it is dropped in silence. Pure, no dependency: a test feeds a text and a
 * moment and reads the decision.
 */

/** The window a wake or a reply of the Slime opens: an order passes without the phrase this long. */
export const WAKE_OPEN_MS = 30_000;

/**
 * The spoken text lowered to the form the phrases are matched in: lowercase, without accents,
 * without punctuation, spaces squeezed. The ligature oe is one code point NFD does not split, so
 * it becomes oe by hand, the way the spoken shortcuts normalize an order.
 */
export function normalizeSpoken(text: string): string {
  const lowered = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\u0153/g, "oe");
  return lowered
    .replace(/['\u2019\u2018]/g, " ")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The phrases that wake, in French and in English, normalized, the longest first so the longest
 * match wins. « hé » reaches the recognition written "he", "hey", "é" or "et", and an engine
 * sometimes drops the last letter, so the spellings the recognition produces stand in the list.
 * None of them is a phrase of the spoken shortcuts, so a wake never runs one by itself.
 */
export const SLIME_WAKE_PHRASES: readonly string[] = Object.freeze(
  [
    "hey slime",
    "hey slim",
    "he slime",
    "e slime",
    "et slime",
    "okay slime",
    "ok slime",
    "dis slime",
    "slime",
  ].sort((left, right) => right.length - left.length),
);

/** The moment the gate decides at: the window still open, and the time now. */
export interface WakeGateState {
  /** Until this moment (as `now` reads it) an order passes without the phrase. */
  openUntil: number;
  now: number;
}

/** What the gate decided at one final transcript. */
export interface WakeGateResult {
  /** The text began with a wake phrase: the window opens again. */
  woke: boolean;
  /** True when the order continues down the chain of the dictation. */
  pass: boolean;
  /** The order without the phrase, normalized; the whole text when it passed open; null when nothing follows. */
  order: string | null;
}

/** The wake phrase a normalized text begins with, or null. Only the start wakes: a phrase in the middle of a sentence is an ordinary word. */
function wakePhraseOf(normalized: string): string | null {
  for (const phrase of SLIME_WAKE_PHRASES) {
    if (normalized === phrase || normalized.startsWith(phrase + " ")) {
      return phrase;
    }
  }
  return null;
}

/**
 * Decides at one final transcript of the ear. An empty or blank text never passes, whatever the
 * window says: the silence of a talk that heard nothing reaches the gate as an empty final.
 */
export function wakeGate(text: string, state: WakeGateState): WakeGateResult {
  const normalized = normalizeSpoken(text);
  if (normalized === "") {
    return { woke: false, pass: false, order: null };
  }
  const phrase = wakePhraseOf(normalized);
  if (phrase !== null) {
    const rest = normalized.slice(phrase.length).trim();
    return { woke: true, pass: true, order: rest === "" ? null : rest };
  }
  if (state.now < state.openUntil) {
    return { woke: false, pass: true, order: normalized };
  }
  return { woke: false, pass: false, order: null };
}
