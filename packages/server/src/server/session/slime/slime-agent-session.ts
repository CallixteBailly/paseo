import type { SlimeAgentService } from "../../slime/slime-agent-service.js";

import type { SessionInboundMessage, SessionOutboundMessage } from "../../messages.js";

export interface SlimeAgentSessionHost {
  emit(msg: SessionOutboundMessage): void;
}

export interface SlimeAgentSessionOptions {
  /** The reply of the request; it travels as a reply of the request. */
  emit(message: SessionOutboundMessage): void;
  // Absent when the daemon runs without the brain of the Slime.
  service?: SlimeAgentService | null;
}

/**
 * The part of one connection that asks the daemon for the agent of the Slime. It answers the
 * one request of the brain and nothing else, so the chain of dispatchers goes on; a daemon
 * built without the service still answers, through `answerWithoutService`, so a client never
 * waits in vain for a reply that cannot come.
 */
export class SlimeAgentSession {
  constructor(private readonly options: SlimeAgentSessionOptions) {}

  dispatch(msg: SessionInboundMessage): Promise<void> | undefined {
    if (msg.type !== "slime.agent.ensure.request" || !this.options.service) {
      return undefined;
    }
    return this.handle(msg);
  }

  /**
   * Answers the request of the brain on a daemon built without its service. The approvals and
   * the readiness say the most conservative thing: nothing was settled, so nothing is approved
   * and no provider was proven.
   */
  static answerWithoutService(
    host: SlimeAgentSessionHost,
    msg: SessionInboundMessage,
  ): Promise<void> | undefined {
    if (msg.type !== "slime.agent.ensure.request") {
      return undefined;
    }
    host.emit({
      type: "slime.agent.ensure.response",
      payload: {
        requestId: msg.requestId,
        agentId: null,
        workspaceId: null,
        created: false,
        providerId: null,
        model: null,
        approvals: "ask",
        readiness: "provider-missing",
        error: "The brain of the Slime is unavailable on this daemon: it runs without its service.",
      },
    });
    return Promise.resolve();
  }

  // The service answers the payload with the fields of the reply and never throws; the catch
  // is the seam a bug would land in, so the client still receives a correlated error.
  private async handle(
    msg: Extract<SessionInboundMessage, { type: "slime.agent.ensure.request" }>,
  ): Promise<void> {
    try {
      const outcome = await this.requireService().ensure(msg.payload);
      this.options.emit({
        type: "slime.agent.ensure.response",
        payload: { requestId: msg.requestId, ...outcome },
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.options.emit({
        type: "rpc_error",
        payload: {
          requestId: msg.requestId,
          requestType: msg.type,
          error: detail,
          code: "slime_agent_ensure_failed",
        },
      });
    }
  }

  private requireService(): SlimeAgentService {
    if (!this.options.service) {
      throw new Error("The brain of the Slime is unavailable on this daemon");
    }
    return this.options.service;
  }
}
