import { z } from "zod";

/**
 * The brain of the Slime. The owner talks to the Slime; the Slime is an agent of paseo in its
 * own right, in the background, in a folder of its own under the home of the daemon, on the
 * provider and the model the owner picked. This request finds that agent or creates it, so that
 * every window of every client speaks to the same conversation.
 */

export const SLIME_AGENT_LIMITS = Object.freeze({
  providerIdChars: 200,
  modelChars: 200,
});

/** The label of the agent the Slime thinks with: one live agent carries it on a host. */
export const SLIME_ASSISTANT_LABEL = "slime-assistant";

/** What the Slime thinks with when the owner has not chosen: the provider `zai`, `glm-5.4`. */
export const SLIME_ASSISTANT_DEFAULT_PROVIDER_ID = "zai";
export const SLIME_ASSISTANT_DEFAULT_MODEL = "glm-5.4";

const RequestIdSchema = z.string().min(1).max(200);
const IdSchema = z.string().min(1).max(200);
const ProviderIdSchema = z.string().trim().min(1).max(SLIME_AGENT_LIMITS.providerIdChars);
const ModelSchema = z.string().trim().min(1).max(SLIME_AGENT_LIMITS.modelChars);
const ErrorSchema = z.string().max(2_000).nullable();

/**
 * `full` approves every tool of paseo for the agent of the Slime: it acts on the dashboard
 * without a prompt, and the tools of its provider alone (its shell, its files) still ask.
 * `ask` approves the tools of paseo that only read; the others land in the waiting line.
 */
export const SlimeApprovalsSchema = z.enum(["full", "ask"]);
export type SlimeApprovals = z.infer<typeof SlimeApprovalsSchema>;

/** Whether a model answers when the Slime is asked something. */
export const SlimeAgentReadinessSchema = z.enum([
  "ready",
  // No provider of that id on this host.
  "provider-missing",
  // The provider exists and is turned off.
  "provider-disabled",
  // The provider exists and cannot start: its program is missing or refused.
  "provider-unavailable",
  // The provider exists and has no key: the first prompt would fail.
  "key-missing",
  // The provider exists and does not serve that model.
  "model-missing",
]);
export type SlimeAgentReadiness = z.infer<typeof SlimeAgentReadinessSchema>;

/**
 * Finds the agent of the Slime or creates it. A field left out keeps what the daemon has;
 * on a creation it takes the default. When the agent exists and the request changes what is
 * fixed at its creation (the approvals), the daemon replaces it: the old one is archived and
 * its memory file carries what matters to the new one.
 */
export const SlimeAgentEnsureRequestSchema = z.object({
  type: z.literal("slime.agent.ensure.request"),
  requestId: RequestIdSchema,
  payload: z.object({
    providerId: ProviderIdSchema.optional(),
    model: ModelSchema.optional(),
    approvals: SlimeApprovalsSchema.optional(),
  }),
});
export type SlimeAgentEnsureRequest = z.infer<typeof SlimeAgentEnsureRequestSchema>;

export const SlimeAgentEnsureResponseSchema = z.object({
  type: z.literal("slime.agent.ensure.response"),
  payload: z.object({
    requestId: RequestIdSchema,
    // Null when the daemon could not give the Slime an agent: its provider does not exist.
    agentId: IdSchema.nullable(),
    workspaceId: IdSchema.nullable(),
    // True when this request created the agent.
    created: z.boolean(),
    // What the agent thinks with, as the daemon settled it; null with no agent.
    providerId: ProviderIdSchema.nullable(),
    model: ModelSchema.nullable(),
    approvals: SlimeApprovalsSchema,
    readiness: SlimeAgentReadinessSchema,
    error: ErrorSchema,
  }),
});
export type SlimeAgentEnsureResponse = z.infer<typeof SlimeAgentEnsureResponseSchema>;
