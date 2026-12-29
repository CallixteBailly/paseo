import type { OwnedOperation, SessionDelivery } from "../owned-subscriptions/index.js";
import type { SlimeSpeechService, SlimeSpeechClient } from "../../slime/slime-speech-service.js";

import type { SessionInboundMessage, SessionOutboundMessage } from "../../messages.js";

export interface SlimeSpeechSessionOptions {
  /** The replies of the four requests; they travel as replies of the request. */
  emit(message: SessionOutboundMessage): void;
  /** The delivery of this session: the events of the Slime travel owned by its operation. */
  delivery: SessionDelivery;
  // Absent when the daemon runs without the voice of the Slime.
  service?: SlimeSpeechService | null;
}

function isSlimeSpeechOutput(message: SessionOutboundMessage): boolean {
  switch (message.type) {
    case "slime_speech_state":
    case "slime_speech_audio":
    case "slime_voice_state_changed":
      return true;
    default:
      return false;
  }
}

/**
 * The part of one connection that speaks for the Slime: it answers the four requests, takes
 * the two messages of the client, and carries the events the service sends back. The events
 * belong to an operation of the delivery, so only this connection receives them, and the
 * client it registers with the service goes away with the connection.
 */
export class SlimeSpeechSession {
  private owner: OwnedOperation | null = null;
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
        this.requireService().voiceState(this.clientHandle(), msg.payload.voice);
        return Promise.resolve();
      default:
        return undefined;
    }
  }

  /** The session is gone: the service announces this client silent and forgets it. */
  cleanup(): Promise<void> {
    const owner = this.owner;
    this.owner = null;
    this.client = null;
    if (!owner) {
      return Promise.resolve();
    }
    return owner.release().catch(() => undefined);
  }

  /** The operation of this connection, and the client it holds with the service. */
  private clientHandle(): SlimeSpeechClient {
    if (!this.owner) {
      const source = this.options.delivery.currentSource;
      if (!source) {
        throw new Error("The request of the Slime has no source");
      }
      this.owner = this.options.delivery.operation(isSlimeSpeechOutput, () => {
        this.detach();
      });
    }
    this.client ??= this.requireService().createClient((message) => {
      this.owner?.emit(toSessionOutbound(message));
    });
    return this.client;
  }

  private detach(): void {
    const client = this.client;
    this.client = null;
    this.owner = null;
    if (client) {
      this.options.service?.clientClosed(client);
    }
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

  private requireService(): SlimeSpeechService {
    if (!this.options.service) {
      throw new Error("The voice of the Slime is unavailable on this daemon");
    }
    return this.options.service;
  }
}

function toSessionOutbound(
  message: Parameters<SlimeSpeechClient["send"]>[0],
): SessionOutboundMessage {
  switch (message.type) {
    case "slime_speech_state":
      return { type: "slime_speech_state", payload: message.payload };
    case "slime_speech_audio":
      return { type: "slime_speech_audio", payload: message.payload };
    case "slime_voice_state_changed":
      return { type: "slime_voice_state_changed", payload: message.payload };
  }
}
