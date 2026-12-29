import { describe, expect, test } from "vitest";

import { BUILTIN_TOOL_METADATA } from "../agent/tools/tool-metadata.js";
import { PASEO_MCP_SERVER_NAME } from "../agent/runtime-mcp-config.js";
import { slimeToolPolicy } from "./slime-agent-policy.js";

const TOOL_NAMES = Object.keys(BUILTIN_TOOL_METADATA);

function preapprovedTools(policy: ReturnType<typeof slimeToolPolicy>): string[] {
  return policy.preapproved
    .filter((ref) => ref.kind === "mcp" && ref.server === PASEO_MCP_SERVER_NAME)
    .map((ref) => (ref.kind === "mcp" ? ref.tool : ""));
}

function isReadOnly(name: string): boolean {
  return (
    name === "schedule_logs" ||
    name.startsWith("list_") ||
    name.startsWith("get_") ||
    name.startsWith("inspect_")
  );
}

describe("the policy of approvals of the Slime", () => {
  test("full preapproves every tool of the catalog, each as a tool of the paseo server", () => {
    const policy = slimeToolPolicy("full");
    const tools = preapprovedTools(policy);
    expect(tools).toEqual(expect.arrayContaining(TOOL_NAMES));
    expect(new Set(tools).size).toBe(tools.length);
    expect(tools).toHaveLength(TOOL_NAMES.length);
    // Whatever the mode of the provider raises, the policy itself leaves it to ask.
    expect(policy.unmatched).toBe("ask");
    expect(policy.denyMessage).toBeUndefined();
  });

  test("ask preapproves the tools that only read, and never one that acts", () => {
    const policy = slimeToolPolicy("ask");
    const tools = preapprovedTools(policy);
    const expected = TOOL_NAMES.filter(isReadOnly);
    expect(new Set(tools)).toEqual(new Set(expected));
    expect(tools).toHaveLength(expected.length);
    for (const name of TOOL_NAMES) {
      const acts =
        name.startsWith("create_") ||
        name.startsWith("send_") ||
        name.startsWith("cancel_") ||
        name.startsWith("archive_") ||
        name.startsWith("kill_") ||
        name.startsWith("delete_") ||
        name === "respond_to_permission";
      if (acts) {
        expect(tools.includes(name)).toBe(false);
      }
    }
    expect(policy.unmatched).toBe("ask");
  });

  test("the reads of the catalog are exactly the names of list_, get_ and inspect_, with schedule_logs", () => {
    const expected = TOOL_NAMES.filter(
      (name) =>
        name.startsWith("list_") ||
        name.startsWith("get_") ||
        name.startsWith("inspect_") ||
        name === "schedule_logs",
    );
    const tools = preapprovedTools(slimeToolPolicy("ask"));
    expect(tools).toEqual(expect.arrayContaining(expected));
    expect(tools).toHaveLength(expected.length);
  });

  test("a narrowed catalog builds both lists from the names it is given", () => {
    const names = ["list_agents", "create_agent", "schedule_logs"];
    expect(preapprovedTools(slimeToolPolicy("full", names))).toEqual(names);
    expect(preapprovedTools(slimeToolPolicy("ask", names))).toEqual([
      "list_agents",
      "schedule_logs",
    ]);
  });
});
