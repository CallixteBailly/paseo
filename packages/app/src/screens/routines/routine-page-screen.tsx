import { useMutation } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useCallback, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { ScheduleRun } from "@getpaseo/protocol/schedule/types";
import { OWNER_WIRE_LIMITS } from "@getpaseo/protocol/owner-wire-limits";
import type { RoutinePageModel, RoutineProposal } from "@getpaseo/protocol/routines/types";
import { StatusBadge } from "@/components/ui/status-badge";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { HtmlFrame } from "@/html-frame";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { useHostQuery } from "@/data/host-query";
import {
  routineLinksLine,
  routineOutcomeKey,
  routineOutcomeTone,
  routineProposalsAfterDecision,
  routineProposalDecidable,
  routineRefusalKey,
  routineRunView,
  routineWakeAvailable,
  type RoutineChipTone,
} from "@/routines/routine-page-model";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeConnectionStatus, useHostRuntimeStore } from "@/runtime/host-runtime";
import type { Theme } from "@/styles/theme";
import { buildProjectsRoute } from "@/utils/host-routes";
import { KeyedActionError, keyedActionKey } from "@/projects/keyed-action-error";

/**
 * The page of a routine: the report the runs wrote, the changes since the page before, the
 * history, the proposals, the line of the links, and Wake now. The HTML of the page arrives
 * sanitised from the daemon and renders only in the sandboxed frame.
 */

const PAGE_STALE_MS = 15_000;
const RUN_STALE_MS = 60_000;
const PAGE_HTML_HEIGHT = { min: 120, max: 900 };
const RUN_HTML_HEIGHT = { min: 80, max: 600 };

const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);
const mutedSpinnerColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

function routinePageQueryKey(serverId: string, scheduleId: string): readonly unknown[] {
  return ["routines", "page", serverId, scheduleId];
}

function useRoutinePage(serverId: string, scheduleId: string, options: { enabled: boolean }) {
  return useHostQuery({
    serverId,
    queryKey: routinePageQueryKey(serverId, scheduleId),
    dataShape: "value",
    staleTimeMs: PAGE_STALE_MS,
    refetchOnMount: "always",
    enabled: options.enabled,
    // The `client.routines.*` wrapper sits on `createPaseoClient`, which the app does not hold:
    // the screens send the same wire requests through the raw methods of the DaemonClient.
    read: async (client) => {
      const payload = await client.getRoutinePage(scheduleId);
      // The sentence of the daemon is English: the screen says the failure in its own words.
      if (payload.refused !== null) {
        throw new KeyedActionError(routineRefusalKey(payload.refused));
      }
      if (payload.error !== null || payload.page === null) {
        throw new Error("routines.page refused");
      }
      return payload.page;
    },
  });
}

export function RoutinePageScreen({
  serverId,
  scheduleId,
}: {
  serverId: string;
  scheduleId: string;
}): ReactElement {
  const { t } = useTranslation();
  const router = useRouter();
  const connectionStatus = useHostRuntimeConnectionStatus(serverId);
  const supportsRoutines = useHostFeature(serverId, "routines");
  const page = useRoutinePage(serverId, scheduleId, { enabled: supportsRoutines });

  // The page can open cold, with no route to go back to: the list of the projects stands in.
  const goBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.push(buildProjectsRoute());
  }, [router]);

  return (
    <View style={styles.container} testID="routine-page">
      <View style={styles.headerRow}>
        <Button variant="ghost" size="sm" onPress={goBack} testID="routine-page-back">
          {t("routines.back")}
        </Button>
        <Text style={styles.title}>{page.data?.schedule.name ?? scheduleId}</Text>
      </View>
      {page.data !== undefined ? (
        <RoutinePageBody
          serverId={serverId}
          scheduleId={scheduleId}
          page={page.data}
          onRefresh={page.refetch}
        />
      ) : null}
      {page.data === undefined && connectionStatus !== "online" ? (
        <Alert
          variant="warning"
          title={t(
            connectionStatus === "connecting"
              ? "devices.offline.reconnecting"
              : "devices.offline.hostOffline",
          )}
          testID="routine-page-offline"
        />
      ) : null}
      {page.data === undefined && !supportsRoutines ? (
        <Alert
          variant="warning"
          title={t("routines.updateHost")}
          testID="routine-page-unsupported"
        />
      ) : null}
      {page.data === undefined && supportsRoutines && page.isPending ? (
        <View style={styles.statusLine}>
          <ThemedLoadingSpinner size="small" uniProps={mutedSpinnerColor} />
          <Text style={styles.mutedLine}>{t("projects.loading")}</Text>
        </View>
      ) : null}
      {page.data === undefined && supportsRoutines && page.isError ? (
        <Alert
          variant="error"
          title={keyedActionKey(page.error, t("routines.loadFailed"))}
          testID="routine-page-error"
        />
      ) : null}
    </View>
  );
}

