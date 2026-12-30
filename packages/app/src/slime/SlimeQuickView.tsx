import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from "react";
import { ScrollView, Text, View, type TextStyle } from "react-native";
import { useTranslation } from "react-i18next";
import { useRouter, type Href } from "expo-router";
import { StyleSheet } from "react-native-unistyles";
import { useStore } from "zustand";
import type { SlimeRoutineItem, SlimeVoiceState } from "@getpaseo/protocol/slime/types";
import type { SlimeAgentReadiness } from "@getpaseo/protocol/slime/agent";
import type {
  AgentPermissionRequest,
  AgentPermissionResponse,
} from "@getpaseo/protocol/agent-types";
import { SLIME_PALETTE } from "@getpaseo/protocol/slime/chibis";
import {
  slimeStatusDotToneOf,
  slimeStatusOf,
  type SlimeStatusDotTone,
} from "@getpaseo/protocol/slime/status";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { useMenuTrigger } from "@/components/ui/menu";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { FormTextInput } from "@/components/ui/form-field";
import { createControlGeometry } from "@/components/ui/control-geometry";
import { lucideIcon } from "@/components/ui/icon";
import Mic from "lucide-react-native/icons/mic";
import { isWeb } from "@/constants/platform";
import type { Theme } from "@/styles/theme";
import { getDesktopHost } from "@/desktop/host";
import { useFloatingSlimeVisible } from "@/desktop/slime";
import { useHostQuery } from "@/data/host-query";
import { dictationStore, type DictationStore } from "@/dictation";
import { LANGUAGE_OPTIONS, nativeLanguageName, parseAppLanguage } from "@/i18n/locales";
import type { AppLanguage, SupportedLocale } from "@/i18n/locales";
import { useAppSettings } from "@/hooks/use-settings";
import { useHostFeature } from "@/runtime/host-features";
import { useHosts } from "@/runtime/host-runtime";
import { useDraftStore } from "@/stores/draft-store";
import { NEW_WORKSPACE_DRAFT_KEY, buildDraftStoreKey, generateDraftId } from "@/stores/draft-keys";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { useSessionStore } from "@/stores/session-store";
import { idleDurationOf, idleDurationText } from "@/projects/projects-overview-model";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { permissionRequestTitle } from "@/agent-stream/permission-title";
import {
  buildHostAgentDetailRoute,
  buildHostWorkspaceOpenRoute,
  buildNewWorkspaceRoute,
  buildSchedulesRoute,
  buildSettingsSectionRoute,
} from "@/utils/host-routes";
import { formatNextRun } from "@/utils/schedule-format";
import { useVoiceOptional } from "@/contexts/voice-context";
import {
  isSlimeAssistantAgent,
  slimeAssistantAgentStore,
  useSlimeAssistantAgent,
} from "./assistant/agent-store";
import { slimeAssistantFollowStore } from "./assistant/slime-assistant-follow";
import {
  askSlimeAssistant,
  ensureSlimeAssistant,
  slimeReadinessSentence,
  type SlimeEnsureOutcome,
} from "./assistant/assistant-client";
import { useEnsureSlimeAssistant } from "./assistant/use-ensure-slime-assistant";
import { deriveSlimeState, type SlimeAgentInput } from "./derive-slime-state";
import { isListeningDictationCapture, slimeVoiceStateOf } from "./use-slime-state";
import { speechLangOf } from "./slime-language";
import { slimeStatusSentenceOf } from "./slime-status-sentence";
import { subscribeAssistantReplies } from "./slime-transcripts";
import { quickViewOrderTarget, quickViewWorkspaceInputs } from "./quick-view-model";
import type { QuickViewWorkspaceInput } from "./quick-view-model";
import { stopReading } from "./quick-view-reading";
import { slimeTalk } from "./assistant/talk";
import type { TalkController } from "./assistant/talk-controller";
import {
  quickViewBands,
  quickViewIdentity,
  readableAvatarIdOf,
  type QuickViewIdentity,
  type QuickViewPermissionRequestInput,
  type SlimeConversationBandRow,
  type SlimeTaskBandRow,
  type SlimeWaitingRow,
} from "./quick-view-bands";

/**
 * The quick view of the Slime (spec 4.5), drawn like the one of its model: a band that says who
 * it is (the chibi worn, the language it speaks, its status, its last reply), one column that
 * reads from head to foot (what waits for an answer first, then the conversations, then the
 * automatic tasks), and a composer docked at the foot that hands a new order to the brain of
 * the Slime when the host carries one, and to the New workspace flow otherwise, with the talked
 * or typed text. It closes when the main window opens a page. On the surface of the floating
 * window, a command that opens something opens it in a main window and the floating window
 * stays on its surface.
 */

export interface SlimeQuickViewProps {
  /** The agents of every server, as the session store holds them. */
  agents: readonly (SlimeAgentInput & { serverId: string })[];
  /** The schedules of every server. */
  routines: readonly SlimeRoutineItem[];
  /** The moment the rows are computed at, as an ISO string. */
  now?: string;
  /** The surface of the floating window: its commands open in a main window, not in this one. */
  surface?: boolean;
  /** The dictations of the app: the singleton, unless a test hands a typed fake. */
  dictation?: DictationStore;
  /** The talk the microphone button drives: the one of this window, unless a test hands one. */
  talk?: TalkController;
  onClose: () => void;
}

/** The tail of a conversation of the middle band, as its group words it. */
const STATUS_KEYS: Record<SlimeConversationBandRow["group"], string> = {
  running: "slime.status.running",
  waiting: "slime.status.waiting",
  failed: "slime.status.error",
};

/** The dots of the rows, in the palette of the registry: the same on every theme. */
const ROW_DOTS: Record<SlimeConversationBandRow["group"], string> = {
  running: SLIME_PALETTE.yellow,
  waiting: SLIME_PALETTE.grey,
  failed: SLIME_PALETTE.red,
};
const WAITING_DOT = SLIME_PALETTE.yellow;
const TASK_DOT = SLIME_PALETTE.grey;

/** The languages the chip of language offers: the same choices as the menu of the companion. */
const LANGUAGE_CHOICES = LANGUAGE_OPTIONS.filter((option) => option.value !== "system");

const CloseGlyph = lucideIcon("close");

/**
 * Opens a route of the app. On the surface of the floating window, through the bridge only: a main
 * window (the one the owner works in) navigates itself, and the floating window never leaves its
 * surface, not even when the bridge refuses the route or fails: a route the main process refused
 * is not handed to the router, which would read `//host` as an address outside the app, and the
 * surface has no way back once navigated. Outside the desktop the quick view keeps the router of
 * its own window, as does an older shell (COMPAT(slimeWindow)) in a window that is not the surface.
 */
function useQuickViewRouteOpener(surface: boolean): (route: string) => void {
  const router = useRouter();
  return useCallback(
    (route: string) => {
      if (surface) {
        const navigateMainWindow = getDesktopHost()?.slime?.navigateMainWindow;
        if (typeof navigateMainWindow === "function") {
          void navigateMainWindow(route).catch(() => undefined);
        }
        return;
      }
      router.push(route as Href);
    },
    [router, surface],
  );
}

