import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import { ipcMain } from "electron";
import type {
  BrowserWindowConstructorOptions,
  Rectangle,
  WebContents,
  WebPreferences,
  WindowOpenHandlerResponse,
} from "electron";
import { slimeOpenRouteOf } from "@getpaseo/protocol/slime/open-route";

import type { WorkArea } from "../settings/window-state.js";
import { APP_SCHEME } from "../app-scheme.js";
import {
  SLIME_WINDOW_SIZE,
  resolveSlimeWindowBounds,
  resolveSlimeWindowDrawerBounds,
  slimeFigureOfWindowBounds,
  type SlimeFigurePosition,
} from "./slime-window-position.js";

/** Route the Slime window loads, on whatever URL scheme the app uses. */
export const SLIME_WINDOW_ROUTE = "/slime?surface=slime";

/** Saved next to `window-state.json`, in the same userData folder. */
export const SLIME_WINDOW_STATE_FILENAME = "slime-window-state.json";

const SLIME_WINDOW_STATE_SAVE_DEBOUNCE_MS = 400;

export interface SlimeWindowPosition {
  x: number;
  y: number;
}

export interface SlimeWindowBoundsStore {
  /** Returns the persisted figure position, or null when nothing usable is stored. */
  load(): Promise<SlimeWindowPosition | null>;
  /** Persists the figure position atomically off the main thread (serialized async writes only). */
  save(position: SlimeWindowPosition): Promise<void>;
}

interface PersistedSlimeWindowDocument {
  version: 2;
  /** The top left corner of the square of the figure: the position that is kept. */
  figure: SlimeWindowPosition | null;
}

/**
 * Where the figure sat inside the old window of version 1 (a sheet of 180 by 220 that kept the
 * top left of the whole window): the sheet kept a padding of 8 and the figure drew in a square
 * of 56 at its top right.
 */
const SLIME_FIGURE_OFFSET_IN_WINDOW_V1 = { x: 180 - 8 - 56, y: 8 };

export function createSlimeWindowBoundsStore({
  userDataPath,
}: {
  userDataPath: string;
}): SlimeWindowBoundsStore {
  const filePath = path.join(userDataPath, SLIME_WINDOW_STATE_FILENAME);
  let persistQueue: Promise<void> = Promise.resolve();

  function coercePosition(input: unknown): SlimeWindowPosition | null {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      return null;
    }
    const record = input as Record<string, unknown>;
    const x = record.x;
    const y = record.y;
    if (typeof x !== "number" || !Number.isFinite(x)) {
      return null;
    }
    if (typeof y !== "number" || !Number.isFinite(y)) {
      return null;
    }
    return { x: Math.round(x), y: Math.round(y) };
  }

  async function writeDocument(document: PersistedSlimeWindowDocument): Promise<void> {
    const contents = `${JSON.stringify(document, null, 2)}\n`;
    await mkdir(userDataPath, { recursive: true });
    const tempFilePath = `${filePath}.tmp.${process.pid}.${randomUUID()}`;
    await writeFile(tempFilePath, contents, "utf8");
    await rename(tempFilePath, filePath);
  }

  return {
    async load(): Promise<SlimeWindowPosition | null> {
      let raw: string;
      try {
        raw = await readFile(filePath, "utf8");
      } catch (error) {
        // Nothing saved: the first launch has no file yet, and an unreadable file (bad
        // permissions, a directory in the way) must not keep the Slime from showing for the
        // whole session. The place is lost, never the companion.
        console.warn("[slime-window] failed to read the Slime position", error);
        return null;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch (error) {
        // A corrupted file shouldn't block launch; non-critical state falls back.
        if (error instanceof SyntaxError) {
          return null;
        }
        throw error;
      }

      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return null;
      }
      const document = parsed as { version?: unknown; figure?: unknown; position?: unknown };
      if (document.version === 2) {
        return coercePosition(document.figure);
      }
      // COMPAT(slimeFigureState): added in v0.23.0, remove gate after 2027-06-27. Version 1 kept
      // the top left of the window; the figure sat 116 right and 8 down of that corner.
      if (document.version === 1) {
        const position = coercePosition(document.position);
        if (!position) {
          return null;
        }
        return {
          x: position.x + SLIME_FIGURE_OFFSET_IN_WINDOW_V1.x,
          y: position.y + SLIME_FIGURE_OFFSET_IN_WINDOW_V1.y,
        };
      }
      return null;
    },

    async save(position: SlimeWindowPosition): Promise<void> {
      const document: PersistedSlimeWindowDocument = { version: 2, figure: position };
      const queued = persistQueue.then(
        () => writeDocument(document),
        () => writeDocument(document),
      );
      persistQueue = queued.then(
        () => undefined,
        () => undefined,
      );
      await queued;
    },
  };
}