function RoutinePageBody({
  serverId,
  scheduleId,
  page,
  onRefresh,
}: {
  serverId: string;
  scheduleId: string;
  page: RoutinePageModel;
  onRefresh: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const links = routineLinksLine(page.links);
  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.scrollContent}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      testID="routine-page-scroll"
    >
      <View style={styles.card}>
        <View style={styles.stateRow}>
          <OutcomeChip outcome={page.state} />
        </View>
        <Text style={styles.mutedLine}>
          {t("routines.counts", {
            done: page.counts.done,
            failed: page.counts.failed,
            missed: page.counts.missed,
            pending: page.counts.pending,
            silent: page.counts.silent,
          })}
        </Text>
        <Text style={styles.mutedLine}>
          {t(links.key, { dead: links.dead, unread: links.unread, total: links.total })}
        </Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.sectionTitle}>{t("routines.pageTitle")}</Text>
        {page.page === "" ? (
          <Text style={styles.mutedLine}>{t("routines.noPage")}</Text>
        ) : (
          <HtmlFrame html={page.page} autoHeight={PAGE_HTML_HEIGHT} testID="routine-page-html" />
        )}
      </View>

      <ChangesCard changes={page.changes} />

      <HistoryCard serverId={serverId} scheduleId={scheduleId} entries={page.entries} />

      <ProposalsCard
        serverId={serverId}
        scheduleId={scheduleId}
        proposals={page.proposals}
        onRefreshProposals={onRefresh}
      />

      <WakeCard serverId={serverId} scheduleId={scheduleId} page={page} onRefresh={onRefresh} />
    </ScrollView>
  );
}

function OutcomeChip({ outcome }: { outcome: RoutinePageModel["state"] }): ReactElement {
  const { t } = useTranslation();
  return (
    <StatusBadge
      label={t(routineOutcomeKey(outcome))}
      variant={CHIP_VARIANTS[routineOutcomeTone(outcome)]}
    />
  );
}

const CHIP_VARIANTS: Record<RoutineChipTone, "success" | "error" | "warning" | "muted"> = {
  success: "success",
  error: "error",
  warning: "warning",
  muted: "muted",
};

function ChangesCard({ changes }: { changes: RoutinePageModel["changes"] }): ReactElement | null {
  const { t } = useTranslation();
  if (changes.added.length === 0 && changes.removed.length === 0) {
    return null;
  }
  return (
    <View style={styles.card}>
      <Text style={styles.sectionTitle}>{t("routines.changes")}</Text>
      {changes.added.map((line) => (
        <Text key={`added-${line}`} style={styles.addedLine}>
          {t("routines.changeAdded", { line })}
        </Text>
      ))}
      {changes.removed.map((line) => (
        <Text key={`removed-${line}`} style={styles.removedLine}>
          {t("routines.changeRemoved", { line })}
        </Text>
      ))}
    </View>
  );
}

