import { toSpeechText } from "@getpaseo/protocol/slime/speech-text";
import type { SlimeSpokenReply } from "./echo";

/**
 * A reply read aloud (spec R12), through the speech synthesis of the browser, on web and Electron
 * only: native apps read nothing in this round. The whole reply of a turn is read once, after
 * `toSpeechText` (no cap, no emoji), in a voice of the language of the app when there is one. A
 * new order cancels what is being read. What was read is noted when the reading ends, for the
 * echo: the microphone hears it, and the window of the echo opens when the reading is over.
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
/** The replies waiting at once: beyond it the oldest is dropped, it would be read far too late. */
const QUEUE_MAX = 5;
/** A reading that outlasts this bound is a stuck utterance: it is cancelled. The bound is generous: Chinese and Japanese run at 150 to 250 ms a character. */
const WATCHDOG_BASE_MS = 5_000;
const WATCHDOG_PER_CHAR_MS = 300;

function defaultSchedule(callback: () => void, delayMs: number): () => void {
  const timer = setTimeout(callback, delayMs);
  return () => clearTimeout(timer);
}

export interface SlimeSpeakerDeps {
  port: SlimeSpeechPort;
  /** The setting `slimeReadAloud`, off while the voice mode is active. */
  isEnabled: () => boolean;
  /** The language of the app, as a BCP 47 tag, or null when it is unknown. */
  lang: () => string | null;
  now?: () => number;
  schedule?: (callback: () => void, delayMs: number) => () => void;
}

export class SlimeSpeaker {
  private readonly deps: SlimeSpeakerDeps;
  private readonly readTexts = new Set<string>();
  /** The replies waiting to be read, in the order they ended. */
  private queue: string[] = [];
  private cancelCurrent: (() => void) | null = null;
  private cancelWatchdog: (() => void) | null = null;
  /** One past the token of the reading in flight: the end of an older reading is stale. */
  private token = 0;

  constructor(deps: SlimeSpeakerDeps) {
    this.deps = deps;
  }

  /** Reads a whole reply, once. Replies that end together are queued, not cut. A reply already read is never read again. */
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
    this.queue.push(speech);
    // Too many waiting: the oldest would be read far too late to be of use.
    while (this.queue.length > QUEUE_MAX) {
      this.queue.shift();
    }
    // Nothing in flight: the queued reply starts at once. Otherwise its end drains the queue.
    if (this.cancelCurrent === null) {
      this.readNext();
    }
  }

  /** Cancels what is being read and empties the queue: a spoken shortcut or a new order. */
  cancel(): void {
    this.token += 1;
    this.queue = [];
    this.stopWatchdog();
    this.stopReading();
    this.deps.port.cancel();
  }

  /** True while a reply is being read or waits to be read. */
  get reading(): boolean {
    return this.cancelCurrent !== null || this.queue.length > 0;
  }

  /**
   * A reading that outlasts its bound is a stuck utterance: it is dropped and the queue goes on.
   * Unlike a cancel, the replies waiting keep their turn.
   */
  private skip(): void {
    this.token += 1;
    this.stopWatchdog();
    this.stopReading();
    this.deps.port.cancel();
    this.readNext();
  }

  private readNext(): void {
    const speech = this.queue.shift();
    if (speech === undefined) return;
    const token = ++this.token;
    const schedule = this.deps.schedule ?? defaultSchedule;
    // A reading that outlasts a generous bound of its length is a stuck utterance: skipped.
    this.cancelWatchdog = schedule(() => this.skip(), this.watchdogMs(speech));
    this.cancelCurrent = this.deps.port.speak({
      text: speech,
      lang: this.deps.lang(),
      onEnd: () => {
        // The end of a reading that was replaced or cancelled is stale: it changes nothing.
        if (token !== this.token) return;
        this.stopWatchdog();
        this.cancelCurrent = null;
        // The echo window opens when the reading ends, not when it began.
        noteSpokenReply(speech, (this.deps.now ?? Date.now)());
        this.readNext();
      },
    });
  }

  private stopReading(): void {
    this.cancelCurrent?.();
    this.cancelCurrent = null;
  }

  private stopWatchdog(): void {
    this.cancelWatchdog?.();
    this.cancelWatchdog = null;
  }

  private watchdogMs(speech: string): number {
    return WATCHDOG_BASE_MS + Math.round(speech.length * WATCHDOG_PER_CHAR_MS);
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