export interface SlimeDisplay {
  id: number;
  workArea: WorkArea;
}

/** The subset of Electron's `screen` the Slime window needs. */
export interface SlimeScreen {
  getPrimaryDisplay(): SlimeDisplay;
  getAllDisplays(): SlimeDisplay[];
  on(event: "display-removed" | "display-metrics-changed", listener: () => void): unknown;
}

/** The subset of Electron's `BrowserWindow` the Slime window needs. */
export interface SlimeWindowInstance {
  showInactive(): void;
  hide(): void;
  close(): void;
  /** Destroys the window without emitting close events (used after a failed load). */
  destroy(): void;
  isVisible(): boolean;
  isDestroyed(): boolean;
  getBounds(): Rectangle;
  setBounds(bounds: Rectangle): void;
  /** Joins every space and shows over a full screen, as a companion does. */
  setVisibleOnAllWorkspaces(visible: boolean): void;
  /** Lets the clicks of the empty parts of the window reach what is behind it. */
  setIgnoreMouseEvents(ignore: boolean, options?: { forward?: boolean }): void;
  /** Whether the user can close the window; the application always can, through close() below. */
  isClosable(): boolean;
  setClosable(closable: boolean): void;
  loadURL(url: string): Promise<void>;
  once(event: "ready-to-show", listener: () => void): unknown;
  on(event: "move", listener: () => void): unknown;
  on(event: "close", listener: () => void): unknown;
  on(event: "closed", listener: () => void): unknown;
  /** The renderer the window draws in: what the transport registration attaches to. */
  webContents: WebContents;
}

export interface SlimeWindowManagerDeps {
  createWindow: (options: BrowserWindowConstructorOptions) => SlimeWindowInstance;
  screen: SlimeScreen;
  boundsStore: SlimeWindowBoundsStore;
  /** Builds the URL the window loads for a route, in production and development alike. */
  resolveAppUrl: (route: string) => string;
  /** Renderer preferences for the Slime surface (preload, context isolation): main owns the policy. */
  webPreferences?: WebPreferences;
  /**
   * Called once for every window the manager builds, with the window itself: the transport of
   * the daemon attaches to its renderer there, so the surface of the floating window reaches
   * the hosts like a main window does. The manager builds a fresh window after a failed load,
   * and this runs for that one too.
   */
  onWindowCreated?: (win: SlimeWindowInstance) => void;
  /**
   * Called whenever the requested state changes, so listeners like the
   * application menu can rebuild a checkbox that follows the request.
   */
  onVisibilityChanged?: (visible: boolean) => void;
  /**
   * Called once the floating window is on screen, and once it has left the
   * screen: what the renderers follow, since the Slime a main window draws
   * stands down while the floating one is up, and no screen may be left
   * without a Slime while the floating one is still loading.
   */
  onPresenceChanged?: (onScreen: boolean) => void;
  /** The platform the window runs on; the process one when left out. */
  platform?: NodeJS.Platform;
}

export interface SlimeWindowState {
  visible: boolean;
  bounds: SlimeWindowPosition | null;
}

