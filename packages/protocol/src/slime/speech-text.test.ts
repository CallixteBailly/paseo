import { describe, expect, it } from "vitest";
import { toSpeechText } from "./speech-text.js";

describe("toSpeechText", () => {
  it("reads the whole reply, with no cap", () => {
    const story = `${"Une phrase assez longue pour etre lue entiere. ".repeat(40)}`;
    expect(toSpeechText(story)).toBe(story.trim());
    expect(toSpeechText(story).length).toBeGreaterThan(220);
  });

  it("leaves an emoji out, with what completes it, and keeps the signs", () => {
    expect(toSpeechText("C'est fait ✅ onboard.")).toBe("C'est fait onboard.");
    expect(toSpeechText("Bravo 👍🏽 !")).toBe("Bravo !");
    expect(toSpeechText("Drapeau 🇫🇷 fin.")).toBe("Drapeau fin.");
    expect(toSpeechText("Famille 👨‍👩‍👧 ok.")).toBe("Famille ok.");
    expect(toSpeechText("Touche 1️⃣ ici.")).toBe("Touche 1 ici.");
    expect(toSpeechText("© Acme ™")).toBe("© Acme ™");
    expect(toSpeechText("Un 2 et un # restent.")).toBe("Un 2 et un # restent.");
  });

  it("drops code, keeps the words of a picture and the label of a link, never the address", () => {
    expect(toSpeechText("Voici :\n```js\nconst x = 1;\n```\nFin.")).toBe("Voici : Fin.");
    expect(toSpeechText("Voir ![le schema](https://example.com/a.png) ici.")).toBe(
      "Voir le schema ici.",
    );
    expect(toSpeechText("Lis [la doc](https://example.com/doc) bien.")).toBe("Lis la doc bien.");
  });

  it("says a bare address by its host and keeps the closing punctuation", () => {
    expect(toSpeechText("Va sur https://example.com/x?q=a, puis reviens.")).toBe(
      "Va sur example.com, puis reviens.",
    );
    expect(toSpeechText("https://www.example.com.")).toBe("example.com.");
  });

  it("strips the marks of Markdown and folds the lines", () => {
    expect(
      toSpeechText(
        "## Titre\n\n- **gras** et *italique* et `code`\n- [x] fait\n- [ ] a faire\n> citation",
      ),
    ).toBe("Titre gras et italique et code fait a faire citation");
  });

  it("collapses the spaces on a line and never leaves one before a closing mark", () => {
    expect(toSpeechText("Un   mot , ici .")).toBe("Un mot, ici.");
  });

  it("changes nothing on a second pass", () => {
    const once = toSpeechText("Reponse  ✅ avec  **du gras** .");
    expect(toSpeechText(once)).toBe(once);
  });
});
