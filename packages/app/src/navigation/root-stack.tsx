import { DefaultTheme, Stack, ThemeProvider, type Theme } from "expo-router";
import type { ComponentProps, ComponentType, ReactNode } from "react";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useHosts } from "@/runtime/host-runtime";
import { ThemedStack } from "./themed-stack";

export const ROOT_STACK_SCREEN_OPTIONS = {
  headerShown: false,
  animation: "none" as const,
};

/**
 * The options of the stack on the surface of the floating window. On the web a screen of the
 * native stack paints two backgrounds of its own: the one of the theme of the navigation, and
 * the content of the screen. The window of the surface is transparent, and either would stand
 * on the desk as a block around the Slime: both are cleared there, the screens keep the rest.
 */
export const SURFACE_STACK_SCREEN_OPTIONS = {
  ...ROOT_STACK_SCREEN_OPTIONS,
  contentStyle: { backgroundColor: "transparent" },
} as const;

/** The theme of the navigation on the surface: its background is the one a screen paints. */
export const SURFACE_NAVIGATION_THEME: Theme = {
  ...DefaultTheme,
  colors: { ...DefaultTheme.colors, background: "transparent" },
};

export const COMPACT_DETAIL_OPTIONS = {
  animation: "default" as const,
};

export const COMPACT_SETTINGS_ROOT_OPTIONS = {
  gestureEnabled: false,
} as const;

const ROOT_STACK_NESTED_NAVIGATOR_SCREENS = ["h/[serverId]"] as const;
// Settings owns reactive typography leaves; its scroll and form state survive appearance edits.
const ROOT_STACK_SCREEN_OWNED_APPEARANCE = ["settings/[section]"] as const;

export const PROTECTED_ROOT_SCREENS = [
  "welcome",
  "settings/index",
  "settings/[section]",
  "settings/hosts/index",
  "new",
  "open-project",
  "sessions",
  "schedules",
  "schedules/[scheduleId]",
  "projects",
  "projects/[serverId]/[projectId]",
  "plugins/index",
] as const;

export const UNPROTECTED_ROOT_SCREENS = [
  "h/[serverId]",
  "slime",
  "plugins/hosts/[serverId]/[pluginId]/index",
  "plugins/hosts/[serverId]/[pluginId]/[screenId]",
  "plugins/directory/[owner]/[slug]",
  "settings/device-hosts/[serverId]",
  "settings/hosts/[serverId]/index",
  "settings/hosts/[serverId]/[hostSection]",
  "settings/hosts/[serverId]/plugins/[pluginId]/index",
  "settings/hosts/[serverId]/plugins/[pluginId]/[screenId]",
  "settings/hosts/[serverId]/plugin-directory/[owner]/[slug]",
  "settings/hosts/[serverId]/projects/index",
  "settings/hosts/[serverId]/projects/[projectId]",
  "settings/hosts/[serverId]/providers/[providerId]",
  "settings/hosts/[serverId]/agent-profiles/[profileId]",
  "settings/hosts/[serverId]/new-agent-profile",
] as const;

/** A page opened from a list in Settings or Plugins. */
function isDetailScreen(name: string): boolean {
  if (name === "settings/index" || name === "plugins/index") return false;
  return name.startsWith("settings/") || name.startsWith("plugins/");
}

export function resolveRootStackScreenOptions(
  name: string,
  isCompactLayout: boolean,
  hasHosts = false,
): typeof COMPACT_DETAIL_OPTIONS | typeof COMPACT_SETTINGS_ROOT_OPTIONS | undefined {
  if (!isCompactLayout) return undefined;
  if (name === "settings/index") {
    return hasHosts ? COMPACT_SETTINGS_ROOT_OPTIONS : undefined;
  }
  return isDetailScreen(name) ? COMPACT_DETAIL_OPTIONS : undefined;
}

/** The screen options of the root stack: the transparent content on the surface, the rest. */
export function resolveRootStackScreenOptionsForSurface(surface: boolean) {
  return surface ? SURFACE_STACK_SCREEN_OPTIONS : ROOT_STACK_SCREEN_OPTIONS;
}

type RootStackComponent = ComponentType<ComponentProps<typeof ThemedStack>>;
type RootScreenComponent = ComponentType<{
  name: string;
  options?: typeof COMPACT_DETAIL_OPTIONS | typeof COMPACT_SETTINGS_ROOT_OPTIONS;
}>;
type RootProtectedComponent = ComponentType<{ guard: boolean; children?: ReactNode }>;

export function AppRootStack({
  storeReady,
  surface = false,
  StackComponent = ThemedStack,
  ScreenComponent = Stack.Screen as RootScreenComponent,
  ProtectedComponent = Stack.Protected as RootProtectedComponent,
}: {
  storeReady: boolean;
  /** The stack stands on the surface of the floating window: its screens paint nothing. */
  surface?: boolean;
  StackComponent?: RootStackComponent;
  ScreenComponent?: RootScreenComponent;
  ProtectedComponent?: RootProtectedComponent;
}) {
  const isCompactLayout = useIsCompactFormFactor();
  const hasHosts = useHosts().length > 0;
  const stack = (
    <StackComponent
      screenOptions={resolveRootStackScreenOptionsForSurface(surface)}
      nestedNavigatorScreens={ROOT_STACK_NESTED_NAVIGATOR_SCREENS}
      screenOwnedAppearance={ROOT_STACK_SCREEN_OWNED_APPEARANCE}
    >
      <ScreenComponent name="index" />
      <ProtectedComponent guard={storeReady}>
        {PROTECTED_ROOT_SCREENS.map((name) => (
          <ScreenComponent
            key={name}
            name={name}
            options={resolveRootStackScreenOptions(name, isCompactLayout, hasHosts)}
          />
        ))}
      </ProtectedComponent>
      {UNPROTECTED_ROOT_SCREENS.map((name) => (
        <ScreenComponent
          key={name}
          name={name}
          options={resolveRootStackScreenOptions(name, isCompactLayout, hasHosts)}
        />
      ))}
    </StackComponent>
  );
  // The background of a screen comes from the theme of the navigation: on the surface the
  // navigator reads a theme that paints nothing.
  return surface ? <ThemeProvider value={SURFACE_NAVIGATION_THEME}>{stack}</ThemeProvider> : stack;
}
