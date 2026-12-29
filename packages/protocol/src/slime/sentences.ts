import { SLIME_SPEECH_LIMITS } from "./speech.js";

const CLOSERS = new Set([".", "!", "?", "…", ";", "。", "！", "？", "；"]);
// The closers of the scripts written without spaces: they end a sentence on their own.
const CJK_CLOSERS = new Set(["。", "！", "？", "；"]);
const CLOSING_PAIRS = new Set([")", "]", "}", "»", "”", "’", '"', "'"]);
const OPENING_PAIRS = new Set(["(", "[", "{", "«", "“", "‘"]);
// A word that a period closes without ending the sentence.
const ABBREVIATIONS = new Set([
  "etc",
  "vs",
  "cf",
  "dr",
  "mr",
  "mrs",
  "ms",
  "mme",
  "mlle",
  "pr",
  "st",
  "fig",
  "no",
  "vol",
  "approx",
  "dept",
  "min",
  "max",
  "e.g",
  "i.e",
  "m",
  "mm",
  "cm",
  "km",
  "kg",
  "g",
  "mg",
  "ml",
  "l",
  "s",
  "n",
  "p",
  "pp",
  "art",
  "chap",
  "lun",
  "mar",
  "mer",
  "jeu",
  "ven",
  "sam",
  "dim",
]);

function isLetterOrDigit(character: string): boolean {
  return /^[\p{L}\p{N}]$/u.test(character);
}

/** True when a period at `index` closes a word that a period closes without ending the sentence. */
function closesAbbreviation(text: string, index: number): boolean {
  let start = index;
  while (start > 0 && isLetterOrDigit(text[start - 1]!)) start--;
  const word = text.slice(start, index).toLowerCase();
  if (word.length === 0) return true;
  if (ABBREVIATIONS.has(word)) return true;
  // An initial: a single letter, as in "J. R. R. Tolkien".
  return word.length === 1;
}

/** Where the sentence that starts at `start` ends: the index after its last sign. */
function sentenceEnd(text: string, start: number): number {
  let depth = 0;
  for (let index = start; index < text.length; index++) {
    const character = text[index]!;
    if (OPENING_PAIRS.has(character)) depth++;
    else if (CLOSING_PAIRS.has(character)) depth = Math.max(0, depth - 1);
    if (!CLOSERS.has(character) || depth > 0) continue;
    // The run of the closers ("?!", "...").
    let end = index + 1;
    while (end < text.length && CLOSERS.has(text[end]!)) end++;
    // What closes without being part of the sentence: a bracket, a quote.
    while (end < text.length && CLOSING_PAIRS.has(text[end]!)) end++;
    const next = text[end];
    if (CJK_CLOSERS.has(character)) return end;
    if (next === undefined) return end;
    if (!/\s/u.test(next)) continue;
    if (character === "." && closesAbbreviation(text, index)) continue;
    return end;
  }
  return text.length;
}

/** Cuts a piece too long to be spoken at the last separator before the limit. */
function cutLong(text: string): string[] {
  const pieces: string[] = [];
  let rest = text;
  const limit = SLIME_SPEECH_LIMITS.sentenceChars;
  while (rest.length > limit) {
    let cut = -1;
    for (const separator of [" ", ",", ";", ":", "-", ")"]) {
      const index = rest.lastIndexOf(separator, limit);
      if (index > cut) cut = index;
    }
    if (cut < limit / 2) cut = limit;
    pieces.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest.length > 0) pieces.push(rest);
  return pieces;
}

/**
 * Cuts a text made for the ear (`toSpeechText`) in sentences, one utterance each. Stable: the
 * same text gives the same sentences. No sentence is longer than the limit of the wire, and
 * nothing is dropped: the pieces joined by a space give back the text.
 */
export function splitSpeechSentences(text: string): string[] {
  const sentences: string[] = [];
  const flat = text.replace(/\s+/g, " ").trim();
  let start = 0;
  while (start < flat.length) {
    const end = sentenceEnd(flat, start);
    const piece = flat.slice(start, end).trim();
    if (piece.length > 0) sentences.push(...cutLong(piece));
    start = end;
    while (start < flat.length && /\s/u.test(flat[start]!)) start++;
  }
  return sentences;
}
