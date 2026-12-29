import type { SlimeStatus } from "@getpaseo/protocol/slime/status";

/**
 * The sentence the line of status says for a typed status, worded by the translator of the app.
 * Pure: a test feeds a status and a stub of the translator and reads the sentence.
 */

export type SlimeStatusTranslate = (key: string, values?: Record<string, unknown>) => string;

export function slimeStatusSentenceOf(
  status: SlimeStatus,
  t: SlimeStatusTranslate,
  ear: { open: boolean } = { open: false },
): string {
  switch (status.kind) {
    case "listening":
      return t("slime.surface.status.listening");
    case "thinking":
      return t("slime.surface.status.thinking");
    case "speaking":
      return t("slime.surface.status.speaking");
    case "approvals":
      return t("slime.surface.status.approvals", { count: status.count });
    case "running":
      return t("slime.surface.status.running", {
        running: status.running,
        open: status.open,
      });
    case "sessions":
      return t("slime.surface.status.sessions", { count: status.count });
    case "ready":
      // The ear of the wake word open is the one thing left to say when nothing else is there.
      return ear.open ? t("slime.surface.status.ear") : t("slime.surface.status.ready");
  }
}
