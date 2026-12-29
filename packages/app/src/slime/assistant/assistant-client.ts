import { useSessionStore } from "@/stores/session-store";
import type { SlimeAgentReadiness, SlimeApprovals } from "@getpaseo/protocol/slime/agent";
import { slimeAssistantAgentStore, type SlimeAssistantAgent } from "./agent-store";

/**
 * The orders of the quick view to the brain of the Slime: the order as the Slime reads it, the
 * request that finds the agent of the Slime (whose answer alone writes the store the windows
 * share), the send of an order to that agent through the method the chat of an agent uses, and
 * the key of the sentence each readiness answers with. No draft and no navigation live here:
 * when the Slime cannot take an order, the composer stages its draft itself, the way it did
 * before the brain was there.
 */

/** The project an order was written for, as its first line names it. */
export interface SlimeOrderProject {
  displayName: string;
}

/** The client the asks and the sends go through, as a host's DaemonClient answers them. */
export interface SlimeBrainClient {
  slimeAgentEnsure(input: {
    providerId?: string;
    model?: string;
    approvals?: SlimeApprovals;
  }): Promise<SlimeBrainEnsureAnswer>;
  sendAgentMessage(agentId: string, text: string): Promise<unknown>;
}

/** The answer of `slime.agent.ensure`, without the request id the wire carries back. */
export interface SlimeBrainEnsureAnswer {
  agentId: string | null;
  workspaceId: string | null;
  created: boolean;
  providerId: string | null;
  model: string | null;
  approvals: SlimeApprovals;
  readiness: SlimeAgentReadiness;
  error: string | null;
}

/** What the owner picked for the brain of the Slime, as the settings hold it. */
export interface SlimeAssistantSettings {
  /** Empty leaves what the daemon has, and takes its default on a creation. */
  providerId: string;
  /** Empty leaves what the daemon has, and takes its default on a creation. */
  model: string;
  /**
   * Given only by the ask that may create the agent (the store holds none) and by the block of
   * settings after a change of that setting; a field left out keeps what the daemon has, so a
   * plain re-ask never replaces the approvals another window settled.
   */
  approvals?: SlimeApprovals;
}

/** What an ask of the brain answered; a refusal of the daemon folds into its readiness. */
export interface SlimeEnsureOutcome {
  agentId: string | null;
  workspaceId: string | null;
  created: boolean;
  providerId: string | null;
  model: string | null;
  approvals: SlimeApprovals;
  readiness: SlimeAgentReadiness;
  error: string | null;
}

const PROJECT_LINE_PREFIX = "[Project: ";

/** True when the text already opens with a line of project, so the builder adds none. */
function opensWithProjectLine(text: string): boolean {
  if (!text.startsWith(PROJECT_LINE_PREFIX)) return false;
  return text.indexOf("]", PROJECT_LINE_PREFIX.length) !== -1;
}

/**
 * The order as the Slime reads it. With a project chosen, a first line names it, an empty line
 * follows, then the order itself; a text that opens with its own line of project is left alone.
 * Without a project, the order alone.
 */
export function buildSlimeOrder(input: {
  text: string;
  project: SlimeOrderProject | null;
}): string {
  if (input.project === null || opensWithProjectLine(input.text)) return input.text;
  return `${PROJECT_LINE_PREFIX}${input.project.displayName}]\n\n${input.text}`;
}

/**
 * Finds the agent of the Slime, or has the daemon create it, and writes the store the windows
 * share when it got one. An empty provider or model goes out as nothing, so the daemon keeps
 * what it has; a rejection of the daemon answers as a host whose provider is missing, never a
 * throw, and writes the store not.
 */
export async function ensureSlimeAssistant(input: {
  serverId: string;
  client: SlimeBrainClient;
  settings: SlimeAssistantSettings;
}): Promise<SlimeEnsureOutcome> {
  const providerId = input.settings.providerId.trim();
  const model = input.settings.model.trim();
  const approvals = input.settings.approvals;
  let answer: SlimeBrainEnsureAnswer;
  try {
    answer = await input.client.slimeAgentEnsure({
      ...(providerId === "" ? {} : { providerId }),
      ...(model === "" ? {} : { model }),
      ...(approvals === undefined ? {} : { approvals }),
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      `[SlimeAssistant] the daemon of ${input.serverId} refused the agent of the Slime: ${message}`,
    );
    return {
      agentId: null,
      workspaceId: null,
      created: false,
      providerId: null,
      model: null,
      approvals: approvals ?? "full",
      readiness: "provider-missing",
      error: message,
    };
  }
  if (answer.agentId !== null) {
    const agent: SlimeAssistantAgent = {
      agentId: answer.agentId,
      serverId: input.serverId,
      workspaceId: answer.workspaceId,
      providerId: answer.providerId,
      model: answer.model,
      approvals: answer.approvals,
      readiness: answer.readiness,
    };
    slimeAssistantAgentStore.setState({ agent });
  }
  return {
    agentId: answer.agentId,
    workspaceId: answer.workspaceId,
    created: answer.created,
    providerId: answer.providerId,
    model: answer.model,
    approvals: answer.approvals,
    readiness: answer.readiness,
    error: answer.error,
  };
}

/**
 * Sends an order to the agent of the Slime, the way the chat of an agent sends its messages,
 * with no draft staged and no navigation asked. The client is read from the session store at
 * the send, as the answers of the quick view read it. Answers false when nothing went out: a
 * host that holds no client, or a refusal of the send, so the caller can give the owner its
 * order back instead of losing it in silence.
 */
export async function askSlimeAssistant(input: {
  serverId: string;
  agentId: string;
  text: string;
  project: SlimeOrderProject | null;
}): Promise<boolean> {
  const client = useSessionStore.getState().sessions[input.serverId]?.client ?? null;
  if (client === null) return false;
  const order = buildSlimeOrder({ text: input.text, project: input.project });
  try {
    await client.sendAgentMessage(input.agentId, order);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[SlimeAssistant] the order to the Slime was refused: ${message}`);
    return false;
  }
  return true;
}

/** The key of the sentence that says whether a model answers, and why not when it does not. */
export function slimeReadinessSentence(readiness: SlimeAgentReadiness): string {
  switch (readiness) {
    case "ready":
      return "slime.assistant.readiness.ready";
    case "provider-missing":
      return "slime.assistant.readiness.providerMissing";
    case "provider-disabled":
      return "slime.assistant.readiness.providerDisabled";
    case "provider-unavailable":
      return "slime.assistant.readiness.providerUnavailable";
    case "key-missing":
      return "slime.assistant.readiness.keyMissing";
    case "model-missing":
      return "slime.assistant.readiness.modelMissing";
  }
}
