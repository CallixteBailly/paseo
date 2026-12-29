import type { SlimeSpeechVoice } from "@getpaseo/protocol/slime/speech";

/**
 * The voices `say -v '?'` lists. One voice per line: a name, a locale, then a comment after
 * `#` that holds the label of the voice ("Hello! My name is Albert." or "Albert (French (France))").
 */
export function parseSayVoices(output: string): SlimeSpeechVoice[] {
  const voices: SlimeSpeechVoice[] = [];
  const seen = new Set<string>();
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const hashIndex = line.indexOf("#");
    const left = (hashIndex >= 0 ? line.slice(0, hashIndex) : line).trim();
    const comment = hashIndex >= 0 ? line.slice(hashIndex + 1).trim() : "";
    // The name may hold spaces ("Bad News", "Trinoids"); the locale is the last token.
    const tokens = left.split(/\s+/);
    if (tokens.length < 2) continue;
    const locale = tokens.at(-1)!;
    const name = tokens.slice(0, -1).join(" ");
    if (!name || !/^[a-z]{2,3}[_-][A-Za-z]{2,4}$/.test(locale)) continue;
    if (seen.has(name)) continue;
    seen.add(name);
    const label = parentheticalLabel(comment, name) ?? greetingLabel(comment, name) ?? name;
    voices.push({ id: name, label, languages: [locale] });
  }
  return voices;
}

/** "Albert (French (France))" keeps its inner text; a bare name falls back to itself. */
function parentheticalLabel(comment: string, name: string): string | undefined {
  const match = /^\s*(.+?)\s*\(\s*(.+?)\s*\)\s*$/.exec(comment);
  if (!match) return undefined;
  const inner = match[2]!.trim();
  return inner.length > 0 && inner !== name ? inner : undefined;
}

/** A greeting sample line names the voice after "My name is". */
function greetingLabel(comment: string, name: string): string | undefined {
  const match = /my name is\s+(.+?)\s*\.?\s*$/i.exec(comment);
  if (!match) return undefined;
  const spoken = match[1]!.trim();
  return spoken.length > 0 && spoken !== name ? spoken : undefined;
}

/**
 * The voice to read `language` with, among the voices of `say`. An exact locale ("fr-FR"
 * against "fr_FR") wins, then the language part alone; ties keep the first listed.
 */
export function pickSayVoiceId(
  voices: SlimeSpeechVoice[],
  language: string | undefined,
): string | undefined {
  if (!language) return voices[0]?.id;
  const normalized = language.replace("-", "_");
  const lowerLanguage = normalized.toLowerCase();
  const exact = voices.find((voice) =>
    (voice.languages ?? []).some((candidate) => candidate.toLowerCase() === lowerLanguage),
  );
  if (exact) return exact.id;
  const languagePart = normalized.split("_")[0]?.toLowerCase();
  if (!languagePart) return voices[0]?.id;
  const byPart = voices.find((voice) =>
    (voice.languages ?? []).some(
      (candidate) => candidate.toLowerCase().split("_")[0] === languagePart,
    ),
  );
  return byPart?.id ?? voices[0]?.id;
}
