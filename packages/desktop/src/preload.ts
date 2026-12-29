import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { BrowserKeyboardPolicy } from "./features/browser-keyboard/index.js";
import type { HostTransportSpec } from "@getpaseo/protocol/host-target";
import type { PaseoInternalLinkTarget } from "@getpaseo/protocol/internal-link";
import type { BrowserProxyStatusSnapshot } from "./features/browser-proxy/index.js";
import type { DesktopWindowChromeMode } from "./window/chrome.js";

// This preload runs in Electron's sandbox and is tsc-compiled (not bundled), so it MUST
// NOT emit any runtime module load other than "electron" — a require() of a local or
// third-party module throws and aborts the preload before exposeInMainWorld runs, leaving
// window.paseoDesktop undefined (the 0.1.108 regression, #2103). Keep this literal in sync
// with PASEO_BROWSER_PROFILE_PARTITION in features/browser-profile.ts; preload-sandbox.test.ts
// guards both the no-local-import rule and this drift. Type-only imports are fine (erased at emit).
const PASEO_BROWSER_PROFILE_PARTITION = "persist:paseo-browser";

type EventHandler = (payload: unknown) => void;

function readArgValue(prefix: string): string | undefined {
  return process.argv.find((argument) => argument.startsWith(prefix))?.slice(prefix.length);
}

function readWindowChromeMode(): DesktopWindowChromeMode {
  const prefix = "--paseo-window-chrome-mode=";
  const value = process.argv.find((argument) => argument.startsWith(prefix))?.slice(prefix.length);
  if (value === "native-mac" || value === "custom-windows" || value === "custom-linux") {
    return value;
  }
  // COMPAT(windowChromeMode): added in v0.5.3; remove after 2026-11-25.
  if (process.platform === "darwin") return "native-mac";
  return process.platform === "linux" ? "custom-linux" : "custom-windows";
}

interface AttachedBrowserRegistration {
  partition: string;
  browserId: string;
  serverId: string;
  workspaceId: string;
  webContentsId: number;
}

/**
 * Snapshot of the floating Slime window, answered by `paseo:slime:get` and `paseo:slime:toggle`;
 * `paseo:slime:navigate-main-window` opens a route in a main window, `paseo:slime:route-ready`
 * hands back the route queued for this renderer while it loaded, and `paseo:slime:voice` answers
 * whether this window carries the voice of the Slime.
 */
interface DesktopSlimeStateSnapshot {
  visible: boolean;
  bounds: { x: number; y: number } | null;
}