/**
 * The route that opens an agent in a window that did not compute it: the workspace route with
 * the agent as its open intent when the session store knows the workspace of the agent, the
 * deep link route otherwise, and the window that takes the route resolves the agent on its own.
 */
function agentRouteOf(row: SlimeConversationBandRow | SlimeWaitingRow): string {
  const session = useSessionStore.getState().sessions[row.serverId];
  const agent = session?.agents.get(row.agentId) ?? session?.agentDetails.get(row.agentId);
  return buildHostAgentDetailRoute(row.serverId, row.agentId, agent?.workspaceId);
}

/**
 * The last final reply of a turn, for the band of identity. A keeper at the scale of this module
 * holds the one subscription of the window: it starts at the first mount of the drawer and stays
 * for the life of the window (a companion is a window of its own, a main window another), so a
 * reply heard while the drawer is closed is kept, and the next opening shows it. Every mount of
 * the drawer reads the keeper; closing the drawer leaves the subscription in place. The reading
 * of the Slime (plan D2) carries the whole life of the voice; its wiring meets this drawer
 * through `quick-view-reading.ts` when the two branches meet.
 */
let lastReplyHeard: string | null = null;
let unsubscribeReplies: (() => void) | null = null;
const replyReaders = new Set<(reply: string) => void>();

function useLastSlimeReply(): string | null {
  const [reply, setReply] = useState(lastReplyHeard);
  useEffect(() => {
    replyReaders.add(setReply);
    if (unsubscribeReplies === null) {
      unsubscribeReplies = subscribeAssistantReplies({
        onReply: (text, from) => {
          // Only the brain of the Slime speaks in the band of identity: the replies of the
          // sessions belong to their conversations, never to the Slime itself.
          if (!isSlimeAssistantAgent(from.agentId)) return;
          lastReplyHeard = text;
          for (const reader of replyReaders) reader(text);
        },
      });
    }
    return () => {
      replyReaders.delete(setReply);
    };
  }, []);
  return reply;
}

/** What the drawer holds of an ask: a readiness that says why no model answers, or nothing. */
function readinessOfOutcome(outcome: SlimeEnsureOutcome): SlimeAgentReadiness | null {
  if (outcome.readiness === "ready") return null;
  return outcome.readiness;
}

/** The voice the band reads: the thinking of the brain's turn stays under the voice itself. */
function bandVoiceOf(baseVoice: SlimeVoiceState, brainThinking: boolean): SlimeVoiceState {
  if (brainThinking && baseVoice === "idle") return "thinking";
  return baseVoice;
}

/**
 * The label of the chibi worn, in the language of the app: the word of the registry when it has
 * one, the id made readable otherwise.
 */
function avatarLabelOf(
  avatarId: string,
  exists: (key: string) => boolean,
  translate: (key: string) => string,
): string | null {
  const key = `settings.slime.avatar.names.${avatarId}`;
  if (exists(key)) return translate(key);
  return null;
}

/**
 * The row of the Slime itself in the band that waits, while a permission holds it back: a
 * background agent raises no attention, so this row is the only way the owner would ever know.
 * The host is the one the follow subscribed to, and the row reads as the chibi worn.
 */
function slimeWaitingRowOf(
  slimeAgent: ReturnType<typeof useSlimeAssistantAgent>,
  follow: { serverId: string | null; pendingPermissions: { length: number } },
  serverId: string | undefined,
  chibiName: string,
  nowIso: string,
): (SlimeAgentInput & { serverId: string; detail: null }) | null {
  const waitingServerId = follow.serverId ?? serverId;
  if (slimeAgent === null || waitingServerId === undefined) return null;
  if (follow.pendingPermissions.length === 0) return null;
  return {
    id: slimeAgent.agentId,
    status: "idle",
    title: chibiName,
    lastActivityAt: nowIso,
    pendingPermissions: follow.pendingPermissions.length,
    archived: false,
    serverId: waitingServerId,
    detail: null,
  };
}

/**
 * The facts of the brain of the Slime the drawer reads: the agent this window knows, what its
 * stream carries, the row of the Slime itself while a permission of its own waits, and the
 * sentence of the readiness the band shows: the last ask that found no model, else the
 * readiness of the agent in the store, so a close and a reopen shows it again.
 */
function useSlimeBrainFacts(input: {
  serverId: string | undefined;
  chibiName: string;
  nowIso: string;
  refusedReadiness: SlimeAgentReadiness | null;
}): {
  slimeAgent: ReturnType<typeof useSlimeAssistantAgent>;
  brainAgents: Array<SlimeAgentInput & { serverId: string; detail: null }>;
  turnRunning: boolean;
  waitingCount: number;
  shownReadiness: SlimeAgentReadiness | null;
} {
  const slimeAgent = useSlimeAssistantAgent();
  // Primitive selections: a write of the follow that changes none of the facts draws nothing.
  const followServerId = useStore(slimeAssistantFollowStore, (state) => state.serverId);
  const followPendingCount = useStore(
    slimeAssistantFollowStore,
    (state) => state.pendingPermissions.length,
  );
  const followTurnRunning = useStore(slimeAssistantFollowStore, (state) => state.turnRunning);
  const waitingRow = slimeWaitingRowOf(
    slimeAgent,
    { serverId: followServerId, pendingPermissions: { length: followPendingCount } },
    input.serverId,
    input.chibiName,
    input.nowIso,
  );
  const storedReadiness = slimeAgent === null ? null : slimeAgent.readiness;
  const shownReadiness =
    input.refusedReadiness ?? (storedReadiness !== "ready" ? storedReadiness : null);
  return {
    slimeAgent,
    brainAgents: waitingRow === null ? [] : [waitingRow],
    turnRunning: followTurnRunning,
    waitingCount: followPendingCount,
    shownReadiness,
  };
}

/** A minimal read of one session's permissions, for the readers below. */
interface SessionPermissions {
  pendingPermissions?: Map<string, { agentId: string; request: AgentPermissionRequest }>;
}

/** The requests that wait, by agent id, in the order the store keeps them, one line each. */
function readPermissionRequests(): Map<string, QuickViewPermissionRequestInput[]> {
  const byAgent = new Map<string, QuickViewPermissionRequestInput[]>();
  const sessions = useSessionStore.getState().sessions as Record<string, SessionPermissions>;
  for (const session of Object.values(sessions)) {
    for (const permission of session.pendingPermissions?.values() ?? []) {
      const list = byAgent.get(permission.agentId) ?? [];
      if (list.length === 0) byAgent.set(permission.agentId, list);
      list.push({
        requestId: permission.request.id,
        text: permissionRequestTitle(permission.request) ?? null,
        kind: permission.request.kind,
      });
    }
  }
  // What waits on the brain of the Slime is kept by the follow of its stream, never by the
  // sessions: paseo raises no attention for a background agent, so nobody else holds it.
  const brain = slimeAssistantAgentStore.getState().agent;
  const pending = slimeAssistantFollowStore.getState().pendingPermissions;
  if (brain !== null && pending.length > 0) {
    byAgent.set(
      brain.agentId,
      pending.map((entry) => ({
        requestId: entry.requestId,
        text: permissionRequestTitle(entry.request) ?? null,
        kind: entry.request.kind,
      })),
    );
  }
  return byAgent;
}

