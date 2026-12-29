import type { SlimeSpeechService, SlimeSpeechClient } from "../../slime/slime-speech-service.js";

import type { SessionInboundMessage, SessionOutboundMessage } from "../../messages.js";

export interface SlimeSpeechSessionOptions {
  emit(message: SessionOutboundMessage): void;
  // Absent when the daemon runs without the voice of the Slime.
  service?: SlimeSpeechService | null;
}

/**
 * The part of one connection that speaks for the Slime: it answers the four requests, takes
 * the two messages of the client, and carries the events the service sends back. The client
 * it registers with the service goes away with the connection.
 */
export class SlimeSpeechSession {
  private client: SlimeSpeechClient | null = null;

  constructor(private readonly options: SlimeSpeechSessionOptions) {}

  // Handles the slime.speech.* requests and the two client messages; returns undefined for any
  // other message, so the chain of dispatchers goes on.
  dispatch(msg: SessionInboundMessage): Promise<void> | undefined {
    if (!this.options.service) {
      return undefined;
    }
    switch (msg.type) {
      case "slime.speech.speak.request":
        this.handleSpeak(msg);
        return Promise.resolve();
      case "slime.speech.stop.request":
        this.handleStop(msg);
        return Promise.resolve();
      case "slime.speech.listen.request":
        this.handleListen(msg);
        return Promise.resolve();
      case "slime.speech.voices.request":
        return this.handleVoices(msg);
      case "slime_speech_playback":
        this.requireService().playback(this.clientHandle(), msg.payload);
        return Promise.resolve();
      case "slime_voice_state":
        this.handleVoiceState(msg);
        return Promise.resolve();
      default:
        return undefined;
    }
  }

  /** The connection is gone: the service announces this client silent and forgets it. */
  cleanup(): void {
    if (this.client) {
      this.options.service?.clientClosed(this.client);
      this.client = null;
    }
  }

  private clientHandle(): SlimeSpeechClient {
    return (this.client ??= this.requireService().createClient((message) => {
      if (message.type === "slime_speech_state") {
        this.options.emit({
          type: "slime_speech_state",
          payload: message.payload,
        });
        return;
      }
      if (message.type === "slime_speech_audio") {
        this.options.emit({
          type: "slime_speech_audio",
          payload: message.payload,
        });
        return;
      }
      this.options.emit({
        type: "slime_voice_state_changed",
        payload: message.payload,
      });
    }));
  }

  private handleSpeak(
    msg: Extract<SessionInboundMessage, { type: "slime.speech.speak.request" }>,
  ): void {
    const outcome = this.requireService().speak(msg.payload.sentences, msg.payload.language);
    this.options.emit({
      type: "slime.speech.speak.response",
      payload: { requestId: msg.requestId, ...outcome },
    });
  }

  private handleStop(
    msg: Extract<SessionInboundMessage, { type: "slime.speech.stop.request" }>,
  ): void {
    const outcome = this.requireService().stop(msg.payload.speechId);
    this.options.emit({
      type: "slime.speech.stop.response",
      payload: { requestId: msg.requestId, ...outcome, error: null },
    });
  }

  private handleListen(
    msg: Extract<SessionInboundMessage, { type: "slime.speech.listen.request" }>,
  ): void {
    const outcome = this.requireService().listen(this.clientHandle(), msg.payload.listening);
    this.options.emit({
      type: "slime.speech.listen.response",
      payload: { requestId: msg.requestId, ...outcome, error: null },
    });
  }

  private async handleVoices(
    msg: Extract<SessionInboundMessage, { type: "slime.speech.voices.request" }>,
  ): Promise<void> {
    const outcome = await this.requireService().voices();
    this.options.emit({
      type: "slime.speech.voices.response",
      payload: { requestId: msg.requestId, ...outcome },
    });
  }

  private handleVoiceState(
    msg: Extract<SessionInboundMessage, { type: "slime_voice_state" }>,
  ): void {
    this.requireService().voiceState(this.clientHandle(), msg.payload.voice);
  }

  private requireService(): SlimeSpeechService {
    if (!this.options.service) {
      throw new Error("The voice of the Slime is unavailable on this daemon");
    }
    return this.options.service;
  }
}
