import { describe, expect, it } from "vitest";
import { detectSpeechLanguage } from "./speech-language.js";

describe("detectSpeechLanguage", () => {
  it("knows a French reply by its little words, with or without accents", () => {
    expect(detectSpeechLanguage("Oui, je t'entends parfaitement.")).toBe("fr");
    expect(detectSpeechLanguage("C'est fait, le fichier est créé dans le dossier.")).toBe("fr");
    expect(
      detectSpeechLanguage("Voilà la fin de cette longue phrase, avec ses tout derniers mots."),
    ).toBe("fr");
  });

  it("knows an English reply, contractions included", () => {
    expect(detectSpeechLanguage("Yes, I hear you loud and clear.")).toBe("en");
    expect(
      detectSpeechLanguage("Done. The file is in the folder, and I don't need anything else."),
    ).toBe("en");
    expect(detectSpeechLanguage("That's all; you're welcome.")).toBe("en");
  });

  it("gives null when the words tell nothing, or tell both languages as much", () => {
    expect(detectSpeechLanguage("")).toBeNull();
    expect(detectSpeechLanguage("OK.")).toBeNull();
    // A word both languages use the same way counts for neither.
    expect(detectSpeechLanguage("On a may.")).toBeNull();
    // One word of each: nothing tells.
    expect(detectSpeechLanguage("Le file is ok.")).toBeNull();
  });

  it("decides on the whole text, so a quoted word of the other language changes nothing", () => {
    expect(detectSpeechLanguage("Le bouton Submit est dans la barre, sous le menu.")).toBe("fr");
    expect(detectSpeechLanguage("The word oui is what you say in Paris, and that is all.")).toBe(
      "en",
    );
  });
});