/** The id of the first request an agent waits on, read when the press lands. */
function firstPendingRequestIdOf(serverId: string, agentId: string): string | null {
  const session = useSessionStore.getState().sessions[serverId] as SessionPermissions | undefined;
  for (const permission of session?.pendingPermissions?.values() ?? []) {
    if (permission.agentId === agentId) return permission.request.id;
  }
  // The waiting of the Slime's own agent is held by the follow of its stream instead.
  if (isSlimeAssistantAgent(agentId)) {
    const pending = slimeAssistantFollowStore.getState().pendingPermissions;
    return pending[0]?.requestId ?? null;
  }
  return null;
}

/**
 * Answers the first request a conversation waits on, the way the chat of an agent does: an allow
 * that lets this request through once (never "always"), or the refusal. A request being answered
 * takes no second press, and a press that never reaches the host is logged, as the chat logs it.
 * The row then shows the next request when the store takes the answer in.
 */
function usePermissionAnswerer(): (serverId: string, agentId: string, allow: boolean) => void {
  const inFlight = useRef<Set<string>>(new Set());
  return useCallback((serverId: string, agentId: string, allow: boolean) => {
    const requestId = firstPendingRequestIdOf(serverId, agentId);
    if (requestId === null) return;
    if (inFlight.current.has(requestId)) return;
    const client = useSessionStore.getState().sessions[serverId]?.client ?? null;
    if (client === null) return;
    const response: AgentPermissionResponse = allow
      ? { behavior: "allow" }
      : { behavior: "deny", message: "Denied by user" };
    inFlight.current.add(requestId);
    void client
      .respondToPermissionAndWait(agentId, requestId, response, 15000)
      .catch((error: unknown) => {
        console.error("[SlimeQuickView] Failed to respond to permission:", error);
      })
      .finally(() => {
        inFlight.current.delete(requestId);
      });
  }, []);
}

/**
 * The line of detail of a conversation: its project, or its last activity in words for one that
 * does not run. A conversation that runs and has no name of project reads nothing: its row
 * already says Running, and an idleness line would say the opposite.
 */
function conversationDetailOf(
  agent: SlimeAgentInput & { serverId: string },
  nowMs: number,
  t: (key: string, options?: Record<string, unknown>) => string,
): string | null {
  const session = useSessionStore.getState().sessions[agent.serverId];
  const stored = session?.agents.get(agent.id) ?? session?.agentDetails.get(agent.id);
  const workspaceId = stored?.workspaceId;
  const project = workspaceId === undefined ? null : session?.workspaces?.get(workspaceId);
  const projectName = project?.projectDisplayName ?? null;
  if (projectName !== null && projectName !== "") return projectName;
  if (agent.status === "running") return null;
  const activityAt = Date.parse(agent.lastActivityAt);
  if (Number.isNaN(activityAt)) return null;
  return idleDurationText(idleDurationOf(Math.max(0, nowMs - activityAt)), t);
}

function taskLineHint(
  task: { nextRunAt: string | null; outcome: SlimeRoutineItem["outcome"] },
  t: (key: string) => string,
): string {
  if (task.nextRunAt !== null) return formatNextRun(task.nextRunAt);
  if (task.outcome === null) return "";
  return t(`slime.outcome.${task.outcome}`);
}