export interface SlimeWindowManager {
  /** Creates the window on first use, shows it once its content is ready. */
  show(): Promise<void>;
  /** Hides the window and keeps it for the next show. */
  hide(): void;
  toggle(): Promise<void>;
  /**
   * Grows the window into the drawer of the quick view, and takes the closed size back when it
   * closes: the square of the figure stays where it is on the screen. `contentHeight` is the
   * height the renderer measured for the drawer's content; without it the drawer takes the room
   * it has. False without a window or a destroyed one.
   */
  setQuickViewOpen(open: boolean, contentHeight?: number): boolean;
  /**
   * Keeps the height the renderer measured for the drawer, and sizes the open drawer again by
   * it. A height reported while the drawer still stands closed is kept for its next open. False
   * while closed (the bounds are not touched).
   */
  setQuickViewContentHeight(contentHeight: number): boolean;
  /**
   * The hand: a drag of the figure moves the window with the pointer, in content coordinates of
   * the window. The position is kept when the drag ends. False without a window.
   */
  beginPointerDrag(point: { x: number; y: number }): boolean;
  movePointerDrag(point: { x: number; y: number }): boolean;
  endPointerDrag(): boolean;
  /**
   * Lets the clicks of the empty parts of the window reach what is behind it, and takes the
   * clicks back for the whole window. False without a window.
   */
  setIgnoreMouseEvents(ignore: boolean): boolean;
  /** What the manager last asked of the window: true while the empty parts pass clicks through. */
  isIgnoringMouseEvents(): boolean;
  get(): SlimeWindowState;
  close(): void;
}

/**
 * The floating Slime: a frameless, transparent, always-on-top window without a
 * task bar entry, shown without stealing focus (showInactive), on every space
 * and over a full screen, so the window the user works in keeps it. One window
 * at most: repeated shows reuse it. The position of the square of the figure is
 * persisted (debounced like the main window, async writes only) and clamped
 * again whenever a display goes away or changes.
 */
