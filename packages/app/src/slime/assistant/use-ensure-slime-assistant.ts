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
 * The ask repeats when the host changes, while the store of this window still holds nothing.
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
  const { settings } = useAppSettings();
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
    if (!enabled || !supportsSlimeAgent || serverId === undefined || client === null) return;
    if (askedHost.current === serverId) return;
    askedHost.current = serverId;
    if (slimeAssistantAgentStore.getState().agent !== null) return;
    void (async () => {
      const outcome = await ensureSlimeAssistant({
        serverId,
        client,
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
    settings.slimeApprovals,
    settings.slimeModel,
    settings.slimeProviderId,
    supportsSlimeAgent,
  ]);
}
