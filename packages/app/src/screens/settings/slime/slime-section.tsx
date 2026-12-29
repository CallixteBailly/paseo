import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import type { AvatarId } from "@getpaseo/protocol/slime/chibis";
import type { AvatarPhraseLanguage } from "@getpaseo/protocol/slime/phrases";
import { LOCAL_COMMAND_GROUPS } from "@getpaseo/protocol/slime/local-commands";
import { SettingsCard, SettingsRow, SettingsSection, SettingsSwitch } from "@/components/settings";
import { useAppSettings } from "@/hooks/use-settings";
import { resolveSlimePhraseLanguage } from "@/slime/slime-language";
import { SlimeAvatarCredit, SlimeAvatarGallery, SlimeAvatarStates } from "./slime-avatar-picker";
import { SlimeAssistantBlock } from "./slime-assistant-block";
import { SlimeLaunchBlock } from "./slime-launch-block";
import { SlimeVoiceBlock, useSlimeVoiceHost } from "./slime-voice-block";

/**
 * The settings of the Slime: show it, whether the dashboard opens beside it at launch (a row of
 * the desktop shell only), read the replies aloud (the voice of the daemon reads them
 * on every platform; the switch stands down against a daemon too old to carry a voice), the
 * spoken shortcuts with the phrases they listen for in the language of the app, the avatar it
 * wears with its gallery, and the block of its voice.
 */
export function SlimeSettingsSection() {
  const { t, i18n } = useTranslation();
  const { settings, updateSettings } = useAppSettings();
  const { serverId, supported } = useSlimeVoiceHost();
  const lang: AvatarPhraseLanguage = resolveSlimePhraseLanguage(i18n.language);
  const phrases = useMemo(
    () => LOCAL_COMMAND_GROUPS.flatMap((group) => group.phrases.map((phrase) => phrase[lang])),
    [lang],
  );
  const changeVisible = useCallback(
    (value: boolean) => void updateSettings({ slimeVisible: value }),
    [updateSettings],
  );
  const changeReadAloud = useCallback(
    (value: boolean) => void updateSettings({ slimeReadAloud: value }),
    [updateSettings],
  );
  const changeShortcuts = useCallback(
    (value: boolean) => void updateSettings({ slimeSpokenShortcuts: value }),
    [updateSettings],
  );
  const changeAvatar = useCallback(
    (avatar: AvatarId) => void updateSettings({ slimeAvatar: avatar }),
    [updateSettings],
  );

  return (
    <>
      <SettingsSection title={t("settings.sections.slime")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("settings.slime.show.label")}
            hint={t("settings.slime.show.hint")}
            value={settings.slimeVisible}
            onValueChange={changeVisible}
            testID="slime-setting-visible"
          />
          <SlimeLaunchBlock />
          <SettingsSwitch
            label={t("settings.slime.readAloud.label")}
            hint={t("settings.slime.readAloud.hint")}
            value={settings.slimeReadAloud}
            onValueChange={changeReadAloud}
            // Without a daemon that carries a voice the reading stands down.
            disabled={serverId !== null && !supported}
            testID="slime-setting-read-aloud"
          />
          <SettingsSwitch
            label={t("settings.slime.shortcuts.label")}
            hint={t("settings.slime.shortcuts.hint")}
            value={settings.slimeSpokenShortcuts}
            onValueChange={changeShortcuts}
            testID="slime-setting-shortcuts"
          />
          {settings.slimeSpokenShortcuts ? (
            <View>
              <SettingsRow label={t("settings.slime.shortcuts.phrasesTitle")} />
              {phrases.map((phrase) => (
                <SettingsRow key={phrase} label={phrase} />
              ))}
            </View>
          ) : null}
          <SlimeAssistantBlock />
          <SettingsRow label={t("settings.slime.avatar.gallery")} />
          <SlimeAvatarGallery chosen={settings.slimeAvatar} onChoose={changeAvatar} />
          <SettingsRow label={t("settings.slime.avatar.statesTitle")} />
          <SlimeAvatarStates avatar={settings.slimeAvatar} />
          <SlimeAvatarCredit />
        </SettingsCard>
      </SettingsSection>
      <SlimeVoiceBlock />
    </>
  );
}