function HistoryCard({
  serverId,
  scheduleId,
  entries,
}: {
  serverId: string;
  scheduleId: string;
  entries: RoutinePageModel["entries"];
}): ReactElement {
  const { t } = useTranslation();
  return (
    <View style={styles.card}>
      <Text style={styles.sectionTitle}>{t("routines.history")}</Text>
      {entries.length === 0 ? (
        <Text style={styles.mutedLine}>{t("routines.noRuns")}</Text>
      ) : (
        entries.map((entry) => (
          <HistoryRow key={entry.runId} serverId={serverId} scheduleId={scheduleId} entry={entry} />
        ))
      )}
    </View>
  );
}

/** One run of the history: its outcome, its recap, and the reason when the occurrence was missed. */
function HistoryRow({
  serverId,
  scheduleId,
  entry,
}: {
  serverId: string;
  scheduleId: string;
  entry: RoutinePageModel["entries"][number];
}): ReactElement {
  const { t } = useTranslation();
  const [showPage, setShowPage] = useState(false);
  const runDetail = useRoutineRun(serverId, scheduleId, entry.runId, {
    enabled: showPage,
  });
  const togglePage = useCallback(() => setShowPage((current) => !current), []);
  return (
    <View style={styles.historyRow}>
      <View style={styles.linkMain}>
        <Text style={styles.listRowText}>{t(routineOutcomeKey(entry.outcome))}</Text>
        {entry.recap !== null ? <Text style={styles.mutedLine}>{entry.recap}</Text> : null}
        {showPage && runDetail.data !== undefined ? (
          <RunDetailBody run={runDetail.data.run} page={runDetail.data.page} />
        ) : null}
        {showPage && runDetail.isPending ? (
          <ThemedLoadingSpinner size="small" uniProps={mutedSpinnerColor} />
        ) : null}
        {showPage && runDetail.isError ? (
          <Text style={styles.actionError}>
            {keyedActionKey(runDetail.error, t("routines.runReadFailed"))}
          </Text>
        ) : null}
      </View>
      <Button
        variant="outline"
        size="sm"
        onPress={togglePage}
        testID={`routine-run-page-${entry.runId}`}
      >
        {entry.hasPage ? t("routines.runReport") : t("routines.runDetails")}
      </Button>
    </View>
  );
}

function RunDetailBody({
  run,
  page,
}: {
  run: ScheduleRun | null;
  page: string | null;
}): ReactElement {
  const { t } = useTranslation();
  if (run === null) {
    return <Text style={styles.mutedLine}>{t("routines.runGone")}</Text>;
  }
  const view = routineRunView(run);
  return (
    <View style={styles.previewCard}>
      <Text style={styles.listRowText}>{t(routineOutcomeKey(view.outcome))}</Text>
      {view.missedReason !== null ? (
        <Text style={styles.mutedLine}>{view.missedReason}</Text>
      ) : null}
      {page === null ? (
        <Text style={styles.mutedLine}>{t("routines.noPage")}</Text>
      ) : (
        <HtmlFrame html={page} autoHeight={RUN_HTML_HEIGHT} testID="routine-run-html" />
      )}
    </View>
  );
}

function ProposalsCard({
  serverId,
  scheduleId,
  proposals,
  onRefreshProposals,
}: {
  serverId: string;
  scheduleId: string;
  proposals: readonly RoutineProposal[];
  onRefreshProposals: () => void;
}): ReactElement | null {
  const { t } = useTranslation();
  // The list is local so a decision is visible at once: an updated proposal takes its place,
  // and a refused one (the daemon answers null, or a reason) stays exactly as it stood.
  const [list, setList] = useState<readonly RoutineProposal[] | null>(null);
  const shown = list ?? proposals;
  const decideAndRefresh = useCallback(
    (updated: RoutineProposal | null) => {
      // The list carries the decision at once (a refused one stays); the re-read corrects a
      // refusal that still applied the proposal.
      setList(routineProposalsAfterDecision(shown, updated));
      onRefreshProposals();
    },
    [onRefreshProposals, shown],
  );
  if (shown.length === 0) {
    return null;
  }
  return (
    <View style={styles.card}>
      <Text style={styles.sectionTitle}>{t("routines.proposals")}</Text>
      {shown.map((proposal) => (
        <ProposalRow
          key={proposal.id}
          serverId={serverId}
          scheduleId={scheduleId}
          proposal={proposal}
          onDecided={decideAndRefresh}
        />
      ))}
    </View>
  );
}