export function createSlimeWindowManager(deps: SlimeWindowManagerDeps): SlimeWindowManager {
  const platform = deps.platform ?? process.platform;
  let win: SlimeWindowInstance | null = null;
  let ready = false;
  let showIntent = false;
  let quickViewOpen = false;
  let creating: Promise<void> | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let lastKnownFigure: SlimeFigurePosition | null = null;
  let ignoringMouse = false;
  /**
   * The drag in progress: the content point the drag began at. The window follows from where it
   * really stands, so the point itself is all the state a move needs.
   */
  let drag: { originX: number; originY: number } | null = null;
  /**
   * The drawer height the renderer last measured, kept for the clamps while the drawer is open
   * and for the next open: a report that lands while the drawer still stands closed must not be
   * dropped, or a small content would never be reported at all.
   */
  let drawerContentHeight: number | null = null;

  function setVisible(next: boolean): void {
    if (showIntent === next) {
      return;
    }
    showIntent = next;
    deps.onVisibilityChanged?.(next);
  }

  /** Whether the floating window is on screen, as opposed to asked for. */
  let onScreen = false;

  function setOnScreen(next: boolean): void {
    if (onScreen === next) {
      return;
    }
    onScreen = next;
    deps.onPresenceChanged?.(next);
  }

  function workAreasPrimaryFirst(): WorkArea[] {
    const primary = deps.screen.getPrimaryDisplay();
    const others = deps.screen.getAllDisplays().filter((display) => display.id !== primary.id);
    return [primary, ...others].map((display) => display.workArea);
  }

  function currentBounds(): Rectangle | null {
    if (!win || win.isDestroyed()) {
      return null;
    }
    return win.getBounds();
  }

  function captureFigure(): SlimeFigurePosition | null {
    const bounds = currentBounds();
    if (bounds) {
      lastKnownFigure = slimeFigureOfWindowBounds(bounds);
    }
    return lastKnownFigure;
  }

  function persistFigure(): void {
    const figure = lastKnownFigure;
    if (!figure) {
      return;
    }
    void deps.boundsStore.save(figure).catch((error: unknown) => {
      console.warn("[slime-window] failed to persist the Slime position", error);
    });
  }

  function scheduleBoundsSave(): void {
    if (!captureFigure()) {
      return;
    }
    // The figure does not move when the drawer opens or closes: what is saved is always its own.
    if (saveTimer !== null) {
      clearTimeout(saveTimer);
    }
    saveTimer = setTimeout(() => {
      saveTimer = null;
      persistFigure();
    }, SLIME_WINDOW_STATE_SAVE_DEBOUNCE_MS);
  }

  function applyBounds(bounds: Rectangle): void {
    if (!win || win.isDestroyed()) {
      return;
    }
    win.setBounds(bounds);
    captureFigure();
  }

  function clampToVisibleDisplays(): void {
    const bounds = currentBounds();
    if (!bounds) {
      return;
    }
    const figure = slimeFigureOfWindowBounds(bounds);
    const resolved = quickViewOpen
      ? resolveSlimeWindowDrawerBounds(
          bounds,
          drawerContentHeight ?? Number.POSITIVE_INFINITY,
          workAreasPrimaryFirst(),
          0,
        )
      : resolveSlimeWindowBounds(figure, workAreasPrimaryFirst(), 0);
    if (!resolved || !win || win.isDestroyed()) {
      return;
    }
    if (resolved.x === bounds.x && resolved.y === bounds.y && resolved.height === bounds.height) {
      return;
    }
    applyBounds(resolved);
    if (!quickViewOpen) {
      persistFigure();
    }
  }

  async function createWindow(): Promise<void> {
    const saved = await deps.boundsStore.load();
    const resolved = resolveSlimeWindowBounds(saved, workAreasPrimaryFirst(), 0);
    // showInactive keeps the Slime from stealing the focus when it appears,
    // but the first press or drag still activates the application and makes
    // it the key window. A truly non-activating panel would need
    // focusable: false, which would cost the keyboard in the quick view (a
    // field to type or dictate an order into): the window stays focusable,
    // and a real run decides whether the quick view can live without it.
    const next = deps.createWindow({
      ...SLIME_WINDOW_SIZE,
      ...(resolved ? { x: resolved.x, y: resolved.y } : {}),
      frame: false,
      transparent: true,
      // Nothing is painted behind the page: what stands on the desk is what the page draws,
      // the figure alone while the quick view is closed.
      backgroundColor: "#00000000",
      alwaysOnTop: true,
      hasShadow: false,
      skipTaskbar: true,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      // Not closable by the user: a press on the figure followed by Cmd+W must not close the
      // window behind the back of the visibility setting. The application closes it itself.
      closable: false,
      show: false,
      ...(deps.webPreferences ? { webPreferences: deps.webPreferences } : {}),
    });
    win = next;
    if (resolved) {
      lastKnownFigure = slimeFigureOfWindowBounds(resolved);
    }
    next.once("ready-to-show", () => {
      ready = true;
      if (showIntent && !next.isDestroyed()) {
        next.showInactive();
        setOnScreen(true);
      }
    });
    // On every space and over a full screen, as a companion is.
    next.setVisibleOnAllWorkspaces(true);
    next.on("move", scheduleBoundsSave);
    next.on("close", () => {
      setVisible(false);
      setOnScreen(false);
      if (saveTimer !== null) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      captureFigure();
      persistFigure();
    });
    next.on("closed", () => {
      if (win !== next) {
        return;
      }
      if (saveTimer !== null) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      win = null;
      ready = false;
      quickViewOpen = false;
      drawerContentHeight = null;
      ignoringMouse = false;
      drag = null;
      setVisible(false);
      setOnScreen(false);
    });
    try {
      // Inside the try: a registration that throws destroys the window like a
      // failed load does, so nothing half built is left behind.
      deps.onWindowCreated?.(next);
      await next.loadURL(deps.resolveAppUrl(SLIME_WINDOW_ROUTE));
    } catch (error) {
      // A failed load leaves a blank hidden window that no later show would
      // ever reveal (ready stays false): destroy it so the next show builds a
      // fresh one. destroy() emits no close or closed event, so the state is
      // reset here.
      if (!next.isDestroyed()) {
        next.destroy();
      }
      if (win === next) {
        win = null;
        ready = false;
        quickViewOpen = false;
        drawerContentHeight = null;
        ignoringMouse = false;
        drag = null;
        setVisible(false);
        setOnScreen(false);
      }
      throw error;
    }
  }

  /** Takes the clicks back for the whole window, whatever the renderer last asked. */
  function resetIgnoreMouse(): void {
    if (!ignoringMouse) {
      return;
    }
    ignoringMouse = false;
    if (win && !win.isDestroyed()) {
      win.setIgnoreMouseEvents(false, { forward: false });
    }
  }

  function show(): Promise<void> {
    setVisible(true);
    if (win && !win.isDestroyed()) {
      if (ready) {
        // A window shown again starts taking its clicks: the renderer recomputes the
        // pass-through from where the pointer stands once it hears of the show.
        resetIgnoreMouse();
        win.showInactive();
        setOnScreen(true);
      }
      return Promise.resolve();
    }
    creating ??= createWindow()
      .catch((error: unknown) => {
        setVisible(false);
        setOnScreen(false);
        throw error;
      })
      .finally(() => {
        creating = null;
      });
    return creating;
  }

  function hide(): void {
    setVisible(false);
    if (win && !win.isDestroyed()) {
      // The window is never shown again grown without its quick view: hiding
      // collapses it, so the show brings the Slime at its closed size.
      applyQuickViewBounds(false);
      // And it takes its clicks back while off the screen.
      resetIgnoreMouse();
      win.hide();
    }
    setOnScreen(false);
  }

  async function toggle(): Promise<void> {
    if (get().visible) {
      hide();
      return;
    }
    await show();
  }

  /**
   * Sets the bounds the window takes at the size of the state asked for, anchored on the square
   * of the figure and clamped inside the displays. False without a window or a destroyed one.
   */
  function applyQuickViewBounds(open: boolean, contentHeight?: number): boolean {
    if (!win || win.isDestroyed()) {
      return false;
    }
    const bounds = win.getBounds();
    let resolved: Rectangle | null;
    if (open) {
      if (
        typeof contentHeight === "number" &&
        Number.isFinite(contentHeight) &&
        contentHeight > 0
      ) {
        drawerContentHeight = contentHeight;
      }
      resolved = resolveSlimeWindowDrawerBounds(
        bounds,
        drawerContentHeight ?? Number.POSITIVE_INFINITY,
        workAreasPrimaryFirst(),
        0,
      );
    } else {
      // The measured height is kept for the next open: a report that reached main while the
      // drawer still stood closed must not be dropped.
      resolved = resolveSlimeWindowBounds(
        slimeFigureOfWindowBounds(bounds),
        workAreasPrimaryFirst(),
        0,
      );
    }
    if (!resolved) {
      return false;
    }
    quickViewOpen = open;
    applyBounds(resolved);
    if (!open) {
      // The close brings the Slime back to its own place: the figure never moved, and its place
      // is what persists.
      persistFigure();
    }
    return true;
  }

  function setQuickViewOpen(open: boolean, contentHeight?: number): boolean {
    return applyQuickViewBounds(open, contentHeight);
  }

  function setQuickViewContentHeight(contentHeight: number): boolean {
    if (!quickViewOpen) {
      // The drawer still stands closed (the renderer measured while the open command was still
      // on its way): the height is kept for the open to size the drawer by it.
      drawerContentHeight = contentHeight;
      return false;
    }
    return applyQuickViewBounds(true, contentHeight);
  }

  function beginPointerDrag(point: { x: number; y: number }): boolean {
    const bounds = currentBounds();
    if (!bounds) {
      return false;
    }
    drag = { originX: point.x, originY: point.y };
    return true;
  }

  function movePointerDrag(point: { x: number; y: number }): boolean {
    if (!drag) {
      return beginPointerDrag(point) && movePointerDrag(point);
    }
    const current = currentBounds();
    if (!current) {
      drag = null;
      return false;
    }
    // The target is read from where the window really stands now and from the point the drag
    // began at: the renderer measures the pointer against the window it sees, so each move asks
    // for exactly the displacement of the hand, whatever the last move applied.
    const desired = {
      x: current.x + (point.x - drag.originX),
      y: current.y + (point.y - drag.originY),
      width: current.width,
      height: current.height,
    };
    const resolved = quickViewOpen
      ? resolveSlimeWindowDrawerBounds(
          desired,
          drawerContentHeight ?? Number.POSITIVE_INFINITY,
          workAreasPrimaryFirst(),
          0,
        )
      : resolveSlimeWindowBounds(slimeFigureOfWindowBounds(desired), workAreasPrimaryFirst(), 0);
    if (!resolved) {
      // No display known: the window keeps the bounds it already has.
      return true;
    }
    applyBounds(resolved);
    return true;
  }

  function endPointerDrag(): boolean {
    if (!drag) {
      return false;
    }
    drag = null;
    captureFigure();
    persistFigure();
    return true;
  }

  function setIgnoreMouseEvents(ignore: boolean): boolean {
    if (!win || win.isDestroyed()) {
      return false;
    }
    if (ignore && platform === "linux") {
      // Linux: forward only reaches the renderer on darwin and win32, so once the clicks pass
      // through nothing would ever tell the renderer where the pointer is and no pointer move
      // could take the clicks back: the pass-through is refused, the window keeps its clicks.
      return false;
    }
    ignoringMouse = ignore;
    // The empty parts let the clicks through, and still tell the renderer where the pointer is,
    // so it can take the window back when the pointer comes over the figure or a phrase.
    win.setIgnoreMouseEvents(ignore, { forward: ignore });
    return true;
  }

  function get(): SlimeWindowState {
    const bounds = currentBounds();
    return {
      visible: showIntent,
      bounds: bounds ? { x: bounds.x, y: bounds.y } : null,
    };
  }

  function close(): void {
    if (win && !win.isDestroyed()) {
      // The window is not closable by the user (closable false keeps a press on the figure
      // followed by Cmd+W from closing it behind the back of the setting); the application's
      // own close allows itself the closability for this one call.
      if (!win.isClosable()) {
        win.setClosable(true);
      }
      win.close();
    }
  }

  deps.screen.on("display-removed", clampToVisibleDisplays);
  deps.screen.on("display-metrics-changed", clampToVisibleDisplays);

  return {
    show,
    hide,
    toggle,
    setQuickViewOpen,
    setQuickViewContentHeight,
    beginPointerDrag,
    movePointerDrag,
    endPointerDrag,
    setIgnoreMouseEvents,
    isIgnoringMouseEvents: () => ignoringMouse,
    get,
    close,
  };
}

