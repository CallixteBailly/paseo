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
  /** The text as it came, without the phrase; the whole text when it passed open; null when nothing follows. */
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

/** One character folded as the phrases are matched: a letter or a digit, else a space. */
function foldChar(char: string): string {
  if (char === "\u0153" || char === "\u0152") {
    return "oe";
  }
  const folded = char
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  return /^[a-z0-9]$/.test(folded) ? folded : " ";
}

/**
 * The text as it came, without the phrase the gate decided at its start. The decision is made on
 * the normalized text; this walks the same letters over the original, so a letter the recognition
 * accented still matches and the separators may be any punctuation. The order keeps what was
 * said, its accents, its capitals and its punctuation: a name or an address spoken after the
 * phrase is not flattened.
 */
function cutWakePhrase(text: string, phrase: string): string {
  const points = Array.from(text);
  const folded = points.map(foldChar);
  let index = 0;
  for (const word of phrase.split(" ")) {
    while (folded[index] === " ") {
      index += 1;
    }
    for (const letter of word) {
      if (folded[index] !== letter) {
        return text.trim();
      }
      index += 1;
    }
  }
  // The phrase ends at the edge of a word: a letter or a digit right after belongs to another.
  if (folded[index] !== undefined && folded[index] !== " ") {
    return text.trim();
  }
  return points
    .slice(index)
    .join("")
    .replace(/^[^\p{L}\p{N}]+/u, "")
    .trim();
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
    const rest = cutWakePhrase(text.trim(), phrase);
    return { woke: true, pass: true, order: rest === "" ? null : rest };
  }
  if (state.now < state.openUntil) {
    return { woke: false, pass: true, order: text.trim() };
  }
  return { woke: false, pass: false, order: null };
}
