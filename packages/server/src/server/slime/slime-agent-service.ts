import type { JsonValue, ToolPolicy } from "@getpaseo/protocol/agent-types";
import type { ProviderInstanceSettingsSnapshot } from "@getpaseo/protocol/provider-config";
import { missingRequiredSecretFields } from "@getpaseo/protocol/provider-config";
import {
  SLIME_ASSISTANT_DEFAULT_MODEL,
  SLIME_ASSISTANT_DEFAULT_PROVIDER_ID,
  SLIME_ASSISTANT_LABEL,
  type SlimeAgentReadiness,
  type SlimeApprovals,
} from "@getpaseo/protocol/slime/agent";

import { SLIME_AGENT_PROMPT, SLIME_AGENT_PROMPT_VERSION } from "./slime-agent-prompt.js";
import { slimeToolPolicy } from "./slime-agent-policy.js";
import { ensureSlimeHome, slimeHomePaths } from "./slime-home.js";

/**
 * The brain of the Slime, one service per daemon. One request finds the agent the Slime thinks
 * with, or creates it: a background agent in a folder of its own under the home of the daemon,
 * on the provider and the model the owner picked. The folder and its three files come first,
 * whatever the request then settles, so the memory of the Slime exists from the first call.
 * Every failure of a dependency lands in the payload as `error` with `agentId: null`; it never
 * throws at the session that asked.
 */

/** What the agent of the Slime approves by default, as the settings of the client read. */
export const SLIME_ASSISTANT_DEFAULT_APPROVALS: SlimeApprovals = "full";

/** The title of the agent of the Slime, and of the workspace that shows its folder. */
export const SLIME_AGENT_TITLE = "Slime";

/** What the daemon knows of one provider, as the service reads it. It carries no secret. */
export interface SlimeAgentProviderEntry {
  id: string;
  enabled: boolean;
  /** The ids of the models the provider serves; null when it holds no closed list. */
  modelIds: readonly string[] | null;
  /** Its instance settings; null when the provider declares none and needs no key. */
  instanceSettings: ProviderInstanceSettingsSnapshot | null;
}

/**
 * Reads one provider of this daemon, or null when no provider of that id is configured. The
 * service never reads a secret: the instance settings only say whether a secret holds a value.
 */
export type SlimeAgentProviderLookup = (
  providerId: string,
) => Promise<SlimeAgentProviderEntry | null>;

/** The part of a stored agent record the service reads. It carries no conversation. */
export interface SlimeAgentRecordView {
  id: string;
  labels: Readonly<Record<string, string>>;
  metadata: Readonly<Record<string, JsonValue>>;
  lastStatus: string;
  archivedAt: string | null;
  createdAt: string;
  provider: string;
  /** The model the agent thinks with, as its config or its runtime holds it; null when unset. */
  model: string | null;
  workspaceId: string | null;
}

export interface SlimeAgentWorkspaceInput {
  /** The folder of the Slime; the workspace shows it as its directory. */
  path: string;
  title: string;
  background: boolean;
}

export interface SlimeAgentAgentInput {
  workspaceId: string;
  cwd: string;
  background: boolean;
  title: string;
  labels: Record<string, string>;
  metadata: Record<string, JsonValue>;
  config: {
    provider: string;
    cwd: string;
    model: string;
    systemPrompt: string;
    toolPolicy: ToolPolicy;
  };
}

export interface SlimeAgentServiceDeps {
  providers: SlimeAgentProviderLookup;
  /** The agents of this daemon as they stand: unarchived, live or closed. */
  listAgents: () => Promise<readonly SlimeAgentRecordView[]>;
  /** Creates a directory workspace over a folder and returns its id. */
  createWorkspace: (input: SlimeAgentWorkspaceInput) => Promise<string>;
  /** Creates an agent in a workspace and returns its id. It never carries an initial prompt. */
  createAgent: (input: SlimeAgentAgentInput) => Promise<string>;
  /** Sets the model of an existing agent in place. */
  updateAgentModel: (agentId: string, model: string) => Promise<void>;
  /** Archives an agent of the Slime that no longer matches what the owner picked. */
  archiveAgent: (agentId: string) => Promise<void>;
  paseoHome: string;
  /** The names of the paseo tools the policy of approvals preapproves. */
  toolNames: readonly string[];
}

export interface SlimeAgentEnsureInput {
  providerId?: string;
  model?: string;
  approvals?: SlimeApprovals;
}

