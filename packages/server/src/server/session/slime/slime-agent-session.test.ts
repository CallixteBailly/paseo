import { describe, expect, test } from "vitest";

import type { SessionInboundMessage, SessionOutboundMessage } from "../../messages.js";
import type {
  SlimeAgentEnsureInput,
  SlimeAgentEnsureOutcome,
  SlimeAgentService,
} from "../../slime/slime-agent-service.js";
import { SlimeAgentSession } from "./slime-agent-session.js";

const REQUEST = {
  type: "slime.agent.ensure.request",
  requestId: "slime-1",
  payload: { approvals: "ask" },
} as const;

/** A message of another family, typed as the wire carries it. */
const FOREIGN: SessionInboundMessage = {
  type: "slime.speech.voices.request",
  requestId: "foreign-1",
};

const PROJECT_REQUEST: SessionInboundMessage = {
  type: "project.overview.get.request",
  requestId: "foreign-2",
};

function fakeService(
  outcome: SlimeAgentEnsureOutcome,
  calls: SlimeAgentEnsureInput[] = [],
): SlimeAgentService {
  return {
    ensure: async (input: SlimeAgentEnsureInput) => {
      calls.push(input);
      return outcome;
    },
  };
}

describe("the session of the brain of the Slime", () => {
  test("the request reaches the service and the answer carries its payload", async () => {
    const calls: SlimeAgentEnsureInput[] = [];
    const sent: SessionOutboundMessage[] = [];
    const outcome: SlimeAgentEnsureOutcome = {
      agentId: "agent_1",
      workspaceId: "ws_1",
      created: true,
      providerId: "zai",
      model: "glm-5.4",
      approvals: "full",
      readiness: "ready",
      error: null,
    };
    const session = new SlimeAgentSession({
      emit: (message) => sent.push(message),
      service: fakeService(outcome, calls),
    });
    await session.dispatch(REQUEST);
    expect(calls).toEqual([{ approvals: "ask" }]);
    expect(sent).toEqual([
      {
        type: "slime.agent.ensure.response",
        payload: { requestId: "slime-1", ...outcome },
      },
    ]);
  });

  test("a message of another family is left to the next dispatcher", () => {
    const session = new SlimeAgentSession({
      emit: () => {},
      service: fakeService({
        agentId: null,
        workspaceId: null,
        created: false,
        providerId: null,
        model: null,
        approvals: "ask",
        readiness: "provider-missing",
        error: null,
      }),
    });
    expect(session.dispatch(FOREIGN)).toBeUndefined();
    expect(session.dispatch(PROJECT_REQUEST)).toBeUndefined();
  });

  test("a daemon without the service answers with an error and no agent", async () => {
    const sent: SessionOutboundMessage[] = [];
    const session = new SlimeAgentSession({ emit: (message) => sent.push(message) });
    // The dispatcher itself stays out of the way: the chain answers through the static.
    expect(session.dispatch(REQUEST)).toBeUndefined();
    const answered = SlimeAgentSession.answerWithoutService(
      { emit: (message) => sent.push(message) },
      REQUEST,
    );
    await answered;
    expect(sent).toHaveLength(1);
    const payload = (
      sent[0] as Extract<SessionOutboundMessage, { type: "slime.agent.ensure.response" }>
    ).payload;
    expect(payload).toMatchObject({
      requestId: "slime-1",
      agentId: null,
      workspaceId: null,
      created: false,
      readiness: "provider-missing",
    });
    expect(payload.error).toContain("unavailable");
  });

  test("the static leaves a foreign message to the next dispatcher", () => {
    expect(
      SlimeAgentSession.answerWithoutService({ emit: () => {} }, PROJECT_REQUEST),
    ).toBeUndefined();
  });
});
