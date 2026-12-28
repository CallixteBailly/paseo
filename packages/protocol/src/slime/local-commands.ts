/**
 * Spoken shortcuts that run without a model. A short spoken order that is a known phrase, whole,
 * runs at once; anything else goes to an agent. The orders of a window or of an app are not
 * among them.
 */
import { compareText } from "./text-order.js";

export type LocalCommandKind =
  | "stop_agent"
  | "stop_all_agents"
  | "open_projects"
  | "open_schedules"
  | "open_new_task"
  | "open_sessions"
  | "open_settings"
  | "slime_hide"
  | "slime_show"
  | "stop_speaking"
  | "stop_listening";

export interface LocalCommandMatch {
  kind: LocalCommandKind;
}

export interface LocalCommandPhrase {
  kind: LocalCommandKind;
  /** One example by language, as the settings page shows it. */
  fr: string;
  en: string;
}

interface Group {
  id: LocalCommandKind;
  phrases: readonly LocalCommandPhrase[];
}

function group(id: LocalCommandKind, phrases: readonly [string, string][]): Group {
  return {
    id,
    phrases: phrases.map(([fr, en]) => ({ kind: id, fr, en })),
  };
}

const COMMAND_GROUPS: readonly Group[] = [
  group("stop_agent", [
    ["Arrête", "Stop"],
    ["Arrête l'agent", "Stop the agent"],
    ["Stoppe l'agent", "Halt the agent"],
  ]),
  group("stop_all_agents", [
    ["Arrête tout", "Stop all"],
    ["Arrête tout le monde", "Stop everything"],
    ["Stoppe tout", "Stop all agents"],
  ]),
  group("open_projects", [
    ["Ouvre les projets", "Open projects"],
    ["Montre les projets", "Show projects"],
    ["Ouvre mes projets", "Show my projects"],
  ]),
  group("open_schedules", [
    ["Ouvre les routines", "Open routines"],
    ["Montre les routines", "Show routines"],
    ["Ouvre les tâches automatiques", "Show schedules"],
  ]),
  group("open_new_task", [
    ["Nouvelle tâche", "New task"],
    ["Nouvel agent", "New agent"],
    ["Nouvelle conversation", "New chat"],
  ]),
  group("open_sessions", [
    ["Ouvre les sessions", "Open sessions"],
    ["Montre les sessions", "Show sessions"],
  ]),
  group("open_settings", [
    ["Ouvre les réglages", "Open settings"],
    ["Ouvre les paramètres", "Show settings"],
    ["Ouvre la configuration", "Open the settings"],
  ]),
  group("slime_hide", [
    ["Cache le slime", "Hide the slime"],
    ["Masque le slime", "Hide slime"],
  ]),
  group("slime_show", [
    ["Montre le slime", "Show the slime"],
    ["Affiche le slime", "Show slime"],
  ]),
  group("stop_speaking", [
    ["Tais-toi", "Shut up"],
    ["Arrête de parler", "Stop talking"],
    ["Silence", "Be quiet"],
  ]),
  group("stop_listening", [
    ["Arrête d'écouter", "Stop listening"],
    ["Stoppe l'écoute", "Stop the microphone"],
  ]),
];

export const LOCAL_COMMAND_GROUPS: ReadonlyArray<{
  id: LocalCommandKind;
  phrases: ReadonlyArray<LocalCommandPhrase>;
}> = Object.freeze(
  COMMAND_GROUPS.map((entry) =>
    Object.freeze({ id: entry.id, phrases: Object.freeze(entry.phrases) }),
  ),
);

/** The wrappers of politeness the voice adds around an order. */
const POLITE_PREFIXES = [
  "est ce que ",
  "peux tu ",
  "tu peux ",
  "pourrais tu ",
  "could you ",
  "can you ",
  "s il te plait ",
  "please ",
  "svp ",
];
const POLITE_SUFFIXES = ["s il te plait", "please", "svp"];

export function normalizeSpokenOrder(text: string): string {
  // The ligature oe is one code point NFD does not split: it becomes oe by hand.
  const lowered = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\u0153/g, "oe");
  const spaced = lowered.replace(/['\u2019\u2018]/g, " ").replace(/[^a-z0-9 ]/g, " ");
  let result = spaced.replace(/\s+/g, " ").trim();
  let changed = true;
  while (changed) {
    changed = false;
    for (const prefix of POLITE_PREFIXES) {
      if (result.startsWith(prefix)) {
        result = result.slice(prefix.length);
        changed = true;
      }
    }
    for (const suffix of POLITE_SUFFIXES) {
      if (result.endsWith(suffix)) {
        result = result.slice(0, result.length - suffix.length).trimEnd();
        changed = true;
      }
    }
  }
  return result;
}

const PHRASE_KIND: ReadonlyMap<string, LocalCommandKind> = new Map(
  COMMAND_GROUPS.flatMap((entry) =>
    entry.phrases.flatMap((phrase) => [
      [normalizeSpokenOrder(phrase.fr), entry.id] as const,
      [normalizeSpokenOrder(phrase.en), entry.id] as const,
    ]),
  ),
);

/** The shortcut an order is, or null when the order is not one. */
export function matchLocalCommand(text: string): LocalCommandMatch | null {
  const normalized = normalizeSpokenOrder(text);
  const kind = normalized === "" ? undefined : PHRASE_KIND.get(normalized);
  return kind ? { kind } : null;
}

/**
 * The normalized forms of every spoken phrase the table accepts, the longest first: the
 * consumers that strip a phrase out of an order want the longest match. Two of the same length
 * stand in the order of their characters, the same on every machine.
 */
export const LOCAL_COMMAND_PHRASE_TEXTS: readonly string[] = Object.freeze(
  [...PHRASE_KIND.keys()].sort((a, b) => b.length - a.length || compareText(a, b)),
);

/**
 * True when the order is a phrase of the table that begins a longer phrase of another meaning:
 * the owner may not have finished. "arrête" begins "arrête tout", so it waits; "cache le slime"
 * begins nothing longer, so it runs at once.
 */
export function localCommandIsPrefixOfLonger(text: string): boolean {
  const normalized = normalizeSpokenOrder(text);
  const match = matchLocalCommand(normalized);
  if (!match) return false;
  return LOCAL_COMMAND_PHRASE_TEXTS.some(
    (phrase) => phrase.startsWith(normalized + " ") && PHRASE_KIND.get(phrase) !== match.kind,
  );
}
