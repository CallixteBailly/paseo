import { describe, expect, it } from "vitest";
import { SLIME_SPEECH_LIMITS } from "./speech.js";
import { splitSpeechSentences } from "./sentences.js";

describe("splitSpeechSentences", () => {
  it("cuts at the end of a sentence and keeps its signs", () => {
    expect(splitSpeechSentences("C'est en cours. Voilà !")).toEqual(["C'est en cours.", "Voilà !"]);
  });

  it("keeps a run of closers together, and a quote that opens the next sentence with it", () => {
    expect(splitSpeechSentences('Hello?! "Yes..." Next.')).toEqual([
      "Hello?!",
      '"Yes..."',
      "Next.",
    ]);
  });

  it("keeps what sits between brackets, even a full sentence", () => {
    expect(splitSpeechSentences("See (this. Really?) then. Next.")).toEqual([
      "See (this. Really?) then.",
      "Next.",
    ]);
  });

  it("does not cut inside a number or an address", () => {
    expect(splitSpeechSentences("3.14 is pi. example.com is up. Next.")).toEqual([
      "3.14 is pi.",
      "example.com is up.",
      "Next.",
    ]);
  });

  it("does not cut after an abbreviation or an initial, and cuts after a word", () => {
    expect(splitSpeechSentences("e.g. this. J. R. R. Tolkien wrote. And that.")).toEqual([
      "e.g. this.",
      "J. R. R. Tolkien wrote.",
      "And that.",
    ]);
  });

  it("keeps a text without any sign whole", () => {
    expect(splitSpeechSentences("one two three")).toEqual(["one two three"]);
  });

  it("gives nothing for a blank text", () => {
    expect(splitSpeechSentences("")).toEqual([]);
    expect(splitSpeechSentences("  \n\t ")).toEqual([]);
  });

  it("drops nothing: the pieces joined by a space give back the text", () => {
    const samples = [
      "Premier. Deuxième ! Troisième ?",
      "Sans signe du tout",
      "a. b. c.",
      "  Des   espaces.\tEt des tabulations.  ",
      "Une phrase (entre parenthèses. Vraiment.) et la suite.",
    ];
    for (const sample of samples) {
      const flat = sample.replace(/\s+/g, " ").trim();
      expect(splitSpeechSentences(sample).join(" ")).toBe(flat);
    }
  });

  it("is stable: the same text gives the same sentences", () => {
    const text = "Une phrase. Une autre, plus longue que l'autre ; voilà.";
    expect(splitSpeechSentences(text)).toEqual(splitSpeechSentences(text));
  });

  it("cuts a sentence too long for the wire, without dropping a letter", () => {
    const words = Array.from({ length: 600 }, (_, index) => `mot${index}`);
    const text = `${words.join(" ")}.`;
    const sentences = splitSpeechSentences(text);
    expect(sentences.length).toBeGreaterThan(1);
    for (const sentence of sentences) {
      expect(sentence.length).toBeLessThanOrEqual(SLIME_SPEECH_LIMITS.sentenceChars);
      expect(sentence.length).toBeGreaterThan(0);
    }
    expect(sentences.join(" ")).toBe(text);
  });

  it("cuts a single word too long for the wire at the limit, without dropping a letter", () => {
    const text = `${"a".repeat(SLIME_SPEECH_LIMITS.sentenceChars + 50)}.`;
    const sentences = splitSpeechSentences(text);
    expect(sentences.length).toBe(2);
    expect(sentences[0]?.length).toBe(SLIME_SPEECH_LIMITS.sentenceChars);
    // The cut falls inside the word, so no space was added between the two pieces.
    expect(sentences.join("")).toBe(text);
  });

  it("reads the signs of other scripts", () => {
    expect(splitSpeechSentences("第一。第二！")).toEqual(["第一。", "第二！"]);
  });
});