function ProposalRow({
  serverId,
  scheduleId,
  proposal,
  onDecided,
}: {
  serverId: string;
  scheduleId: string;
  proposal: RoutineProposal;
  onDecided: (updated: RoutineProposal | null) => void;
}): ReactElement {
  const { t } = useTranslation();
  const runtime = useHostRuntimeStore();
  const [notice, setNotice] = useState<string | null>(null);

  const decideMutation = useMutation({
    mutationFn: async (decision: "accept" | "refuse"): Promise<RoutineProposal | null> => {
      const client = runtime.getClient(serverId);
      if (!client) throw new KeyedActionError("common.errors.daemonClientUnavailable");
      const payload = await client.decideRoutineProposal(scheduleId, proposal.id, decision);
      // The sentence of the daemon is English: the stable reason names the failure in the app.
      if (payload.refused !== null) {
        // A refused decision may still have applied the proposal: the list stays, the re-read
        // corrects it, and the reason is said.
        throw new KeyedActionError(routineRefusalKey(payload.refused));
      }
      if (payload.error !== null) throw new Error("routines.decide failed");
      return payload.proposal;
    },
    onSuccess: (updated) => {
      setNotice(null);
      onDecided(updated);
    },
    onError: (cause) => {
      setNotice(keyedActionKey(cause, t("routines.decideFailed")));
    },
  });

  const decide = useCallback(
    (decision: "accept" | "refuse") => decideMutation.mutate(decision),
    [decideMutation],
  );
  const acceptNow = useCallback(() => decide("accept"), [decide]);
  const refuseNow = useCallback(() => decide("refuse"), [decide]);

  const decidable = routineProposalDecidable(proposal);
  const acceptLabel =
    proposal.state === "failed" ? t("routines.validateAgain") : t("routines.accept");
  return (
    <View style={styles.proposalRow}>
      <View style={styles.linkMain}>
        <Text style={styles.listRowText}>{proposal.title}</Text>
        <Text style={styles.mutedLine}>{proposal.why}</Text>
        {notice !== null ? <Text style={styles.actionError}>{notice}</Text> : null}
      </View>
      {decidable ? (
        <View style={styles.actionRow}>
          <Button
            variant="secondary"
            size="sm"
            onPress={acceptNow}
            loading={decideMutation.isPending}
            testID={`routine-proposal-accept-${proposal.id}`}
          >
            {acceptLabel}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onPress={refuseNow}
            testID={`routine-proposal-refuse-${proposal.id}`}
          >
            {t("routines.refuse")}
          </Button>
        </View>
      ) : (
        <Text style={styles.mutedLine}>{t(`routines.proposalState.${proposal.state}`)}</Text>
      )}
    </View>
  );
}