/**
 * Windows and Linux quit when the window list empties (window-all-closed), but
 * a hidden Slime window would keep that list non-empty forever: closing the
 * last main window must close the Slime too, so the list empties and the
 * application quits. macOS keeps the application alive with no windows.
 */
export function shouldCloseSlimeAfterLastMainWindowClosed(input: {
  platform: NodeJS.Platform;
  remainingMainWindowCount: number;
}): boolean {
  return input.platform !== "darwin" && input.remainingMainWindowCount === 0;
}

/** What main.ts runs when a main window closed: decide, then close the Slime. */
export function closeSlimeAfterLastMainWindowClosed(input: {
  platform: NodeJS.Platform;
  remainingMainWindowCount: number;
  slimeWindowManager: SlimeWindowManager | null;
}): boolean {
  if (!shouldCloseSlimeAfterLastMainWindowClosed(input)) {
    return false;
  }
  input.slimeWindowManager?.close();
  return true;
}

/** The part of a window the Slime navigation guards attach to. */
export interface SlimeWindowNavigationSurface {
  webContents: {
    on(
      event: "will-navigate",
      listener: (event: { preventDefault(): void }, url: string) => void,
    ): unknown;
    on(
      event: "will-frame-navigate",
      listener: (event: { isMainFrame: boolean; preventDefault(): void; url: string }) => void,
    ): unknown;
    setWindowOpenHandler(handler: (details: { url: string }) => WindowOpenHandlerResponse): void;
  };
}