export function SlimeQuickView({
  agents,
  routines,
  now,
  surface = false,
  dictation = dictationStore,
  talk,
  onClose,
}: SlimeQuickViewProps) {
  const { t, i18n } = useTranslation();
  const { settings, updateSettings } = useAppSettings();
  const openRoute = useQuickViewRouteOpener(surface);
  const answerPermission = usePermissionAnswerer();
  const lastReply = useLastSlimeReply();
  const pickLanguage = useCallback(
    (language: AppLanguage) => {
      void updateSettings({ language });
    },
    [updateSettings],
  );

  const nowIso = now ?? new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  const hosts = useHosts();
  const hasHost = hosts.length > 0;
  const serverId = hosts[0]?.serverId;
  // The name of the chibi worn, for the row of the Slime itself in the band that waits.
  const avatarLabel = avatarLabelOf(settings.slimeAvatar, (key) => i18n.exists(key), t);
  const chibiName = avatarLabel ?? readableAvatarIdOf(settings.slimeAvatar);
  // What the last ask of the brain answered when no model was there: the sentence stays in the
  // band of identity, with its way to the settings of the Slime, until the next ask answers
  // ready or the store learns a model that answers.
  const [readiness, setReadiness] = useState<SlimeAgentReadiness | null>(null);
  // The brain of the Slime, as this window knows it, and what its stream carries: a background
  // agent sends its turn events and its permissions to the subscribers of its timeline alone.
  // An ask that found no model answers in the store too: a window that closed and reopened the
  // drawer (the fallback flow closed it) shows the sentence again, without asking twice.
  const { slimeAgent, brainAgents, turnRunning, waitingCount, shownReadiness } = useSlimeBrainFacts(
    { serverId, chibiName, nowIso, refusedReadiness: readiness },
  );
  // The host that gives the Slime its agent is asked once in the background on the mount, so
  // the last reply and the conversation of the Slime show before any order is written.
  useEnsureSlimeAssistant({
    serverId,
    onOutcome: (outcome) => setReadiness(readinessOfOutcome(outcome)),
  });
  // The requests that wait are read at each draw: the agents the drawer is handed change when a
  // request arrives or is answered, and the store is read afresh then.
  const permissionRequests = readPermissionRequests();

  // The brain of the Slime is never one of the sessions the drawer reports: whatever the parent
  // hands in, its agent is left out of the bands, the counts and the derivation.
  const visibleAgents = useMemo(
    () => agents.filter((agent) => !isSlimeAssistantAgent(agent.id)),
    [agents],
  );

  const bands = quickViewBands({
    agents: visibleAgents
      .map((agent) => ({
        ...agent,
        detail: conversationDetailOf(agent, nowMs, t),
      }))
      .concat(brainAgents),
    permissionRequests,
    tasks: routines.map(
      (routine): SlimeTaskBandRow => ({
        scheduleId: routine.scheduleId,
        title: routine.title,
        nextRunAt: routine.nextRunAt,
        detail: taskLineHint(routine, t),
      }),
    ),
    now: nowIso,
  });

  // The status of the band of identity is the sentence the line of the companion says, read
  // from the same derivation: the voice first, then the approvals, then what runs. The drawer
  // derives it from the agents it is handed, so a surface that passes the rows alone still
  // reads the same facts. A turn of the brain of the Slime wears thinking under the voice, and
  // never over a permission of its own: what waits on its owner has to be the thing it shows.
  const voice = useVoiceOptional();
  // The open ear of the wake word is not a dictation the Slime listens with.
  const isDictating = useStore(dictation, (state) =>
    isListeningDictationCapture(state.activeCaptureTargetKey),
  );
  const baseVoice = slimeVoiceStateOf(voice?.phase ?? "disabled", isDictating);
  const derived = deriveSlimeState({
    agents: visibleAgents.concat(brainAgents),
    voice: bandVoiceOf(baseVoice, turnRunning && waitingCount === 0),
    schedules: [],
    ready: true,
  });
  const statusText = hasHost
    ? slimeStatusSentenceOf(slimeStatusOf(derived), t)
    : t("slime.surface.status.waitingForHost");
  const statusTone = slimeStatusDotToneOf(derived.mood);

  const languageOption = LANGUAGE_OPTIONS.find((option) => option.value === i18n.language);
  const identity = quickViewIdentity({
    avatarId: settings.slimeAvatar,
    avatarLabel,
    languageTag: speechLangOf(i18n.language),
    languageName: languageOption === undefined ? null : t(languageOption.labelKey),
    statusText,
    lastReply,
  });
  const activeLanguage = parseAppLanguage(i18n.language);

  const openAgent = useCallback(
    (row: SlimeConversationBandRow | SlimeWaitingRow) => {
      onClose();
      if (surface) {
        openRoute(agentRouteOf(row));
        return;
      }
      navigateToAgent({ serverId: row.serverId, agentId: row.agentId });
    },
    [onClose, openRoute, surface],
  );

  const openSchedules = useCallback(() => {
    onClose();
    openRoute(buildSchedulesRoute());
  }, [onClose, openRoute]);

  const identityBand = (
    <SlimeIdentityBand
      identity={identity}
      statusTone={statusTone}
      activeLanguage={activeLanguage}
      pickLanguage={pickLanguage}
      readiness={shownReadiness}
      slimeAgent={slimeAgent}
      serverId={serverId}
      surface={surface}
      openRoute={openRoute}
      onClose={onClose}
    />
  );

  const groups = (
    <>
      <View style={styles.group}>
        <Text style={styles.groupTitle} testID="slime-quick-view-title-waiting">
          {t("slime.quickView.waiting")}
          {bands.waiting.count > 0 ? ` (${bands.waiting.count})` : ""}
        </Text>
        {bands.waiting.rows.length === 0 ? (
          <Text style={styles.empty}>{t("slime.quickView.nothingAsked")}</Text>
        ) : (
          bands.waiting.rows.map((row) => (
            <WaitingRow
              key={`${row.serverId}:${row.agentId}`}
              row={row}
              openLabel={t("slime.quickView.untitledConversation")}
              allowLabel={t("slime.quickView.allow")}
              refuseLabel={t("slime.quickView.refuse")}
              untitledRequestLabel={t("slime.quickView.untitledRequest")}
              onOpen={openAgent}
              onAnswer={answerPermission}
            />
          ))
        )}
      </View>
      <View style={styles.group}>
        <Text style={styles.groupTitle} testID="slime-quick-view-title-conversations">
          {t("slime.quickView.conversations")}
          {bands.conversations.count > 0 ? ` (${bands.conversations.count})` : ""}
        </Text>
        {bands.conversations.rows.length === 0 ? (
          <Text style={styles.empty}>{t("slime.quickView.emptyConversations")}</Text>
        ) : (
          bands.conversations.rows.map((row) => (
            <ConversationRow
              key={`${row.serverId}:${row.agentId}`}
              row={row}
              openLabel={t("slime.quickView.untitledConversation")}
              statusLabel={t(STATUS_KEYS[row.group])}
              onOpen={openAgent}
            />
          ))
        )}
      </View>
      <View style={styles.group}>
        <Text style={styles.groupTitle} testID="slime-quick-view-title-tasks">
          {t("slime.quickView.tasks")}
          {bands.tasks.count > 0 ? ` (${bands.tasks.count})` : ""}
        </Text>
        {bands.tasks.rows.length === 0 ? (
          <Text style={styles.empty}>{t("slime.quickView.emptyTasks")}</Text>
        ) : (
          bands.tasks.rows.map((task) => (
            <TaskRow
              key={task.scheduleId}
              title={task.title === "" ? t("slime.quickView.untitledTask") : task.title}
              hint={task.detail}
              reportLabel={t("slime.quickView.report")}
              onOpen={openSchedules}
            />
          ))
        )}
      </View>
    </>
  );

  const column = (
    <>
      {identityBand}
      {groups}
    </>
  );

  // On the surface of the floating window the panel is bounded by its window: the scroll keeps
  // the band of identity pinned at its top while the groups scroll under it, so the band and the
  // composer stay within reach whatever the column holds. The band is handed to the scroll as its
  // own first child, so the sticky index takes it alone: a fragment reads as one child, and a
  // sticky box as tall as the column could not stay anywhere. The groups sit in a column of their
  // own, apart by the gap of the panel: the scroll is a part of that panel, outside its gap, and
  // the bands ran one into the next. The scroll stays the first child of the panel, which the
  // measure of the stage reads.
  const body = surface ? (
    <ScrollView style={styles.groups} stickyHeaderIndices={[0]} testID="slime-quick-view-scroll">
      {identityBand}
      <View style={styles.groupColumn}>{groups}</View>
    </ScrollView>
  ) : (
    column
  );

  return (
    <View testID="slime-quick-view" style={[styles.panel, surface ? styles.panelSurface : null]}>
      {body}
      <OrderComposer
        onSubmit={onClose}
        openRoute={openRoute}
        surface={surface}
        talk={talk}
        onSlimeReadiness={setReadiness}
      />
    </View>
  );
}

/**
 * One conversation that waits for a permission: a dot of 8 in yellow, its title on one line that
 * opens the conversation, the tail that says how many requests wait, the line of what is asked,
 * and at the right the buttons of the answer, both visible at rest. A question is answered in its
 * form in the chat of the agent, so it draws the refusal alone; a permission of a tool draws the
 * allow too.
 */
