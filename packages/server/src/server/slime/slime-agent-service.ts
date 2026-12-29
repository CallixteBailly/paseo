import type {
  AgentModelDefinition,
  JsonValue,
  ProviderStatus,
  ToolPolicy,
} from "@getpaseo/protocol/agent-types";
import type { ProviderInstanceSettingsSnapshot } from "@getpaseo/protocol/provider-config";
import { missingRequiredSecretFields } from "@getpaseo/protocol/provider-config";
import {
  SLIME_ASSISTANT_DEFAULT_MODEL,
  SLIME_ASSISTANT_DEFAULT_PROVIDER_ID,
  SLIME_ASSISTANT_LABEL,
  type SlimeAgentReadiness,
  type SlimeApprovals,
} from "@getpaseo/protocol/slime/agent";

import { filterSelectableAgentModels } from "../agent/agent-sdk-types.js";
import { SLIME_AGENT_PROMPT, SLIME_AGENT_PROMPT_VERSION } from "./slime-agent-prompt.js";
import { slimeToolPolicy } from "./slime-agent-policy.js";
import { ensureSlimeHome, slimeHomePaths } from "./slime-home.js";

/**
 * The brain of the Slime, one service per daemon. One request finds the agent the Slime thinks
 * with, or creates it: a background agent in a folder of its own under the home of the daemon,
 * on the provider and the model the owner picked. The requests run one at a time, so two
 * windows asking together cannot each create an agent; the folder and its three files come
 * first, whatever the request then settles. Every failure of a dependency lands in the payload
 * as `error` with `agentId: null`; it never throws at the session that asked.
 */

/** What the agent of the Slime approves by default, as the settings of the client read. */
export const SLIME_ASSISTANT_DEFAULT_APPROVALS: SlimeApprovals = "full";

/** The title of the agent of the Slime, and of the workspace that shows its folder. */
export const SLIME_AGENT_TITLE = "Slime";