export interface SlimeWindowNavigationGuardsDeps {
  /** Answers whether a URL belongs to the application (the trusted origin rule). */
  isApplicationUrl: (url: string) => boolean;
  /** Hands a refused URL to the external opener. */
  openExternal: (url: string) => void;
}

/**
 * The Slime window carries the whole preload bridge, so a page that navigated
 * the frame away would hand that bridge to a foreign document. Same rules as
 * the main windows: a navigation outside the application is refused and its
 * URL handed to the opener, and the page never opens a window of its own.
 */
export function installSlimeWindowNavigationGuards(
  win: SlimeWindowNavigationSurface,
  deps: SlimeWindowNavigationGuardsDeps,
): void {
  win.webContents.on("will-navigate", (event, url) => {
    if (deps.isApplicationUrl(url)) {
      return;
    }
    event.preventDefault();
    deps.openExternal(url);
  });
  // Same rule as the main windows: a subframe may not reach the application
  // scheme or a file, and an unparseable URL is refused; the web is allowed.
  win.webContents.on("will-frame-navigate", (event) => {
    if (event.isMainFrame) {
      return;
    }
    try {
      const frameProtocol = new URL(event.url).protocol.toLowerCase();
      if (frameProtocol === `${APP_SCHEME}:` || frameProtocol === "file:") {
        event.preventDefault();
      }
    } catch {
      event.preventDefault();
    }
  });
  win.webContents.setWindowOpenHandler((details) => {
    if (!deps.isApplicationUrl(details.url)) {
      deps.openExternal(details.url);
    }
    return { action: "deny" };
  });
}

