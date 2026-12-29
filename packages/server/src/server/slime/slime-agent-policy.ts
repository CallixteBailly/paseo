import type { SlimeApprovals } from "@getpaseo/protocol/slime/agent";
import type { ToolPolicy, ToolRef } from "@getpaseo/protocol/agent-types";

import { PASEO_MCP_SERVER_NAME } from "../agent/runtime-mcp-config.js";
import { BUILTIN_TOOL_METADATA } from "../agent/tools/tool-metadata.js";

/**
 * The tool policy of the agent of the Slime. It only preapproves the tools of the paseo MCP
 * server: the tools of its provider itself (its shell, its files, its web) stay outside the
 * list, so they still ask through the mode of the provider. Whatever the list leaves out falls
 * to `unmatched`, which stays "ask".
 */

/** The names of every tool of the paseo catalog this daemon serves. */
export function paseoToolNames(): string[] {
  return Object.keys(BUILTIN_TOOL_METADATA);
}

/** True for a name the approvals of `ask` may preapprove: a tool that only reads. */
function isReadOnlyName(name: string): boolean {
  if (name === "schedule_logs") {
    return true;
  }
  return name.startsWith("list_") || name.startsWith("get_") || name.startsWith("inspect_");
}

/** The reference the policy of paseo writes for one of its own tools. */
function paseoToolRef(name: string): ToolRef {
  return { kind: "mcp", server: PASEO_MCP_SERVER_NAME, tool: name };
}

/**
 * `full` preapproves every tool of the paseo catalog: the agent of the Slime acts on the
 * dashboard without a prompt. `ask` preapproves the tools that only read, so it can look
 * around while every action lands in the waiting line.
 */
export function slimeToolPolicy(
  approvals: SlimeApprovals,
  toolNames: readonly string[] = paseoToolNames(),
): ToolPolicy {
  const preapproved =
    approvals === "full"
      ? toolNames.map(paseoToolRef)
      : toolNames.filter(isReadOnlyName).map(paseoToolRef);
  return { preapproved, unmatched: "ask" };
}
