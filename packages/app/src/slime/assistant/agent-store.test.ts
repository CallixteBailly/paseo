import { afterEach, expect, test } from "vitest";
import {
  isSlimeAssistantAgent,
  resetSlimeAssistantAgent,
  slimeAssistantAgentStore,
} from "./agent-store";

afterEach(() => {
  resetSlimeAssistantAgent();
});

test("the agent of the Slime is known by its id alone, and unknown until a window asked", () => {
  expect(slimeAssistantAgentStore.getState().agent).toBeNull();
  expect(isSlimeAssistantAgent("agent-1")).toBe(false);
  expect(isSlimeAssistantAgent(null)).toBe(false);
  expect(isSlimeAssistantAgent(undefined)).toBe(false);

  slimeAssistantAgentStore.setState({
    agent: {
      agentId: "agent-1",
      workspaceId: "ws-1",
      providerId: "zai",
      model: "glm-5.4",
      approvals: "full",
      readiness: "ready",
    },
  });
  expect(isSlimeAssistantAgent("agent-1")).toBe(true);
  expect(isSlimeAssistantAgent("agent-2")).toBe(false);
});

test("a window that goes away forgets the agent it knew", () => {
  slimeAssistantAgentStore.setState({
    agent: {
      agentId: "agent-1",
      workspaceId: null,
      providerId: null,
      model: null,
      approvals: "ask",
      readiness: "provider-missing",
    },
  });
  expect(isSlimeAssistantAgent("agent-1")).toBe(true);

  resetSlimeAssistantAgent();
  expect(slimeAssistantAgentStore.getState().agent).toBeNull();
  expect(isSlimeAssistantAgent("agent-1")).toBe(false);
});