/** The event the renderers receive when the Slime window shows or hides, with `{ visible }`. */
export const SLIME_VISIBILITY_EVENT = "paseo:event:slime-visibility";

/** A window whose renderer can be reached: the least the announcement needs. */
export interface SlimeVisibilityTarget {
  webContents: { isDestroyed(): boolean; send(channel: string, payload: unknown): void };
}

/**
 * Tells the renderers whether the floating Slime is shown: the Slime a main window draws
 * stands down while the floating one is up, so one Slime is on screen.
 */
export function announceSlimeVisibility(
  windows: readonly SlimeVisibilityTarget[],
  visible: boolean,
): void {
  for (const win of windows) {
    if (win.webContents.isDestroyed()) {
      continue;
    }
    win.webContents.send(SLIME_VISIBILITY_EVENT, { visible });
  }
}

/**
 * The event a main window's renderer receives when the quick view of the floating Slime opens
 * something, with `{ route }`: the quick view stays on the surface of the floating window, and
 * a main window navigates itself, keeping its state.
 */
export const SLIME_OPEN_ROUTE_EVENT = "paseo:event:slime-open-route";

/** The event the renderers receive when the voice window of the Slime changes, with `{ isVoice }`. */
export const SLIME_VOICE_EVENT = "paseo:event:slime-voice";

/** A main window the quick view of the floating Slime can open a route in. */
export interface SlimeRouteTarget {
  webContentsId: number;
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
  webContents: { isDestroyed(): boolean; send(channel: string, payload: unknown): void };
}

/** What a command of the quick view became. */
export type SlimeRouteDelivery =
  | { kind: "delivered"; webContentsId: number }
  /** The route is not one the rule accepts: nothing was touched. */
  | { kind: "refused" }
  /** No main window can take a route: a new one may open on it. */
  | { kind: "no-main-window" };

/**
 * Answers a command of the quick view that opens something (an agent, a workspace, the
 * schedules): it opens in a main window, the preferred one (the focused one, else the one the
 * owner worked in last) else the first that can still be reached, raised so the page is on
 * screen, and the floating window stays on its surface. The window navigates itself through a
 * message, never a loadURL: it keeps its state. The route is validated first: a refused route
 * touches no window, and a window whose renderer is gone hands the route to the next one.
 */
export function sendSlimeRouteToMainWindow(input: {
  windows: readonly SlimeRouteTarget[];
  preferredWebContentsId: number | null;
  route: string;
  /** Hands the route to the chosen renderer; the default sends it at once. */
  deliver?: (target: SlimeRouteTarget, route: string) => void;
}): SlimeRouteDelivery {
  const route = slimeOpenRouteOf(input.route);
  if (route === null) {
    return { kind: "refused" };
  }
  const preferred = input.windows.find(
    (candidate) => candidate.webContentsId === input.preferredWebContentsId,
  );
  const ordered = [...(preferred ? [preferred] : []), ...input.windows];
  const target = ordered.find((candidate) => !candidate.webContents.isDestroyed());
  if (!target) {
    return { kind: "no-main-window" };
  }
  if (target.isMinimized()) {
    target.restore();
  }
  target.show();
  target.focus();
  if (input.deliver) {
    input.deliver(target, route);
  } else {
    target.webContents.send(SLIME_OPEN_ROUTE_EVENT, { route });
  }
  return { kind: "delivered", webContentsId: target.webContentsId };
}