/** What the daemon knows of one provider, as the service reads it. It carries no secret. */
export interface SlimeAgentProviderEntry {
  id: string;
  enabled: boolean;
  /** What the read of the provider answered: only "ready" proves that a model answers. */
  status: ProviderStatus;
  /** The sentence the read failed with, when it did. */
  error: string | null;
  /** The models the provider serves, with their aliases; null when it holds no closed list. */
  models: AgentModelDefinition[] | null;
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
  /** Whether a turn of this agent is under way right now, as the manager holds it. */
  isRunning: (agentId: string) => Promise<boolean>;
  /** Whether this workspace stands and is not archived. */
  isWorkspaceActive: (workspaceId: string) => Promise<boolean>;
  /** Creates a directory workspace over a folder and returns its id. */
  createWorkspace: (input: SlimeAgentWorkspaceInput) => Promise<string>;
  /** Creates an agent in a workspace and returns its id. It never carries an initial prompt. */
  createAgent: (input: SlimeAgentAgentInput) => Promise<string>;
  /**
   * Sets the model of an existing agent in place, and returns the text of a warning notice the
   * provider raised, or null when it raised none.
   */
  updateAgentModel: (agentId: string, model: string) => Promise<string | null>;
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

/** What the checks of a provider and a model settled: the readiness, and the sentence of a failure. */
interface ReadinessOutcome {
  readiness: SlimeAgentReadiness;
  error: string | null;
  /** The entry the readiness was read from; null with provider-missing. */
  provider: SlimeAgentProviderEntry | null;
}

export function createSlimeAgentService(deps: SlimeAgentServiceDeps): SlimeAgentService {
  // One request at a time: two concurrent calls would each find no agent, create a workspace
  // and an agent, and the loser of the race would never be reclaimed. Every call chains behind
  // the previous one, whatever its outcome was.
  let tail: Promise<unknown> = Promise.resolve();
  return {
    ensure: (input) => {
      const run = tail.then(() => ensureAgent(deps, input));
      tail = run.catch(() => undefined);
      return run;
    },
  };
}

/** What the request settles the provider on: the request, then the record, then the default. */
function settleRequestedProvider(requested: string, record: SlimeAgentRecordView | null): string {
  if (requested) return requested;
  if (record) return record.provider;
  return SLIME_ASSISTANT_DEFAULT_PROVIDER_ID;
}

/** What the request settles the model on. A record without one keeps null: the default is for
 * a creation, and a null model of an existing agent is what it runs with until a name is asked. */
function settleRequestedModel(
  requested: string,
  record: SlimeAgentRecordView | null,
): string | null {
  if (requested) return requested;
  if (record) return record.model;
  return SLIME_ASSISTANT_DEFAULT_MODEL;
}

/** The model a provider settles a name on: an alias is answered with the id it names. */
function settleModelName(
  provider: SlimeAgentProviderEntry | null,
  model: string | null,
): string | null {
  if (model === null) return null;
  return provider ? resolveModelId(provider, model) : model;
}

async function ensureAgent(
  deps: SlimeAgentServiceDeps,
  input: SlimeAgentEnsureInput,
): Promise<SlimeAgentEnsureOutcome> {
  const requestedProvider = input.providerId?.trim() || "";
  const requestedModel = input.model?.trim() || "";
  const requestedApprovals = input.approvals;
  // Unproven until the checks pass; a failure of a dependency answers the last state reached.
  let readiness: SlimeAgentReadiness = "provider-missing";
  try {
    // The home of the Slime comes first: the folder and its memory exist from the first call,
    // even when the request then settles for no agent.
    await ensureSlimeHome(deps.paseoHome);
    // The record comes first: a field left out keeps what the agent has, so each field settles
    // from the request, then from the record, then from the default.
    const { record, orphans } = await pickSlimeAgent(deps);
    const metadata = record ? readSlimeMetadata(record.metadata) : null;
    const providerId = settleRequestedProvider(requestedProvider, record);
    const model = settleRequestedModel(requestedModel, record);
    const approvals =
      requestedApprovals ?? metadata?.approvals ?? SLIME_ASSISTANT_DEFAULT_APPROVALS;
    const orphanError = await reclaimOrphans(deps, orphans);
    const settled = await readinessOf(deps.providers, providerId, model);
    readiness = settled.readiness;
    const outcome = !record
      ? await settleFresh(deps, {
          providerId,
          model: settleModelName(settled.provider, model) ?? SLIME_ASSISTANT_DEFAULT_MODEL,
          approvals,
          settled,
        })
      : await settleExisting(deps, {
          record,
          metadata,
          providerId,
          model: settleModelName(settled.provider, model),
          approvals,
          settled,
        });
    return withOrphanError(outcome, orphanError);
  } catch (error) {
    return {
      agentId: null,
      workspaceId: null,
      created: false,
      providerId: null,
      model: null,
      approvals: requestedApprovals ?? SLIME_ASSISTANT_DEFAULT_APPROVALS,
      readiness,
      error: describeError(error),
    };
  }
}

/**
 * The orphans of a lost race are reclaimed: one host carries one agent of the Slime. An orphan
 * that cannot be archived is reported and the request goes on: the record itself is fine, and
 * one stuck orphan must not blind every answer.
 */
async function reclaimOrphans(
  deps: SlimeAgentServiceDeps,
  orphans: readonly SlimeAgentRecordView[],
): Promise<string | null> {
  let failure: string | null = null;
  for (const orphan of orphans) {
    try {
      if (!(await deps.isRunning(orphan.id))) {
        await deps.archiveAgent(orphan.id);
      }
    } catch (error) {
      failure = `The orphan agent ${orphan.id} could not be archived: ${describeError(error)}`;
    }
  }
  return failure;
}

/** The sentence of an orphan that could not go: the answer carries it when it has none. */
function withOrphanError(
  outcome: SlimeAgentEnsureOutcome,
  orphanError: string | null,
): SlimeAgentEnsureOutcome {
  return orphanError === null || outcome.error !== null
    ? outcome
    : { ...outcome, error: orphanError };
}

async function settleFresh(
  deps: SlimeAgentServiceDeps,
  input: {
    providerId: string;
    model: string;
    approvals: SlimeApprovals;
    settled: ReadinessOutcome;
  },
): Promise<SlimeAgentEnsureOutcome> {
  if (input.settled.readiness !== "ready") {
    return noAgent(input.approvals, input.settled.readiness, input.settled.error);
  }
  return await createFreshAgent(deps, {
    providerId: input.providerId,
    model: input.model,
    approvals: input.approvals,
    workspaceId: null,
  });
}

/** The cause a readiness names, for the sentence of a refused request. */
function refusalReason(readiness: SlimeAgentReadiness): string {
  switch (readiness) {
    case "provider-missing":
      return "No provider of that id stands on this host";
    case "provider-disabled":
      return "The provider is turned off";
    case "provider-unavailable":
      return "The provider cannot start on this host";
    case "key-missing":
      return "The provider has no key set";
    default:
      return "The provider does not serve that model";
  }
}

/**
 * One sentence for a settled request that was refused: the cause, and what the agent stays
 * on, so a client can tell that its request changed nothing.
 */
function refusalSentence(
  readiness: SlimeAgentReadiness,
  cause: string | null,
  record: SlimeAgentRecordView,
): string {
  const reason = cause ?? refusalReason(readiness);
  const staysOn = record.model ? `${record.provider} / ${record.model}` : record.provider;
  return `${reason}: the agent stays on ${staysOn}.`;
}

async function settleExisting(
  deps: SlimeAgentServiceDeps,
  input: {
    record: SlimeAgentRecordView;
    metadata: SlimeAgentMetadata | null;
    providerId: string;
    model: string | null;
    approvals: SlimeApprovals;
    settled: ReadinessOutcome;
  },
): Promise<SlimeAgentEnsureOutcome> {
  const { record, metadata, providerId, model, approvals, settled } = input;
  // The answer carries what the agent really has, with the readiness of the provider and the
  // model it actually runs with, not the ones the request names.
  const present = await readinessOf(deps.providers, record.provider, record.model);
  const running = await deps.isRunning(record.id);
  const recordApprovals = metadata?.approvals ?? approvals;
  if (settled.readiness !== "ready" || running) {
    // A provider unproven, or a turn under way: nothing is archived, nothing is moved. A
    // refusal names its cause and what stays, so the dropped request is not silent.
    const refusal =
      settled.readiness !== "ready"
        ? refusalSentence(settled.readiness, settled.error, record)
        : null;
    const error = refusal ?? present.error;
    return {
      ...agentOnRecord(record, recordApprovals),
      readiness: present.readiness,
      ...(error ? { error } : {}),
    };
  }
  // What is fixed at the creation: the approvals and the prompt. Anything else the owner
  // changed there, or an agent without the metadata of the Slime, is replaced whole.
  const stale =
    metadata === null ||
    metadata.approvals === undefined ||
    metadata.promptVersion === undefined ||
    metadata.approvals !== approvals ||
    metadata.promptVersion < SLIME_AGENT_PROMPT_VERSION;
  if (stale || record.provider !== providerId) {
    // A provider cannot change on an agent in place, and the readiness just proven belongs
    // to the provider the owner asked for: the old agent goes and a new one takes its place.
    return await replaceAgent(deps, {
      record,
      providerId,
      model,
      approvals,
      recordApprovals,
    });
  }
  if (model !== null && record.model !== model) {
    const warning = await deps.updateAgentModel(record.id, model);
    return {
      ...agentOnRecord(record, approvals),
      model,
      readiness: settled.readiness,
      ...(warning ? { error: warning } : {}),
    };
  }
  return { ...agentOnRecord(record, approvals), readiness: settled.readiness };
}

function noAgent(
  approvals: SlimeApprovals,
  readiness: SlimeAgentReadiness,
  error: string | null,
): SlimeAgentEnsureOutcome {
  return {
    agentId: null,
    workspaceId: null,
    created: false,
    providerId: null,
    model: null,
    approvals,
    readiness,
    error,
  };
}

async function readinessOf(
  providers: SlimeAgentProviderLookup,
  providerId: string,
  model: string | null,
): Promise<ReadinessOutcome> {
  const provider = await providers(providerId);
  if (!provider) {
    return { readiness: "provider-missing", error: null, provider: null };
  }
  if (!provider.enabled) {
    return { readiness: "provider-disabled", error: null, provider };
  }
  // The key comes before the health of the read: a provider that failed because its key is
  // missing must say key-missing, the state the owner can act on, not a refusal to start.
  if (providerKeyMissing(provider)) {
    return { readiness: "key-missing", error: null, provider };
  }
  // A provider that cannot start (its program is missing or refused) carries its own sentence.
  if (provider.status !== "ready") {
    return {
      readiness: "provider-unavailable",
      error: provider.error ?? "The provider cannot start on this host",
      provider,
    };
  }
  // No model means the provider default: it serves whatever it serves until the owner picks.
  if (model !== null && !providerServesModel(provider, model)) {
    return { readiness: "model-missing", error: null, provider };
  }
  return { readiness: "ready", error: null, provider };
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

/**
 * A closed list must hold the model, by id or by alias, and only the models an owner can pick
 * count, as the validator of the daemon reads them. A provider without a closed list serves
 * whatever is asked.
 */
function providerServesModel(provider: SlimeAgentProviderEntry, model: string): boolean {
  const selectable = filterSelectableAgentModels(provider.models ?? undefined);
  if (selectable.length === 0) {
    return true;
  }
  return servedModel(provider, model) !== null;
}

/** The model a provider serves under this name, by id or by alias, or null when none does. */
function servedModel(
  provider: SlimeAgentProviderEntry,
  model: string,
): AgentModelDefinition | null {
  return (
    filterSelectableAgentModels(provider.models ?? undefined).find(
      (candidate) => candidate.id === model || candidate.aliases?.includes(model) === true,
    ) ?? null
  );
}

/** The id the provider settles a model name on: an alias is answered with the id it names. */
function resolveModelId(provider: SlimeAgentProviderEntry, model: string): string {
  return servedModel(provider, model)?.id ?? model;
}

/**
 * The unarchived record that carries the label of the Slime, whatever its stored status says: a
 * restart that interrupted a turn stores a closed record that the next prompt wakes again. The
 * latest stands, by creation time then by id; the others come back as orphans to archive.
 */
async function pickSlimeAgent(
  deps: SlimeAgentServiceDeps,
): Promise<{ record: SlimeAgentRecordView | null; orphans: SlimeAgentRecordView[] }> {
  const live = (await deps.listAgents()).filter(
    (record) => record.archivedAt === null && record.labels[SLIME_ASSISTANT_LABEL] !== undefined,
  );
  if (live.length === 0) {
    return { record: null, orphans: [] };
  }
  const ordered = live.toSorted(
    (left, right) =>
      left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
  );
  const record = ordered[ordered.length - 1]!;
  return { record, orphans: ordered.slice(0, -1) };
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

/**
 * Archives the agent and creates a new one in its workspace: the folder and its memory stay.
 * The new stand is prepared before the old one goes: a workspace that cannot be created
 * leaves the old agent in place, never archived then failed.
 */
async function replaceAgent(
  deps: SlimeAgentServiceDeps,
  input: {
    record: SlimeAgentRecordView;
    providerId: string;
    model: string | null;
    approvals: SlimeApprovals;
    recordApprovals: SlimeApprovals;
  },
): Promise<SlimeAgentEnsureOutcome> {
  const workspaceId = await settleWorkspace(deps, input.record.workspaceId);
  // A turn can start while the stand is built: running is read again right before the
  // archive, so a beginning turn is never cancelled.
  if (await deps.isRunning(input.record.id)) {
    const present = await readinessOf(deps.providers, input.record.provider, input.record.model);
    return {
      ...agentOnRecord(input.record, input.recordApprovals),
      readiness: present.readiness,
      ...(present.error ? { error: present.error } : {}),
    };
  }
  await deps.archiveAgent(input.record.id);
  return createAgentIn(deps, {
    providerId: input.providerId,
    model: input.model ?? SLIME_ASSISTANT_DEFAULT_MODEL,
    approvals: input.approvals,
    workspaceId,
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
  const workspaceId = await settleWorkspace(deps, input.workspaceId);
  return createAgentIn(deps, { ...input, workspaceId });
}

/** The workspace the next agent takes: the one it had while it still stands, else a new one. */
async function settleWorkspace(
  deps: SlimeAgentServiceDeps,
  workspaceId: string | null,
): Promise<string> {
  if (workspaceId !== null && (await deps.isWorkspaceActive(workspaceId))) {
    return workspaceId;
  }
  return deps.createWorkspace({
    path: slimeHomePaths(deps.paseoHome).dir,
    title: SLIME_AGENT_TITLE,
    background: true,
  });
}

async function createAgentIn(
  deps: SlimeAgentServiceDeps,
  input: {
    providerId: string;
    model: string;
    approvals: SlimeApprovals;
    workspaceId: string;
  },
): Promise<SlimeAgentEnsureOutcome> {
  const dir = slimeHomePaths(deps.paseoHome).dir;
  const agentId = await deps.createAgent({
    workspaceId: input.workspaceId,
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
    workspaceId: input.workspaceId,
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
): SlimeAgentEnsureOutcome {
  return {
    agentId: record.id,
    workspaceId: record.workspaceId,
    created: false,
    providerId: record.provider,
    model: record.model,
    approvals,
    readiness: "ready",
    error: null,
  };
}

function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  // One sentence of error, never a stack.
  return message.split("\n")[0]!.slice(0, 500);
}
