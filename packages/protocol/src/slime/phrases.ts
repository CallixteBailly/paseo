/**
 * What the Slime says. Short, true of their occasion alone: a phrase never counts nor names
 * anything, so it stays true whatever runs.
 */
export type AvatarOccasion =
  | "idle"
  | "working"
  | "thinking"
  | "needs_approval"
  | "error"
  | "standby"
  | "listening"
  | "done";

export type AvatarPhraseLanguage = "fr" | "en";

export const AVATAR_PHRASES: Readonly<
  Record<AvatarOccasion, { readonly fr: readonly string[]; readonly en: readonly string[] }>
> = {
  idle: {
    fr: [
      "Rien en cours. Je suis là.",
      "Une tâche à me confier ?",
      "Tout est calme par ici.",
      "Je veille.",
      "Prêt quand vous l'êtes.",
      "Dites-moi si besoin.",
      "Les sessions sont au repos.",
      "Un mot et je m'en occupe.",
    ],
    en: [
      "Nothing running. I am here.",
      "A task for me?",
      "All quiet around here.",
      "I am keeping watch.",
      "Ready when you are.",
      "Tell me if you need anything.",
      "The sessions are at rest.",
      "One word and I am on it.",
    ],
  },
  working: {
    fr: [
      "Je travaille.",
      "C'est en cours.",
      "Ça avance.",
      "Encore un moment.",
      "Une session tourne.",
      "Je vous préviens quand c'est fini.",
      "Toujours au travail.",
      "Je reste dessus.",
    ],
    en: [
      "I am working.",
      "It is running.",
      "Making progress.",
      "One more moment.",
      "A session is running.",
      "I will tell you when it is done.",
      "Still at work.",
      "I am staying on it.",
    ],
  },
  thinking: {
    fr: [
      "Voyons voir…",
      "Hmm.",
      "Une idée en chemin.",
      "Je réfléchis.",
      "Un instant.",
      "Ça demande de la réflexion.",
    ],
    en: [
      "Let me see…",
      "Hmm.",
      "An idea is on its way.",
      "I am thinking.",
      "One moment.",
      "That one takes some thought.",
    ],
  },
  needs_approval: {
    fr: [
      "J'ai besoin de votre accord.",
      "Une validation attend.",
      "Je bloque sans vous.",
      "Dès que vous validez, je continue.",
      "À vous de décider.",
    ],
    en: [
      "I need your approval.",
      "A decision is waiting.",
      "I am stuck without you.",
      "Approve it and I go on.",
      "It is yours to decide.",
    ],
  },
  error: {
    fr: [
      "Oups, ça a échoué.",
      "Une session est en échec.",
      "Quelque chose a cassé.",
      "Il faut jeter un œil.",
      "Ça ne s'est pas passé comme prévu.",
      "Une erreur à regarder.",
    ],
    en: [
      "Oops, that failed.",
      "A session has failed.",
      "Something broke.",
      "It needs a look.",
      "That did not go as planned.",
      "An error to look at.",
    ],
  },
  standby: {
    fr: [
      "Je sommeille.",
      "Je reste à l'écoute.",
      "Réveillez-moi si besoin.",
      "Rien à l'horizon.",
      "Petit somme.",
    ],
    en: [
      "I am dozing.",
      "I am still listening.",
      "Wake me if you need me.",
      "Nothing on the horizon.",
      "A little nap.",
    ],
  },
  listening: {
    fr: [
      "Je vous écoute.",
      "Parlez, je suis là.",
      "Oui ?",
      "Je vous entends.",
      "Un ordre, une question ?",
    ],
    en: [
      "I am listening.",
      "Speak, I am here.",
      "Yes?",
      "I can hear you.",
      "An order, a question?",
    ],
  },
  done: {
    fr: [
      "C'est terminé.",
      "Voilà, c'est fini.",
      "Bon, terminé.",
      "Plus rien en cours.",
      "Le travail est fait.",
      "C'est dans la boîte.",
    ],
    en: [
      "All done.",
      "There, finished.",
      "Right, done.",
      "Nothing left running.",
      "The work is done.",
      "That is in the box.",
    ],
  },
};

/**
 * The phrase of a tick. Picked from the number of the call, not at random, so that every Slime
 * of a page says the same thing at the same moment: a fresh page at work says « C'est en cours. »
 * first, then varies. `tick` is the count of calls so far.
 */
export function avatarPhrase(
  occasion: AvatarOccasion,
  lang: AvatarPhraseLanguage,
  tick: number,
): string {
  const pool = AVATAR_PHRASES[occasion][lang];
  const count = Math.abs(Math.trunc(tick));
  // A tick that is not a finite number (a counter not yet read) is the first call.
  return pool[((Number.isFinite(count) ? count : 0) + 1) % pool.length]!;
}

/** One phrase every 26 to 56 seconds when nothing happens. */
export const AVATAR_SAY_SOONEST_MS = 26_000;
export const AVATAR_SAY_SPREAD_MS = 30_000;
/** One in four at standby. */
export const AVATAR_SAY_SLEEP_EVERY = 4;
/** Two phrases at a change of mood, ten seconds apart at least. */
export const AVATAR_SAY_EVENT_LEAST_MS = 10_000;

/** How long a phrase stays: 1.6 s plus 55 ms a character, from 2.2 to 5. */
export function avatarSaySeconds(text: string): number {
  return Math.min(5, Math.max(2.2, 1.6 + 0.055 * text.length));
}