/** The payload of the answer, without the request id the session adds. */
export interface SlimeAgentEnsureOutcome {
  agentId: string | null;
  workspaceId: string | null;
  created: boolean;
  providerId: string | null;
  model: string | null;
  approvals: SlimeApprovals;
  readiness: SlimeAgentReadiness;
  error: string | null;
}

export interface SlimeAgentService {
  ensure(input: SlimeAgentEnsureInput): Promise<SlimeAgentEnsureOutcome>;
}

/** The metadata the service writes on the agent it creates, read back from a record. */
interface SlimeAgentMetadata {
  approvals?: SlimeApprovals;
  promptVersion?: number;
}

export function createSlimeAgentService(deps: SlimeAgentServiceDeps): SlimeAgentService {
  return {
    ensure: (input) => ensureAgent(deps, input),
  };
}

async function ensureAgent(
  deps: SlimeAgentServiceDeps,
  input: SlimeAgentEnsureInput,
): Promise<SlimeAgentEnsureOutcome> {
  const requestedProvider = input.providerId?.trim() || SLIME_ASSISTANT_DEFAULT_PROVIDER_ID;
  const requestedModel = input.model?.trim() || SLIME_ASSISTANT_DEFAULT_MODEL;
  const approvals = input.approvals ?? SLIME_ASSISTANT_DEFAULT_APPROVALS;
  // Unproven until the checks pass; a failure of a dependency answers the last state reached.
  let readiness: SlimeAgentReadiness = "provider-missing";
  try {
    // The home of the Slime comes first: the folder and its memory exist from the first call,
    // even when the request then settles for no agent.
    await ensureSlimeHome(deps.paseoHome);
    const provider = await deps.providers(requestedProvider);
    if (!provider) {
      return noAgent(approvals, readiness);
    }
    readiness = "provider-disabled";
    if (!provider.enabled) {
      return noAgent(approvals, readiness);
    }
    readiness = "key-missing";
    if (providerKeyMissing(provider)) {
      return noAgent(approvals, readiness);
    }
    readiness = "model-missing";
    if (!providerServesModel(provider, requestedModel)) {
      return noAgent(approvals, readiness);
    }
    readiness = "ready";
    const record = await pickSlimeAgent(await deps.listAgents());
    if (!record) {
      return await createFreshAgent(deps, {
        providerId: requestedProvider,
        model: requestedModel,
        approvals,
        workspaceId: null,
      });
    }
    return await settleAgent(deps, {
      record,
      requestedProvider,
      requestedModel,
      approvals,
    });
  } catch (error) {
    return {
      agentId: null,
      workspaceId: null,
      created: false,
      providerId: null,
      model: null,
      approvals,
      readiness,
      error: describeError(error),
    };
  }
}

function noAgent(
  approvals: SlimeApprovals,
  readiness: SlimeAgentReadiness,
): SlimeAgentEnsureOutcome {
  return {
    agentId: null,
    workspaceId: null,
    created: false,
    providerId: null,
    model: null,
    approvals,
    readiness,
    error: null,
  };
}

/**
 * The key stands or the provider needs none. The instance settings say which required secret
 * fields are visible and hold nothing; they never say what the secret is. A provider without
 * instance settings (a local one, a CLI login) needs no key at all.
 */
function providerKeyMissing(provider: SlimeAgentProviderEntry): boolean {
  const instance = provider.instanceSettings;
  if (!instance) {
    return false;
  }
  const missing = missingRequiredSecretFields(
    instance.fields,
    instance.values,
    (key) => instance.secretStatus[key] === true,
  );
  return missing.length > 0;
}

/** A closed list must hold the model; a provider without one serves whatever is asked. */
function providerServesModel(provider: SlimeAgentProviderEntry, model: string): boolean {
  return provider.modelIds === null || provider.modelIds.includes(model);
}

/** The live agent that carries the label of the Slime: not archived, not closed, the latest. */
function pickSlimeAgent(records: readonly SlimeAgentRecordView[]): SlimeAgentRecordView | null {
  const live = records.filter(
    (record) =>
      record.archivedAt === null &&
      record.lastStatus !== "closed" &&
      record.labels[SLIME_ASSISTANT_LABEL] !== undefined,
  );
  return live.toSorted((left, right) => right.createdAt.localeCompare(left.createdAt))[0] ?? null;
}

function readSlimeMetadata(
  metadata: Readonly<Record<string, JsonValue>>,
): SlimeAgentMetadata | null {
  const slime = metadata["slime"];
  if (typeof slime !== "object" || slime === null || Array.isArray(slime)) {
    return null;
  }
  const record = slime as Record<string, unknown>;
  const approvals =
    record["approvals"] === "full" || record["approvals"] === "ask"
      ? record["approvals"]
      : undefined;
  const promptVersion =
    typeof record["promptVersion"] === "number" && Number.isFinite(record["promptVersion"])
      ? record["promptVersion"]
      : undefined;
  return {
    ...(approvals !== undefined ? { approvals } : {}),
    ...(promptVersion !== undefined ? { promptVersion } : {}),
  };
}