function WakeCard({
  serverId,
  scheduleId,
  page,
  onRefresh,
}: {
  serverId: string;
  scheduleId: string;
  page: RoutinePageModel;
  onRefresh: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const runtime = useHostRuntimeStore();
  const [word, setWord] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const runId = page.latest?.runId ?? null;
  // The wake path accepts exactly the runs that ended pending or silent (and a hand wake wins
  // without a word); the daemon never sends a `waiting` page, so the card never shows for one.
  const canWake = routineWakeAvailable(page.state) && runId !== null;

  const wakeMutation = useMutation({
    mutationFn: async (message: string | null): Promise<void> => {
      const client = runtime.getClient(serverId);
      if (!client) throw new KeyedActionError("common.errors.daemonClientUnavailable");
      if (runId === null) throw new KeyedActionError("routines.refused.generic");
      const payload = await client.wakeRoutineRun(scheduleId, runId, message);
      // The sentence of the daemon is English: the stable reason names the failure in the app.
      if (payload.refused !== null) {
        throw new KeyedActionError(routineRefusalKey(payload.refused));
      }
      if (payload.error !== null) throw new Error("routines.wake failed");
    },
    onSuccess: () => {
      setNotice(null);
      onRefresh();
    },
    onError: (cause) => {
      setNotice(keyedActionKey(cause, t("routines.wakeFailed")));
    },
  });

  const wake = useCallback(() => {
    const trimmed = word.trim();
    wakeMutation.mutate(trimmed === "" ? null : trimmed);
  }, [wakeMutation, word]);

  return (
    <View style={styles.card}>
      <Text style={styles.sectionTitle}>{t("routines.wake")}</Text>
      {canWake ? (
        <>
          <Field label={t("routines.wakeField")} testID="routine-wake-field">
            <FormTextInput
              initialValue={word}
              onChangeText={setWord}
              maxLength={OWNER_WIRE_LIMITS.noteChars}
              placeholder={t("routines.wakePlaceholder")}
              testID="routine-wake-input"
            />
          </Field>
          <Button
            variant="secondary"
            size="sm"
            onPress={wake}
            loading={wakeMutation.isPending}
            testID="routine-wake-now"
          >
            {t("routines.wakeNow")}
          </Button>
        </>
      ) : (
        <Text style={styles.mutedLine}>{t("routines.wakeIdle")}</Text>
      )}
      {notice !== null ? <Text style={styles.actionError}>{notice}</Text> : null}
    </View>
  );
}

function useRoutineRun(
  serverId: string,
  scheduleId: string,
  runId: string,
  options: { enabled: boolean },
) {
  return useHostQuery({
    serverId,
    queryKey: ["routines", "run", serverId, scheduleId, runId],
    dataShape: "value",
    staleTimeMs: RUN_STALE_MS,
    enabled: options.enabled,
    read: async (client) => {
      const payload = await client.getRoutineRun(scheduleId, runId);
      if (payload.refused !== null) {
        throw new KeyedActionError(routineRefusalKey(payload.refused));
      }
      if (payload.error !== null || payload.run === null) {
        throw new Error("routines.run refused");
      }
      return payload.run;
    },
  });
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    paddingHorizontal: theme.spacing[4],
    paddingTop: theme.spacing[3],
    gap: theme.spacing[3],
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  title: {
    fontSize: theme.fontSize.lg,
    color: theme.colors.foreground,
  },
  scroll: {
    flex: 1,
    minHeight: 0,
  },
  scrollContent: {
    flexGrow: 1,
    gap: theme.spacing[3],
    paddingBottom: theme.spacing[6],
  },
  statusLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  card: {
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
    borderWidth: theme.borderWidth[1],
    borderRadius: theme.borderRadius.lg,
    padding: theme.spacing[3],
    gap: theme.spacing[2],
  },
  sectionTitle: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foregroundMuted,
  },
  mutedLine: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  listRowText: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foreground,
  },
  stateRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  historyRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  proposalRow: {
    gap: theme.spacing[1.5],
    paddingBottom: theme.spacing[1.5],
  },
  actionRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  linkMain: {
    flex: 1,
    gap: theme.spacing[0.5],
  },
  actionError: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.statusDanger,
  },
  addedLine: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
  },
  removedLine: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    textDecorationLine: "line-through",
  },
  previewCard: {
    borderColor: theme.colors.border,
    borderWidth: theme.borderWidth[1],
    borderRadius: theme.borderRadius.lg,
    padding: theme.spacing[2],
    gap: theme.spacing[1],
  },
}));
