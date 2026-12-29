import { describe, expect, it } from "vitest";
import { SLIME_WAKE_PHRASES, WAKE_OPEN_MS, normalizeSpoken, wakeGate } from "./wake-gate";

const CLOSED = { openUntil: 0, now: 1_000 };
const OPEN = { openUntil: 2_000, now: 1_000 };

describe("the gate of the wake word", () => {
  it("every phrase of the list wakes on its own, with no order", () => {
    for (const phrase of SLIME_WAKE_PHRASES) {
      const result = wakeGate(phrase, CLOSED);
      expect(result.woke, phrase).toBe(true);
      expect(result.pass, phrase).toBe(true);
      expect(result.order, phrase).toBeNull();
    }
  });

  it("a wake phrase followed by an order passes the order without the phrase", () => {
    const result = wakeGate("Hé Slime, qu'est-ce qui tourne ?", CLOSED);
    expect(result.woke).toBe(true);
    expect(result.pass).toBe(true);
    expect(result.order).toBe("qu'est-ce qui tourne ?");
  });

  it("the order keeps its accents, its capitals and its punctuation", () => {
    // A name or an address spoken after the phrase must reach the model as it was said.
    const named = wakeGate("Et Slime : crée le dossier Demo-Project dans /tmp", CLOSED);
    expect(named.woke).toBe(true);
    expect(named.order).toBe("crée le dossier Demo-Project dans /tmp");
    const spaced = wakeGate("  Okay,   Slime !   Arrête l'agent  ", CLOSED);
    expect(spaced.woke).toBe(true);
    expect(spaced.order).toBe("Arrête l'agent");
    const open = wakeGate("  Quel est l'état du projet ? ", OPEN);
    expect(open.pass).toBe(true);
    expect(open.order).toBe("Quel est l'état du projet ?");
  });

  it("the spellings the recognition produces wake too", () => {
    const hey = wakeGate("Hey Slim, ouvre les projets", CLOSED);
    expect(hey.woke).toBe(true);
    expect(hey.order).toBe("ouvre les projets");
    const accent = wakeGate("é slime, lance les tests", CLOSED);
    expect(accent.woke).toBe(true);
    expect(accent.order).toBe("lance les tests");
  });

  it("the longest phrase wins when one begins the other", () => {
    // "hey slime" stands before "hey slim" in the list, so the full phrase comes off the order.
    const result = wakeGate("hey slime, stop", CLOSED);
    expect(result.woke).toBe(true);
    expect(result.order).toBe("stop");
  });

  it("a sentence without the phrase is dropped when the window is closed", () => {
    const result = wakeGate("check the nightly run", CLOSED);
    expect(result.woke).toBe(false);
    expect(result.pass).toBe(false);
    expect(result.order).toBeNull();
  });

  it("a sentence without the phrase passes whole while the window stands open", () => {
    const result = wakeGate("check the nightly run", OPEN);
    expect(result.woke).toBe(false);
    expect(result.pass).toBe(true);
    expect(result.order).toBe("check the nightly run");
  });

  it("a phrase in the middle of a sentence never wakes", () => {
    const result = wakeGate("le slime est de retour", OPEN);
    expect(result.woke).toBe(false);
    expect(result.pass).toBe(true);
    expect(result.order).toBe("le slime est de retour");
  });

  it("a word that only begins like a phrase does not wake", () => {
    const result = wakeGate("slimeries everywhere", OPEN);
    expect(result.woke).toBe(false);
    expect(result.pass).toBe(true);
  });

  it("the window closes thirty seconds after the wake, to the millisecond", () => {
    expect(WAKE_OPEN_MS).toBe(30_000);
    const opened = wakeGate("hey slime", CLOSED);
    expect(opened.woke).toBe(true);
    const openUntil = 1_000 + WAKE_OPEN_MS;
    const justBefore = wakeGate("lance les tests", { openUntil, now: openUntil - 1 });
    expect(justBefore.pass).toBe(true);
    expect(justBefore.order).toBe("lance les tests");
    const atTheClose = wakeGate("lance les tests", { openUntil, now: openUntil });
    expect(atTheClose.pass).toBe(false);
    expect(atTheClose.order).toBeNull();
  });

  it("an empty or blank text never passes, even while the window stands open", () => {
    for (const text of ["", "   ", "\t\n"]) {
      const result = wakeGate(text, OPEN);
      expect(result.woke, JSON.stringify(text)).toBe(false);
      expect(result.pass, JSON.stringify(text)).toBe(false);
      expect(result.order, JSON.stringify(text)).toBeNull();
    }
  });

  it("a wake reopens the window: the gate only reads the state it is given", () => {
    // The wake at 1 000 opens until 31 000; the caller keeps the window and asks again later.
    const first = wakeGate("hey slime", { openUntil: 0, now: 1_000 });
    expect(first.woke).toBe(true);
    const later = wakeGate("quel est l etat", { openUntil: 1_000 + WAKE_OPEN_MS, now: 12_000 });
    expect(later.pass).toBe(true);
    expect(later.order).toBe("quel est l etat");
  });

  it("the normalization strips the accents, the punctuation and the extra spaces", () => {
    expect(normalizeSpoken("Hé Slime,   qu'est-ce qui tourne ?")).toBe(
      "he slime qu est ce qui tourne",
    );
    expect(normalizeSpoken("Œuvre de slime")).toBe("oeuvre de slime");
    expect(normalizeSpoken("  déjà  VAT  ")).toBe("deja vat");
  });
});