async function settleAgent(
  deps: SlimeAgentServiceDeps,
  input: {
    record: SlimeAgentRecordView;
    requestedProvider: string;
    requestedModel: string;
    approvals: SlimeApprovals;
  },
): Promise<SlimeAgentEnsureOutcome> {
  const { record, requestedProvider, requestedModel, approvals } = input;
  const metadata = readSlimeMetadata(record.metadata);
  // What is fixed at the creation: the approvals and the prompt. Anything else the owner
  // changed there, or an agent without the metadata of the Slime, is replaced whole.
  if (
    metadata === null ||
    metadata.approvals === undefined ||
    metadata.promptVersion === undefined
  ) {
    return await replaceAgent(deps, { record, requestedProvider, requestedModel, approvals });
  }
  if (metadata.approvals !== approvals || metadata.promptVersion < SLIME_AGENT_PROMPT_VERSION) {
    return await replaceAgent(deps, { record, requestedProvider, requestedModel, approvals });
  }
  const settledApprovals = metadata.approvals;
  const running = record.lastStatus === "running";
  if (record.provider === requestedProvider) {
    if (record.model === requestedModel) {
      return agentOnRecord(record, settledApprovals, "ready");
    }
    if (running) {
      // A turn under way is left alone: the answer says what it runs with now.
      return agentOnRecord(record, settledApprovals, "ready");
    }
    await deps.updateAgentModel(record.id, requestedModel);
    return {
      ...agentOnRecord(record, settledApprovals, "ready"),
      model: requestedModel,
    };
  }
  if (running) {
    return agentOnRecord(record, settledApprovals, "ready");
  }
  // A provider cannot change on an agent in place, and the readiness just proven belongs to
  // the provider the owner asked for: the old agent is archived and a new one takes its place.
  return await replaceAgent(deps, { record, requestedProvider, requestedModel, approvals });
}

/** Archives the agent and creates a new one in its workspace: the folder and its memory stay. */
async function replaceAgent(
  deps: SlimeAgentServiceDeps,
  input: {
    record: SlimeAgentRecordView;
    requestedProvider: string;
    requestedModel: string;
    approvals: SlimeApprovals;
  },
): Promise<SlimeAgentEnsureOutcome> {
  await deps.archiveAgent(input.record.id);
  return await createFreshAgent(deps, {
    providerId: input.requestedProvider,
    model: input.requestedModel,
    approvals: input.approvals,
    workspaceId: input.record.workspaceId,
  });
}

async function createFreshAgent(
  deps: SlimeAgentServiceDeps,
  input: {
    providerId: string;
    model: string;
    approvals: SlimeApprovals;
    workspaceId: string | null;
  },
): Promise<SlimeAgentEnsureOutcome> {
  const dir = slimeHomePaths(deps.paseoHome).dir;
  const workspaceId =
    input.workspaceId ??
    (await deps.createWorkspace({ path: dir, title: SLIME_AGENT_TITLE, background: true }));
  const agentId = await deps.createAgent({
    workspaceId,
    cwd: dir,
    background: true,
    title: SLIME_AGENT_TITLE,
    labels: { [SLIME_ASSISTANT_LABEL]: "true" },
    metadata: {
      slime: { approvals: input.approvals, promptVersion: SLIME_AGENT_PROMPT_VERSION },
    },
    config: {
      provider: input.providerId,
      cwd: dir,
      model: input.model,
      systemPrompt: SLIME_AGENT_PROMPT,
      toolPolicy: slimeToolPolicy(input.approvals, deps.toolNames),
    },
  });
  return {
    agentId,
    workspaceId,
    created: true,
    providerId: input.providerId,
    model: input.model,
    approvals: input.approvals,
    readiness: "ready",
    error: null,
  };
}

function agentOnRecord(
  record: SlimeAgentRecordView,
  approvals: SlimeApprovals,
  readiness: SlimeAgentReadiness,
): SlimeAgentEnsureOutcome {
  return {
    agentId: record.id,
    workspaceId: record.workspaceId,
    created: false,
    providerId: record.provider,
    model: record.model,
    approvals,
    readiness,
    error: null,
  };
}

function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  // One sentence of error, never a stack.
  return message.split("\n")[0]!.slice(0, 500);
}
