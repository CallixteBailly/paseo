import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";

import { SettingsSwitch } from "@/components/settings";
import { isElectronRuntime } from "@/desktop/host";
import { useDesktopSettings } from "@/desktop/settings/desktop-settings";

/**
 * The launch of the desktop: whether the dashboard opens beside the Slime. Off, the Slime opens
 * alone and the dashboard waits hidden until a way in shows it (its quick view, its menu, the
 * Dock). The row stands only under a desktop shell: the web and a phone have no launch.
 */
export function SlimeLaunchBlock() {
  const { t } = useTranslation();
  const hasShell = useMemo(() => isElectronRuntime(), []);
  const { settings, isLoading, updateSettings } = useDesktopSettings();
  const changeDashboardAtLaunch = useCallback(
    (value: boolean) => void updateSettings({ slime: { dashboardAtLaunch: value } }),
    [updateSettings],
  );
  if (!hasShell) {
    return null;
  }
  return (
    <SettingsSwitch
      label={t("settings.slime.dashboardAtLaunch.label")}
      hint={t("settings.slime.dashboardAtLaunch.hint")}
      // No value until the shell answered: the switch waits rather than shows a wrong side.
      value={isLoading ? null : settings.slime.dashboardAtLaunch}
      onValueChange={changeDashboardAtLaunch}
      testID="slime-setting-dashboard-at-launch"
    />
  );
}
