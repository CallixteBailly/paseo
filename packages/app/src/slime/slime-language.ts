import type { AvatarPhraseLanguage } from "@getpaseo/protocol/slime/phrases";

/**
 * The language a phrase of the Slime is said in: the phrases exist in French and English, so every
 * other language of the app hears the English pool.
 */
export function resolveSlimePhraseLanguage(language: string | undefined): AvatarPhraseLanguage {
  return (language ?? "").toLowerCase().startsWith("fr") ? "fr" : "en";
}

/** The language of the app as a BCP 47 tag the speech synthesis reads, or null for the system default. */
export function speechLangOf(language: string | undefined): string | null {
  switch ((language ?? "").toLowerCase()) {
    case "ar":
      return "ar-SA";
    case "es":
      return "es-ES";
    case "fr":
      return "fr-FR";
    case "ja":
      return "ja-JP";
    case "ko":
      return "ko-KR";
    case "pt-BR":
      return "pt-BR";
    case "ru":
      return "ru-RU";
    case "zh-CN":
      return "zh-CN";
    case "en":
      return "en-US";
    default:
      return null;
  }
}