function WaitingRow({
  row,
  openLabel,
  allowLabel,
  refuseLabel,
  untitledRequestLabel,
  onOpen,
  onAnswer,
}: {
  row: SlimeWaitingRow;
  openLabel: string;
  allowLabel: string;
  refuseLabel: string;
  untitledRequestLabel: string;
  onOpen: (row: SlimeWaitingRow) => void;
  onAnswer: (serverId: string, agentId: string, allow: boolean) => void;
}) {
  const open = useCallback(() => onOpen(row), [onOpen, row]);
  const allow = useCallback(() => onAnswer(row.serverId, row.agentId, true), [onAnswer, row]);
  const refuse = useCallback(() => onAnswer(row.serverId, row.agentId, false), [onAnswer, row]);
  const isQuestion = row.firstRequest?.kind === "question";
  return (
    <View style={styles.row} testID={`slime-quick-view-waiting-${row.agentId}`}>
      <View style={styles.line}>
        <View style={[styles.rowDot, { backgroundColor: WAITING_DOT }]} />
        <PressHighlight onPress={open} accessibilityRole="button" style={styles.lineTitle}>
          <Text numberOfLines={1} style={styles.rowTitle}>
            {row.title === null ? openLabel : row.title}
          </Text>
        </PressHighlight>
        <Text style={styles.rowTail}>{row.count}</Text>
        {isQuestion ? null : (
          <Button
            variant="outline"
            size="sm"
            onPress={allow}
            testID={`slime-quick-view-allow-${row.agentId}`}
          >
            {allowLabel}
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          onPress={refuse}
          testID={`slime-quick-view-refuse-${row.agentId}`}
        >
          {refuseLabel}
        </Button>
      </View>
      {row.firstRequest === null ? null : (
        <Text numberOfLines={1} style={styles.rowHint}>
          {row.firstRequest.text === null || row.firstRequest.text === ""
            ? untitledRequestLabel
            : row.firstRequest.text}
        </Text>
      )}
    </View>
  );
}

/** One conversation of the middle band: its state at the head, its status at the tail. */
function ConversationRow({
  row,
  openLabel,
  statusLabel,
  onOpen,
}: {
  row: SlimeConversationBandRow;
  openLabel: string;
  statusLabel: string;
  onOpen: (row: SlimeConversationBandRow) => void;
}) {
  const open = useCallback(() => onOpen(row), [onOpen, row]);
  return (
    <View style={styles.row}>
      <View style={styles.line}>
        <View style={[styles.rowDot, { backgroundColor: ROW_DOTS[row.group] }]} />
        <PressHighlight onPress={open} accessibilityRole="button" style={styles.lineTitle}>
          <Text numberOfLines={1} style={styles.rowTitle}>
            {row.title === null ? openLabel : row.title}
          </Text>
        </PressHighlight>
        <Text numberOfLines={1} style={styles.rowTail}>
          {statusLabel}
        </Text>
      </View>
      {row.detail === null ? null : (
        <Text numberOfLines={1} style={styles.rowHint}>
          {row.detail}
        </Text>
      )}
    </View>
  );
}

/**
 * One automatic task of the quick view. The row is its one pressable and opens the schedules,
 * where the page of the routine stands; the word at the end of its first line says so, as a text
 * and not a second button.
 */
function TaskRow({
  title,
  hint,
  reportLabel,
  onOpen,
}: {
  title: string;
  hint: string;
  reportLabel: string;
  onOpen: () => void;
}) {
  return (
    <PressHighlight onPress={onOpen} style={styles.row} accessibilityRole="button">
      <View style={styles.line}>
        <View style={[styles.rowDot, { backgroundColor: TASK_DOT }]} />
        <Text numberOfLines={1} style={styles.rowTitle}>
          {title}
        </Text>
        <Text style={styles.rowAction}>{reportLabel}</Text>
      </View>
      <Text numberOfLines={1} style={styles.rowHint}>
        {hint}
      </Text>
    </PressHighlight>
  );
}

/**
 * The band of identity: who the Slime is, the chip of its language, the close of the drawer, the
 * line of its status, its last reply, and the lines its brain adds. Opaque, with a neutral rule
 * at its foot, so the rows of the column scroll under it on the surface of the floating window.
 */
function SlimeIdentityBand({
  identity,
  statusTone,
  activeLanguage,
  pickLanguage,
  readiness,
  slimeAgent,
  serverId,
  surface,
  openRoute,
  onClose,
}: {
  identity: QuickViewIdentity;
  statusTone: SlimeStatusDotTone;
  activeLanguage: AppLanguage | null;
  pickLanguage: (language: AppLanguage) => void;
  readiness: SlimeAgentReadiness | null;
  slimeAgent: ReturnType<typeof useSlimeAssistantAgent>;
  serverId: string | undefined;
  surface: boolean;
  openRoute: (route: string) => void;
  onClose: () => void;
}): ReactElement {
  const { t } = useTranslation();
  // The way into the dashboard: the root route, which opens a window on its own startup route.
  // The quick view closes first, as it does for every row that opens something.
  const openPaseo = useCallback(() => {
    onClose();
    openRoute("/");
  }, [onClose, openRoute]);
  return (
    <View style={styles.identity}>
      <View style={styles.identityLine}>
        <Text numberOfLines={1} style={styles.identityName}>
          {identity.chibiName}
        </Text>
        <View style={styles.identityChips}>
          <Button
            variant="outline"
            size="sm"
            onPress={openPaseo}
            testID="slime-quick-view-open-paseo"
          >
            {t("slime.quickView.identity.openPaseo")}
          </Button>
          <DropdownMenu>
            <LanguageChipButton
              label={
                identity.languageName ??
                identity.languageTag ??
                t("slime.quickView.identity.language")
              }
              tag={identity.languageTag}
            />
            <DropdownMenuContent width={220} testID="slime-quick-view-language-menu">
              {LANGUAGE_CHOICES.map((option) => (
                <LanguageOptionRow
                  key={option.value}
                  option={option}
                  selected={option.value === activeLanguage}
                  onPick={pickLanguage}
                />
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            variant="outline"
            size="sm"
            leftIcon={CloseGlyph}
            accessibilityLabel={t("common.actions.close")}
            onPress={onClose}
            testID="slime-quick-view-close"
          />
        </View>
      </View>
      <View style={styles.statusLine}>
        <View style={styles.statusDot(statusTone)} />
        <Text numberOfLines={1} style={styles.statusText}>
          {identity.statusText}
        </Text>
      </View>
      <Text numberOfLines={2} style={styles.lastReply} testID="slime-quick-view-last-reply">
        {identity.lastReply ?? t("slime.quickView.identity.noReplyYet")}
      </Text>
      <SlimeBrainLines
        readiness={readiness}
        slimeAgent={slimeAgent}
        serverId={serverId}
        surface={surface}
        openRoute={openRoute}
        onClose={onClose}
      />
    </View>
  );
}

/**
 * The lines the brain of the Slime adds under the reply in the band of identity: the sentence
 * that says why no model answers, with its way to the settings of the Slime, and the way into
 * the conversation of the Slime when the store knows an agent. On the surface it opens in a
 * main window; in a main window it opens in the window itself, like the rows open theirs.
 */
function SlimeBrainLines({
  readiness,
  slimeAgent,
  serverId,
  surface,
  openRoute,
  onClose,
}: {
  readiness: SlimeAgentReadiness | null;
  slimeAgent: ReturnType<typeof useSlimeAssistantAgent>;
  serverId: string | undefined;
  surface: boolean;
  openRoute: (route: string) => void;
  onClose: () => void;
}): ReactElement | null {
  const { t } = useTranslation();
  const agentId = slimeAgent === null ? null : slimeAgent.agentId;
  const agentWorkspaceId = slimeAgent === null ? null : slimeAgent.workspaceId;
  const openSlimeSettings = useCallback(() => {
    onClose();
    openRoute(buildSettingsSectionRoute("slime"));
  }, [onClose, openRoute]);
  const openSlimeConversation = useCallback(() => {
    if (agentId === null || serverId === undefined) return;
    onClose();
    if (surface) {
      // The conversation of the Slime opens like the rows open theirs: the agent detail route,
      // with the workspace of the agent as its open intent when the record names one.
      openRoute(buildHostAgentDetailRoute(serverId, agentId, agentWorkspaceId ?? undefined));
      return;
    }
    navigateToAgent({ serverId, agentId });
  }, [agentId, agentWorkspaceId, onClose, openRoute, serverId, surface]);
  const showsReadiness = readiness !== null;
  // The agent alone is enough: the deep-link route of the agent detail resolves its workspace.
  const showsConversation = agentId !== null;
  if (!showsReadiness && !showsConversation) return null;
  return (
    <>
      {showsReadiness ? (
        <View style={styles.readinessLine}>
          <Text numberOfLines={2} style={styles.readinessText}>
            {t(slimeReadinessSentence(readiness))}
          </Text>
          <Button
            variant="outline"
            size="sm"
            onPress={openSlimeSettings}
            testID="slime-quick-view-open-settings"
          >
            {t("slime.quickView.identity.openSettings")}
          </Button>
        </View>
      ) : null}
      {showsConversation ? (
        <Button
          variant="outline"
          size="sm"
          onPress={openSlimeConversation}
          testID="slime-quick-view-open-conversation"
        >
          {t("slime.quickView.identity.openConversation")}
        </Button>
      ) : null}
    </>
  );
}

/**
 * The picker of the project of a new order: a chip that is itself the trigger of its menu, as
 * the pill of a plugin is, so that no button sits inside another.
 */
export function ProjectPickerButton({ label }: { label: string }): ReactElement {
  const { t } = useTranslation();
  const ref = useRef<View>(null);
  const trigger = useMenuTrigger({ ref });
  const accessibilityState = useMemo(() => ({ expanded: trigger.open }), [trigger.open]);
  return (
    <Button
      {...trigger.webProps}
      ref={trigger.ref}
      variant="outline"
      size="sm"
      style={composerStyles.projectPicker}
      numberOfLines={1}
      accessibilityLabel={t("slime.quickView.projectPicker.label")}
      accessibilityState={accessibilityState}
      onPress={trigger.onPress}
      testID="slime-quick-view-project-picker"
    >
      {label}
    </Button>
  );
}

/** The chip of language of the band of identity, the trigger of the choice of the language. */
function LanguageChipButton({ label, tag }: { label: string; tag: string | null }): ReactElement {
  const { t } = useTranslation();
  const ref = useRef<View>(null);
  const trigger = useMenuTrigger({ ref });
  const accessibilityState = useMemo(() => ({ expanded: trigger.open }), [trigger.open]);
  return (
    <Button
      {...trigger.webProps}
      ref={trigger.ref}
      variant="outline"
      size="sm"
      style={styles.chip}
      numberOfLines={1}
      accessibilityLabel={t("slime.quickView.identity.language")}
      accessibilityState={accessibilityState}
      onPress={trigger.onPress}
      testID="slime-quick-view-language"
    >
      {label}
      {tag !== null ? (
        <Text numberOfLines={1} style={styles.chipTag}>
          {" "}
          {tag}
        </Text>
      ) : null}
    </Button>
  );
}

/** One language of the choice of the chip, worded as the menu of the companion words it. */
function LanguageOptionRow({
  option,
  selected,
  onPick,
}: {
  option: { value: AppLanguage };
  selected: boolean;
  onPick: (language: AppLanguage) => void;
}): ReactElement {
  const pick = useCallback(() => onPick(option.value), [onPick, option.value]);
  return (
    <DropdownMenuItem
      testID={`slime-quick-view-language-${option.value}`}
      selected={selected}
      onSelect={pick}
    >
      {nativeLanguageName(option.value as SupportedLocale)}
    </DropdownMenuItem>
  );
}

/** The draft key the quick view composer staged its orders under before the microphone became
 * a talk button. Nothing dictates into it any more: a talked order is staged the way a typed
 * one is, and the key stays for the drafts already staged. */
export const SLIME_COMPOSER_DRAFT_KEY = "slime-quick-view";

/** A press shorter than this is a tap: its talk carries on and the silence ends it. */
export const TALK_TAP_MAX_MS = 300;

/** A click belongs to its press for this long only; past it, the click toggles. */
export const TALK_CLICK_WINDOW_MS = 1_000;

/** The projects of the server, as the picker of the composer reads them. */
interface QuickViewProjectOption {
  projectId: string;
  rootPath: string;
  displayName: string;
}

const EMPTY_PROJECTS: readonly QuickViewProjectOption[] = [];

/**
 * The workspaces of one server, as the order target reads them. Read at submit, not in render.
 * The session directory holds the active workspaces only: an archived one leaves it on archive.
 * The model still keeps an `archived` flag, so a directory that carries archived rows one day
 * cannot hand the order to one of them.
 */
function workspacesOfServer(serverId: string): QuickViewWorkspaceInput[] {
  const workspaces = useSessionStore.getState().sessions[serverId]?.workspaces;
  return quickViewWorkspaceInputs(Array.from(workspaces?.values() ?? []));
}

/** The composer of a new order: typed, or talked, with the project the order starts in. */
function OrderComposer({
  onSubmit,
  openRoute,
  surface,
  talk: injectedTalk,
  onSlimeReadiness,
}: {
  onSubmit: () => void;
  openRoute: (route: string) => void;
  surface: boolean;
  talk: TalkController | undefined;
  /** What the last ask of the brain answered, held by the drawer in the band of identity. */
  onSlimeReadiness: (readiness: SlimeAgentReadiness | null) => void;
}) {
  const { t } = useTranslation();
  const { settings } = useAppSettings();
  const hosts = useHosts();
  const serverId = hosts[0]?.serverId;
  const supportsProjects = useHostFeature(serverId, "projectManagement");
  const supportsSlimeAgent = useHostFeature(serverId, "slimeAgent");
  // Whether the companion of the desktop is shown: the shortcut of the machine is registered
  // while it is, and the label names it then alone.
  const floatingShown = useFloatingSlimeVisible();
  const [text, setText] = useState("");
  const [resetKey, setResetKey] = useState(0);
  const [project, setProject] = useState<QuickViewProjectOption | null>(null);
  // The talk of this window, shared with the companion and the shortcut: the button drives the
  // same talk a press of the machine's combination does.
  const talk = injectedTalk ?? slimeTalk();
  const talkState = useSyncExternalStore(
    (listener) => talk.subscribe(listener),
    () => talk.getState(),
    () => talk.getState(),
  );

  // The talk begins on the press as a hold; the release decides: a tap carried on in the press
  // mode (the silence ends it), a hold ended at once. A press refused while a talk runs never
  // leaves the owner trapped with a microphone that stays open: one that listens ends, the way
  // the toggle of the shortcut does, and one already confirming (the final still on its way)
  // cancels.
  const pressStartedAt = useRef<number | null>(null);
  // The click of a pointer or of Enter travels behind its press in and press out: only an
  // activation that skips the press in (a screen reader, an assistive click) reaches the press
  // handler without a fresh stamp, and that one toggles. The stamp carries the time of the
  // press, so a release that never produced its click (an Alt+click, a press cancelled by the
  // system) cannot swallow the next assistive click: past the window the stamp is spent.
  const clickFromPressAt = useRef<number | null>(null);
  const onPressIn = useCallback(() => {
    clickFromPressAt.current = Date.now();
    if (serverId === undefined) return;
    if (talk.startTalk({ serverId, hold: true })) {
      pressStartedAt.current = Date.now();
      return;
    }
    if (talk.getState() === "ending") {
      talk.cancelTalk();
      return;
    }
    talk.endTalk();
  }, [talk, serverId]);
  const onPressOut = useCallback(() => {
    const startedAt = pressStartedAt.current;
    pressStartedAt.current = null;
    if (startedAt === null) return;
    if (Date.now() - startedAt < TALK_TAP_MAX_MS) {
      talk.switchToPress();
      return;
    }
    talk.endTalk();
  }, [talk]);
  // The press pipeline of the web dispatches the press events of a control only while a press
  // handler stands on it.
  const onTalkPress = useCallback(() => {
    // The click of a pointer or of Enter already had its press in and press out: those did
    // everything, and this click has nothing left to do. A stamp older than a second belongs
    // to a press whose click never came: the click after it is an assistive one, and toggles.
    const stampedAt = clickFromPressAt.current;
    clickFromPressAt.current = null;
    if (stampedAt !== null && Date.now() - stampedAt < TALK_CLICK_WINDOW_MS) {
      return;
    }
    // Assistive activation (VoiceOver, TalkBack) sends the click alone: it toggles, the way
    // the label says. A talk that listens ends; one that confirms cancels; otherwise a talk of
    // the press mode begins, and the silence ends it.
    const state = talk.getState();
    if (state !== "idle") {
      if (state === "ending") {
        talk.cancelTalk();
      } else {
        talk.endTalk();
      }
      return;
    }
    if (serverId === undefined) return;
    talk.startTalk({ serverId, hold: false });
  }, [talk, serverId]);
  // A hold whose release never comes (the drawer closed mid press, a focus change ate the
  // keyup) must not hold the microphone for ever: leaving, a press in flight is ended.
  useEffect(() => {
    return () => {
      if (pressStartedAt.current !== null) {
        talk.endTalk();
      }
    };
  }, [talk]);

  // The projects of the server, in the order the server ranks them. Asked only of a host that
  // carries the projects feature: another refuses the read, and the composer keeps the flow it
  // had before.
  const projectsQuery = useHostQuery({
    serverId,
    queryKey: ["slime", "quick-view-projects", serverId ?? ""],
    dataShape: "value",
    staleTimeMs: 30_000,
    refetchOnMount: "always",
    enabled: serverId !== undefined && supportsProjects,
    read: async (client) => {
      // The `client.projects.*` wrapper sits on `createPaseoClient`, which the app does not
      // hold: the composer sends the same wire request through the raw method of the DaemonClient.
      const payload = await client.getProjectOverview();
      if (payload.error !== null) throw new Error(payload.error);
      return payload.projects.map((item) => ({
        projectId: item.projectId,
        rootPath: item.rootPath,
        displayName: item.displayName,
      }));
    },
  });
  const projects = projectsQuery.data ?? EMPTY_PROJECTS;

  const submit = useCallback(() => {
    const order = text.trim();
    if (order === "") return;
    // A new order is never spoken over: the reading stops before anything moves.
    stopReading();
    setText("");
    setResetKey((key) => key + 1);
    // The order of today: a draft staged in a workspace, and the drawer closed. It stays for a
    // window without a host, for a host that gives the Slime no agent, and for an order whose
    // model does not answer.
    const stageOrderAsDraft = (): void => {
      // Without a host there is no project to choose: the order falls to the flow it always took.
      if (serverId === undefined) {
        useDraftStore.getState().stageDraftText({ draftKey: NEW_WORKSPACE_DRAFT_KEY, text: order });
        onSubmit();
        openRoute(buildNewWorkspaceRoute());
        return;
      }
      const orderTarget = quickViewOrderTarget({
        project,
        workspaces: workspacesOfServer(serverId),
      });
      if (orderTarget.kind === "workspace") {
        // The order lands in a draft tab of the workspace: its composer shows the text, and the
        // owner confirms the start there. The draft key names the tab, not an agent.
        const draftId = generateDraftId();
        useDraftStore.getState().stageDraftText({
          draftKey: buildDraftStoreKey({ serverId, agentId: "", draftId }),
          text: order,
        });
        onSubmit();
        if (surface) {
          // The staged draft reaches the other windows through their storage, and the open intent
          // of the route opens the draft tab in the main window that takes it.
          openRoute(
            buildHostWorkspaceOpenRoute(serverId, orderTarget.workspaceId, `draft:${draftId}`),
          );
          return;
        }
        navigateToWorkspace({
          serverId,
          workspaceId: orderTarget.workspaceId,
          target: { kind: "draft", draftId },
        });
        return;
      }
      // The New workspace flow owns the creation: the order is staged in its draft, so the screen
      // opens with the composer filled and the owner confirms the start.
      useDraftStore.getState().stageDraftText({ draftKey: NEW_WORKSPACE_DRAFT_KEY, text: order });
      onSubmit();
      openRoute(
        orderTarget.kind === "new-workspace-for-project"
          ? buildNewWorkspaceRoute({
              serverId,
              projectId: orderTarget.projectId,
              sourceDirectory: orderTarget.sourceDirectory,
            })
          : buildNewWorkspaceRoute(),
      );
    };
    // A host that gives the Slime its brain takes the order itself: no draft, no navigation, and
    // the drawer stays open for the reply that arrives in the band of identity. The ask that
    // may create the agent carries the approvals; a re-ask for an agent the window knows sends
    // none, so the daemon keeps what it settled (R3-10, R3-20).
    if (serverId !== undefined && supportsSlimeAgent) {
      const client = useSessionStore.getState().sessions[serverId]?.client ?? null;
      if (client !== null) {
        const askedProject = project === null ? null : { displayName: project.displayName };
        const storeHoldsNoAgent = slimeAssistantAgentStore.getState().agent === null;
        void (async () => {
          const outcome = await ensureSlimeAssistant({
            serverId,
            client,
            settings: {
              providerId: settings.slimeProviderId,
              model: settings.slimeModel,
              approvals: storeHoldsNoAgent ? settings.slimeApprovals : undefined,
            },
          });
          if (outcome.agentId !== null && outcome.readiness === "ready") {
            onSlimeReadiness(null);
            const sent = await askSlimeAssistant({
              serverId,
              agentId: outcome.agentId,
              text: order,
              project: askedProject,
            });
            // A send the host refused must not eat the order: the owner reads it again.
            if (!sent) {
              setText(order);
              setResetKey((key) => key + 1);
            }
            return;
          }
          onSlimeReadiness(outcome.readiness);
          stageOrderAsDraft();
        })();
        return;
      }
    }
    stageOrderAsDraft();
  }, [
    onSlimeReadiness,
    onSubmit,
    openRoute,
    project,
    serverId,
    settings.slimeApprovals,
    settings.slimeModel,
    settings.slimeProviderId,
    surface,
    supportsSlimeAgent,
    text,
  ]);

  const projectLabel = project?.displayName ?? t("slime.quickView.projectPicker.none");

  const clearProject = useCallback(() => setProject(null), []);

  // The word of the button: what it is doing, else the talk. The shortcut of the machine is
  // named only while the companion is shown: the combination is ours then alone, so a main
  // window whose Slime stands in it must not advertise a press that would do nothing.
  let talkLabel: string;
  if (talkState !== "idle") {
    talkLabel = t("slime.quickView.dictating");
  } else {
    const base = t("slime.quickView.talk");
    const shortcut = floatingShown ? getDesktopHost()?.slime?.talkShortcut : undefined;
    talkLabel = shortcut === undefined ? base : `${base} (${shortcut})`;
  }

  return (
    <View style={composerStyles.composer}>
      <View style={composerStyles.composerRow}>
        {serverId !== undefined ? (
          <Button
            variant={talkState !== "idle" ? "default" : "outline"}
            size="sm"
            leftIcon={Mic}
            accessibilityLabel={talkLabel}
            onPress={onTalkPress}
            onPressIn={onPressIn}
            onPressOut={onPressOut}
            testID="slime-quick-view-dictate"
          />
        ) : null}
        {projects.length > 0 ? (
          <DropdownMenu>
            <ProjectPickerButton label={projectLabel} />
            <DropdownMenuContent width={220} testID="slime-quick-view-project-menu">
              <DropdownMenuItem
                testID="slime-quick-view-project-none"
                selected={project === null}
                onSelect={clearProject}
              >
                {t("slime.quickView.projectPicker.none")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {projects.map((option) => (
                <QuickViewProjectOptionRow
                  key={option.projectId}
                  option={option}
                  selected={project?.projectId === option.projectId}
                  onPick={setProject}
                />
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        <View style={composerStyles.fieldBox}>
          <FormTextInput
            testID="slime-quick-view-composer-input"
            initialValue={text}
            onChangeText={setText}
            onSubmitEditing={submit}
            resetKey={resetKey}
            multiline
            blurOnSubmit
            frameStyle={composerStyles.fieldFrame}
            inputStyle={[composerStyles.fieldInput, FIELD_GROW_STYLE]}
            placeholder={t("slime.quickView.composerPlaceholder")}
          />
        </View>
        <Button
          variant="default"
          size="sm"
          disabled={text.trim() === ""}
          onPress={submit}
          testID="slime-quick-view-send"
        >
          {t("slime.quickView.send")}
        </Button>
      </View>
    </View>
  );
}

function QuickViewProjectOptionRow({
  option,
  selected,
  onPick,
}: {
  option: QuickViewProjectOption;
  selected: boolean;
  onPick: (option: QuickViewProjectOption) => void;
}): ReactElement {
  const pick = useCallback(() => onPick(option), [onPick, option]);
  return (
    <DropdownMenuItem
      testID={`slime-quick-view-project-${option.projectId}`}
      selected={selected}
      onSelect={pick}
    >
      {option.displayName}
    </DropdownMenuItem>
  );
}

/**
 * The web grows the field with its text, up to the four lines its style bounds; the other
 * platforms grow the multiline editor on their own, under the same bounds.
 */
const FIELD_GROW_STYLE: TextStyle | null = isWeb
  ? ({ fieldSizing: "content" } as unknown as TextStyle)
  : null;

const composerStyles = StyleSheet.create((theme) => {
  const geometry = createControlGeometry(theme);
  return {
    // Never a `flex: 1` here: its basis of zero resolves to zero under a panel whose height is
    // defined, as it is on the surface of the floating window, and the free space is then shared
    // with the lists, which grow while the composer overflows its own box. Sized by its content,
    // and never shrunk: the lists scroll instead.
    composer: {
      gap: theme.spacing[2],
      flexShrink: 0,
    },
    composerRow: {
      flexDirection: "row",
      alignItems: "flex-end",
      gap: theme.spacing[2],
    },
    projectPicker: {
      // The chip of project shrinks before the field does.
      flexShrink: 1,
    },
    fieldBox: {
      flexGrow: 1,
      flexBasis: 0,
      minWidth: 0,
    },
    // The field stands one line tall at rest, the height of the control it replaces, and grows
    // to four lines with its text.
    fieldFrame: {
      minHeight: geometry.fieldControlMd.minHeight,
    },
    fieldInput: {
      minHeight: geometry.fieldTextMd.lineHeight,
      maxHeight: geometry.fieldTextMd.lineHeight * 4,
    },
  };
});

const styles = StyleSheet.create((theme) => ({
  panel: {
    width: 320,
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
    borderWidth: theme.borderWidth[1],
    borderRadius: theme.borderRadius.xl,
    padding: theme.spacing[3],
    gap: theme.spacing[3],
  },
  /** The drawer of the companion: the width of its window less the padding of the surface, its
   * height bounded by the frame; the column shrinks, the composer stays. */
  panelSurface: {
    width: "100%",
    maxWidth: "100%",
    maxHeight: "100%",
    flexShrink: 1,
  },
  groups: {
    flexShrink: 1,
  },
  /** The bands of the column on the surface: apart by the gap of the panel, and as far under
   * the rule of the band of identity as its own padding stands above it. */
  groupColumn: {
    gap: theme.spacing[3],
    paddingTop: theme.spacing[2],
  },
  /** The band of identity: opaque, with a neutral rule at its foot, so the rows of the column
   * scroll under it on the surface of the floating window. */
  identity: {
    gap: theme.spacing[1.5],
    backgroundColor: theme.colors.surface1,
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
    paddingBottom: theme.spacing[2],
  },
  identityLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  identityName: {
    flexGrow: 1,
    flexShrink: 1,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foreground,
  },
  identityChips: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    flexShrink: 0,
  },
  chip: {
    maxWidth: 150,
  },
  chipTag: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  statusLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  statusDot: (tone: SlimeStatusDotTone) => ({
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: dotColorOf(theme, tone),
  }),
  statusText: {
    flexShrink: 1,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
  },
  lastReply: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  readinessLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  readinessText: {
    flexGrow: 1,
    flexShrink: 1,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  group: {
    gap: theme.spacing[1],
  },
  groupTitle: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foregroundMuted,
  },
  empty: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundExtraMuted,
  },
  row: {
    borderRadius: theme.borderRadius.base,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1.5],
    gap: theme.spacing[0.5],
  },
  line: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
  },
  lineTitle: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
  },
  rowDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    flexShrink: 0,
  },
  rowTitle: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foreground,
  },
  rowTail: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    flexShrink: 0,
  },
  rowHint: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  rowAction: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.primary,
    flexShrink: 0,
  },
}));

/** The colour of the dot of a mood, as the status token names it. */
function dotColorOf(theme: Theme, tone: SlimeStatusDotTone): string {
  if (tone === "danger") return theme.colors.statusDotDanger;
  if (tone === "warning") return theme.colors.statusDotWarning;
  if (tone === "running") return theme.colors.statusDotRunning;
  return theme.colors.statusDotSuccess;
}