contextBridge.exposeInMainWorld("paseoDesktop", {
  platform: process.platform,
  deviceName: readArgValue("--paseo-device-name="),
  osVersion: readArgValue("--paseo-os-version="),
  windowChromeMode: readWindowChromeMode(),
  browserHostLabel: readArgValue("--paseo-browser-host-label="),
  browserHostInstanceId: readArgValue("--paseo-browser-host-instance-id="),
  invoke: (command: string, args?: Record<string, unknown>) =>
    ipcRenderer.invoke("paseo:invoke", command, args),
  getPendingOpenProject: () =>
    ipcRenderer.invoke("paseo:get-pending-open-project") as Promise<string | null>,
  agentNavigation: {
    ready: () =>
      ipcRenderer.invoke("paseo:agent-navigation:ready") as Promise<PaseoInternalLinkTarget | null>,
  },
  events: {
    on: (event: string, handler: EventHandler): Promise<() => void> => {
      const listener = (_ipcEvent: Electron.IpcRendererEvent, payload: unknown) => {
        handler(payload);
      };
      ipcRenderer.on(`paseo:event:${event}`, listener);
      return Promise.resolve(() => {
        ipcRenderer.removeListener(`paseo:event:${event}`, listener);
      });
    },
  },
  window: {
    openNew: (options?: { pendingOpenProjectPath?: string | null }) =>
      ipcRenderer.invoke("paseo:window:openNew", options),
    /** Shows the dashboard: the window that waits hidden since the launch, else a new one. */
    showDashboard: () => ipcRenderer.invoke("paseo:window:showDashboard"),
    getCurrentWindow: () => ({
      minimize: () => ipcRenderer.invoke("paseo:window:minimize"),
      close: () => ipcRenderer.invoke("paseo:window:close"),
      toggleMaximize: () => ipcRenderer.invoke("paseo:window:toggleMaximize"),
      isMaximized: () => ipcRenderer.invoke("paseo:window:isMaximized"),
      setFullscreen: (fullscreen: boolean) =>
        ipcRenderer.invoke("paseo:window:setFullscreen", fullscreen),
      isFullscreen: () => ipcRenderer.invoke("paseo:window:isFullscreen"),
      updateChrome: (update: { backgroundColor?: string; trafficLightOffsetY?: number }) =>
        ipcRenderer.invoke("paseo:window:updateChrome", update),
      onResized: (handler: EventHandler): (() => void) => {
        const listener = (_ipcEvent: Electron.IpcRendererEvent, payload: unknown) => {
          handler(payload);
        };
        ipcRenderer.on("paseo:window:resized", listener);
        return () => {
          ipcRenderer.removeListener("paseo:window:resized", listener);
        };
      },
      setBadgeCount: (count?: number) => ipcRenderer.invoke("paseo:window:setBadgeCount", count),
    }),
  },
  slime: {
    get: () => ipcRenderer.invoke("paseo:slime:get") as Promise<DesktopSlimeStateSnapshot>,
    toggle: () => ipcRenderer.invoke("paseo:slime:toggle") as Promise<DesktopSlimeStateSnapshot>,
    navigateMainWindow: (route: string) =>
      ipcRenderer.invoke("paseo:slime:navigate-main-window", route) as Promise<boolean>,
    /** Grows the floating window into the drawer of the quick view, and takes the size back. */
    setQuickViewOpen: (open: boolean, contentHeight?: number) =>
      ipcRenderer.invoke("paseo:slime:quick-view", open, contentHeight) as Promise<boolean>,
    /** Sizes the open drawer again for the content height the renderer measured. */
    drawerHeight: (contentHeight: number) =>
      ipcRenderer.invoke("paseo:slime:drawer-height", contentHeight) as Promise<boolean>,
    /** The hand: a drag of the figure moves the window with the pointer, in content points. */
    dragBegin: (point: { x: number; y: number }) =>
      ipcRenderer.invoke("paseo:slime:drag-begin", point) as Promise<boolean>,
    dragMove: (point: { x: number; y: number }) =>
      ipcRenderer.invoke("paseo:slime:drag-move", point) as Promise<boolean>,
    dragEnd: () => ipcRenderer.invoke("paseo:slime:drag-end") as Promise<boolean>,
    /** Lets the clicks of the empty parts of the window reach what is behind it. */
    setIgnoreMouseEvents: (ignore: boolean) =>
      ipcRenderer.invoke("paseo:slime:ignore-mouse", ignore) as Promise<boolean>,
    /** Pops the native menu of the template up over the floating window. */
    contextMenu: (template: unknown) =>
      ipcRenderer.invoke("paseo:slime:context-menu", template) as Promise<boolean>,
    /**
     * The native menu of this shell carries the two submenus of the avatars, Chibi and
     * Animation: the renderer sends them only when this flag stands.
     */
    // COMPAT(slimeMenuClips): added in v0.23.0, remove gate after 2027-06-27.
    menuClips: true,
    /** The handshake of this renderer: hands back the route queued for it while it loaded. */
    routeReady: () => ipcRenderer.invoke("paseo:slime:route-ready") as Promise<string | null>,
    voice: () => ipcRenderer.invoke("paseo:slime:voice") as Promise<boolean>,
    /**
     * The talk of the whole machine: the global shortcut fired while the companion is shown,
     * and the renderer toggles a talk to the Slime. `talkShortcut` words the combination for
     * this platform, as Apple keyboards print it (Option), and names the same key as
     * `slimeTalkAcceleratorOf` in the main process.
     */
    // COMPAT(slimeTalk): added in v0.23.0, remove gate after 2027-06-27.
    onTalk: (handler: EventHandler): (() => void) => {
      const listener = (_ipcEvent: Electron.IpcRendererEvent, payload: unknown) => {
        handler(payload);
      };
      ipcRenderer.on("paseo:event:slime-talk", listener);
      return () => {
        ipcRenderer.removeListener("paseo:event:slime-talk", listener);
      };
    },
    // COMPAT(slimeTalk): added in v0.23.0, remove gate after 2027-06-27.
    talkShortcut: process.platform === "darwin" ? "Option+Space" : "Ctrl+Shift+Space",
  },
  dialog: {
    ask: (message: string, options?: Record<string, unknown>) =>
      ipcRenderer.invoke("paseo:dialog:ask", message, options),
    askWithCheckbox: (message: string, options: Record<string, unknown>) =>
      ipcRenderer.invoke("paseo:dialog:askWithCheckbox", message, options),
    open: (options?: Record<string, unknown>) => ipcRenderer.invoke("paseo:dialog:open", options),
  },
  notification: {
    isSupported: () => ipcRenderer.invoke("paseo:notification:isSupported"),
    sendNotification: (payload: { title: string; body?: string; data?: Record<string, unknown> }) =>
      ipcRenderer.invoke("paseo:notification:send", payload),
  },
  opener: {
    openUrl: (url: string) => ipcRenderer.invoke("paseo:opener:openUrl", url),
    listAllowedProtocols: () =>
      ipcRenderer.invoke("paseo:opener:listAllowedProtocols") as Promise<string[]>,
    resetAllowedProtocols: () =>
      ipcRenderer.invoke("paseo:opener:resetAllowedProtocols") as Promise<void>,
  },
  editor: {
    listTargets: (input?: { workspacePath?: string }) =>
      ipcRenderer.invoke("paseo:editor:listTargets", input),
    openTarget: (input: {
      editorId: string;
      workspacePath: string;
      filePath?: string;
      line?: number;
      column?: number;
    }) => ipcRenderer.invoke("paseo:editor:openTarget", input),
    openDefaultApp: (input: { path: string }) =>
      ipcRenderer.invoke("paseo:editor:openDefaultApp", input),
  },
  webUtils: {
    getPathForFile: (file: File) => webUtils.getPathForFile(file),
  },
  menu: {
    showContextMenu: (input?: Record<string, unknown>) =>
      ipcRenderer.invoke("paseo:menu:showContextMenu", input),
    setCapturingShortcut: (capturing: boolean) =>
      ipcRenderer.invoke("paseo:menu:set-capturing-shortcut", capturing),
    reportEditCommand: (requestId: string, handled: boolean) =>
      ipcRenderer.invoke("paseo:menu:edit-command-handled", { requestId, handled }),
  },
  browser: {
    setShortcutPolicy: (input: BrowserKeyboardPolicy) =>
      ipcRenderer.invoke("paseo:browser:set-shortcut-policy", input),
    profilePartition: PASEO_BROWSER_PROFILE_PARTITION,
    listProfiles: () => ipcRenderer.invoke("paseo:browser:list-profiles"),
    createProfile: (input: unknown) => ipcRenderer.invoke("paseo:browser:create-profile", input),
    renameProfile: (input: unknown) => ipcRenderer.invoke("paseo:browser:rename-profile", input),
    removeProfile: (input: unknown) => ipcRenderer.invoke("paseo:browser:remove-profile", input),
    registerAttachedBrowser: (input: AttachedBrowserRegistration) =>
      ipcRenderer.invoke("paseo:browser:register-attached", input),
    unregisterWorkspaceBrowser: (browserId: string) =>
      ipcRenderer.invoke("paseo:browser:unregister-workspace-browser", browserId),
    setWorkspaceActiveBrowser: (input: {
      serverId: string;
      workspaceId: string;
      browserId: string | null;
    }) => ipcRenderer.invoke("paseo:browser:set-workspace-active-browser", input),
    focus: (browserId: string) => ipcRenderer.invoke("paseo:browser:focus", browserId),
    openDevTools: (browserId: string) =>
      ipcRenderer.invoke("paseo:browser:open-devtools", browserId),
    clearProfile: (input?: {
      slug?: string;
      legacyBrowserIds?: string[];
      hostServerIds?: string[];
    }) => ipcRenderer.invoke("paseo:browser:clear-profile", input),
    ensureHostProxy: (input: {
      serverId: string;
      target: HostTransportSpec;
      profileSlug?: string;
      forceReconnect?: boolean;
    }) =>
      ipcRenderer.invoke(
        "paseo:browser-proxy:ensure-host",
        input,
      ) as Promise<BrowserProxyStatusSnapshot>,
    updateHostProxyTarget: (input: { serverId: string; target: HostTransportSpec }) =>
      ipcRenderer.invoke("paseo:browser-proxy:update-target", input),
    getHostProxyStatus: (serverId: string) =>
      ipcRenderer.invoke(
        "paseo:browser-proxy:get-status",
        serverId,
      ) as Promise<BrowserProxyStatusSnapshot | null>,
    releaseHostProxy: (serverId: string) =>
      ipcRenderer.invoke("paseo:browser-proxy:release-host", serverId),
    deliverProxyTicket: (input: { requestId: string; ticket?: string; error?: string }) =>
      ipcRenderer.invoke("paseo:browser-proxy:deliver-ticket", input),
    executeAutomationCommand: (
      request: Record<string, unknown>,
      context: { serverId: string; uploadRoot: string | null },
    ) => ipcRenderer.invoke("paseo:browser:execute-automation-command", request, context),
    acknowledgeFocusGuard: (input: { token: string; composing: boolean }) =>
      ipcRenderer.send("paseo:browser:focus-guard-ready", input),
    captureElement: (
      browserId: string,
      rect: { x: number; y: number; width: number; height: number },
    ) => ipcRenderer.invoke("paseo:browser:capture-element", browserId, rect),
    copyElement: (payload: { text?: string; imageDataUrl?: string }) =>
      ipcRenderer.invoke("paseo:browser:copy-element", payload),
  },
});
