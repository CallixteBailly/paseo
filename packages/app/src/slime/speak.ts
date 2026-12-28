import { toSpeechText } from "@getpaseo/protocol/slime/speech-text";
import type { SlimeSpokenReply } from "./echo";

/**
 * A reply read aloud (spec R12), through the speech synthesis of the browser, on web and Electron
 * only: native apps read nothing in this round. The final answer of an agent is read whole, after
 * `toSpeechText` (no cap, no emoji), in a voice of the language of the app when there is one. A
 * reply is read once. What is read is noted for the echo: the microphone hears it.
 */

/** The narrow speech synthesis the speaker drives, so a test can fake it. */
export interface SlimeSpeechPort {
  /** Speaks, and returns what cancels this reading. */
  speak(input: { text: string; lang: string | null; onEnd: () => void }): () => void;
  cancel(): void;
}

/** The replies read aloud recently, for the echo check. Kept at the module, shared by every speaker. */
const spokenReplies: SlimeSpokenReply[] = [];
const SPOKEN_REPLIES_MAX = 40;

export function noteSpokenReply(text: string, at: number): void {
  spokenReplies.push({ text, at });
  while (spokenReplies.length > SPOKEN_REPLIES_MAX) {
    spokenReplies.shift();
  }
}

export function recentSpokenReplies(): readonly SlimeSpokenReply[] {
  return spokenReplies;
}

export function forgetSpokenReplies(): void {
  spokenReplies.length = 0;
}

/** How many replies a speaker remembers having read, so its memory never grows without end. */
const READ_MEMORY_MAX = 200;

export interface SlimeSpeakerDeps {
  port: SlimeSpeechPort;
  /** The setting `slimeReadAloud`. */
  isEnabled: () => boolean;
  /** The language of the app, as a BCP 47 tag, or null when it is unknown. */
  lang: () => string | null;
}

export class SlimeSpeaker {
  private readonly deps: SlimeSpeakerDeps;
  private readonly readTexts = new Set<string>();
  private cancelCurrent: (() => void) | null = null;

  constructor(deps: SlimeSpeakerDeps) {
    this.deps = deps;
  }

  /** Reads a final answer of an agent, whole. A reply already read is never read again. */
  speakReply(text: string): void {
    if (!this.deps.isEnabled()) return;
    const speech = toSpeechText(text);
    if (speech.trim() === "") return;
    if (this.readTexts.has(speech)) return;
    if (this.readTexts.size >= READ_MEMORY_MAX) {
      const oldest = this.readTexts.values().next().value;
      if (oldest !== undefined) this.readTexts.delete(oldest);
    }
    this.readTexts.add(speech);
    this.cancelCurrent?.();
    const lang = this.deps.lang();
    noteSpokenReply(speech, Date.now());
    this.cancelCurrent = this.deps.port.speak({
      text: speech,
      lang,
      onEnd: () => {
        this.cancelCurrent = null;
      },
    });
  }

  /** Cancels what is being read: a spoken shortcut, a new order, or the setting going off. */
  cancel(): void {
    this.cancelCurrent?.();
    this.cancelCurrent = null;
    this.deps.port.cancel();
  }
}

/** The speech synthesis of the browser, or null where there is none. */
export function createWebSpeechPort(): SlimeSpeechPort | null {
  const synth =
    typeof globalThis.window === "undefined" ? undefined : globalThis.window.speechSynthesis;
  if (!synth) return null;
  return {
    speak({ text, lang, onEnd }) {
      synth.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      if (lang !== null) {
        utterance.lang = lang;
      }
      const voice = pickVoice(synth, lang);
      if (voice !== null) {
        utterance.voice = voice;
      }
      utterance.addEventListener("end", onEnd);
      utterance.addEventListener("error", onEnd);
      synth.speak(utterance);
      return () => {
        synth.cancel();
      };
    },
    cancel() {
      synth.cancel();
    },
  };
}

/** A voice of the language of the app when there is one, else the default of the browser. */
function pickVoice(synth: SpeechSynthesis, lang: string | null): SpeechSynthesisVoice | null {
  if (lang === null) return null;
  const voices = synth.getVoices();
  if (voices.length === 0) return null;
  const base = lang.split("-")[0]?.toLowerCase() ?? "";
  return (
    voices.find((voice) => voice.lang.toLowerCase() === lang.toLowerCase()) ??
    voices.find((voice) => voice.lang.toLowerCase().startsWith(base)) ??
    null
  );
}