/** A main window whose renderer can carry the voice of the Slime. */
export interface SlimeVoiceWindowTarget {
  webContentsId: number;
  webContents: { isDestroyed(): boolean; send(channel: string, payload: unknown): void };
}

/**
 * The webContents id of the window that carries the voice of the Slime: the preferred one (the
 * focused main window, else the one the owner worked in last), else the first. Two main windows
 * both mount the Slime, and without one window taking the voice they would read the same reply
 * aloud and run a spoken shortcut twice.
 */
export function pickSlimeVoiceWindowId(input: {
  windows: readonly SlimeVoiceWindowTarget[];
  preferredWebContentsId: number | null;
}): number | null {
  // A renderer that is gone carries no voice: the next window takes it, the way the delivery
  // hands a route to the next window when the preferred one is gone.
  const reachable = input.windows.filter((candidate) => !candidate.webContents.isDestroyed());
  const preferred = reachable.find(
    (candidate) => candidate.webContentsId === input.preferredWebContentsId,
  );
  return preferred?.webContentsId ?? reachable[0]?.webContentsId ?? null;
}

/**
 * Tells every main window whether it carries the voice of the Slime: the one that does speaks
 * (its spoken shortcuts and the replies it reads aloud), the others stand down.
 */
export function announceSlimeVoiceWindow(input: {
  windows: readonly SlimeVoiceWindowTarget[];
  preferredWebContentsId: number | null;
}): void {
  const voiceId = pickSlimeVoiceWindowId(input);
  for (const win of input.windows) {
    if (win.webContents.isDestroyed()) {
      continue;
    }
    win.webContents.send(SLIME_VOICE_EVENT, { isVoice: win.webContentsId === voiceId });
  }
}

interface SlimeIpcRegistry {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
}

/** A content point of the window, as the drag IPC carries it. */
function dragPointOf(input: unknown): { x: number; y: number } | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return null;
  }
  const record = input as Record<string, unknown>;
  const x = record.x;
  const y = record.y;
  if (typeof x !== "number" || !Number.isFinite(x)) {
    return null;
  }
  if (typeof y !== "number" || !Number.isFinite(y)) {
    return null;
  }
  return { x, y };
}

/**
 * Exposes the floating window to the renderer: the state and the toggle, the drawer of the
 * quick view (open, with the content height the renderer measured), the hand (a drag of the
 * figure moves the window with the pointer) and the clicks that pass through the empty parts.
 */
export function registerSlimeIpc(options: {
  manager: SlimeWindowManager;
  ipc?: SlimeIpcRegistry;
  /** A toggle asked from the renderer, such as the menu entry that hides the Slime. */
  onToggled?: (visible: boolean) => void;
}): void {
  const ipc = options.ipc ?? ipcMain;
  ipc.handle("paseo:slime:get", () => options.manager.get());
  ipc.handle("paseo:slime:toggle", async () => {
    await options.manager.toggle();
    options.onToggled?.(options.manager.get().visible);
    return options.manager.get();
  });
  ipc.handle("paseo:slime:quick-view", (_event, open: unknown, contentHeight: unknown) =>
    typeof open === "boolean"
      ? options.manager.setQuickViewOpen(
          open,
          typeof contentHeight === "number" && Number.isFinite(contentHeight)
            ? contentHeight
            : undefined,
        )
      : false,
  );
  ipc.handle("paseo:slime:drawer-height", (_event, contentHeight: unknown) =>
    typeof contentHeight === "number" && Number.isFinite(contentHeight)
      ? options.manager.setQuickViewContentHeight(contentHeight)
      : false,
  );
  ipc.handle("paseo:slime:drag-begin", (_event, point: unknown) =>
    dragPointOf(point) ? options.manager.beginPointerDrag(dragPointOf(point)!) : false,
  );
  ipc.handle("paseo:slime:drag-move", (_event, point: unknown) =>
    dragPointOf(point) ? options.manager.movePointerDrag(dragPointOf(point)!) : false,
  );
  ipc.handle("paseo:slime:drag-end", () => options.manager.endPointerDrag());
  ipc.handle("paseo:slime:ignore-mouse", (_event, ignore: unknown) =>
    typeof ignore === "boolean" ? options.manager.setIgnoreMouseEvents(ignore) : false,
  );
}
