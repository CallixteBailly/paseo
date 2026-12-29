import { useEffect, useRef } from "react";
import { useAppSettings } from "@/hooks/use-settings";
import { useHostFeature } from "@/runtime/host-features";
import { useSessionStore } from "@/stores/session-store";
import { slimeAssistantAgentStore } from "./agent-store";
import { ensureSlimeAssistant, type SlimeEnsureOutcome } from "./assistant-client";
import { startSlimeAssistantFollow } from "./slime-assistant-follow";

/**
 * Asks the host for the agent of the Slime once in the background, through
 * `ensureSlimeAssistant`, so a window learns the agent without an order. The quick view asks on
 * its mount; the widget asks on its mount too, because a voice window whose quick view never
 * opens must know the agent to tell the replies of the Slime from the replies of the sessions.
 * The ask repeats when the host changes, while the store of this window holds no agent of that
 * host, and it waits for the settings to be loaded: an ask that may create the agent carries
 * the approvals, and a lost race must never create one with the defaults over a choice made.
 * Learning the agent also starts the follow of its stream, for the life of the window: a
 * background agent sends its events to the subscribers of its timeline alone.
 */
export function useEnsureSlimeAssistant(input: {
  /** The host to ask: the first of the window, as the composer and the drawer read it. */
  serverId: string | undefined;
  /** False while the caller is not drawn at all. */
  enabled?: boolean;
  /** What the background ask answered; the quick view holds the readiness it names. */
  onOutcome?: (outcome: SlimeEnsureOutcome) => void;
}): void {
  const { settings, isLoading } = useAppSettings();
  const enabled = input.enabled ?? true;
  const supportsSlimeAgent = useHostFeature(input.serverId, "slimeAgent");
  const client = useSessionStore((state) =>
    input.serverId === undefined ? null : (state.sessions[input.serverId]?.client ?? null),
  );
  const outcomeRef = useRef(input.onOutcome);
  outcomeRef.current = input.onOutcome;
  // The follow of the stream of the agent: shared by every caller of this window, counted.
  useEffect(() => startSlimeAssistantFollow(), []);
  // The host already asked, so its answer is waited on and the ask is not repeated at each draw.
  const askedHost = useRef<string | null>(null);
  useEffect(() => {
    const serverId = input.serverId;
    if (!enabled || isLoading || !supportsSlimeAgent || serverId === undefined || client === null) {
      return;
    }
    if (askedHost.current === serverId) return;
    // An agent another host gave is not an answer for this one: the host is asked for its own.
    const known = slimeAssistantAgentStore.getState().agent;
    if (known !== null && known.serverId === serverId) return;
    askedHost.current = serverId;
    void (async () => {
      const outcome = await ensureSlimeAssistant({
        serverId,
        client,
        // The ask may create the agent, so it carries the approvals the owner picked.
        settings: {
          providerId: settings.slimeProviderId,
          model: settings.slimeModel,
          approvals: settings.slimeApprovals,
        },
      });
      outcomeRef.current?.(outcome);
    })();
  }, [
    client,
    enabled,
    input.serverId,
    isLoading,
    settings.slimeApprovals,
    settings.slimeModel,
    settings.slimeProviderId,
    supportsSlimeAgent,
  ]);
}
