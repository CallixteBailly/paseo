import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "playwright/test";

// The floating Slime window on a real Electron: shown from the start because the setting says so
// on a fresh home, at the bottom right of the primary display with its margins, its square of
// figure kept by the drawer of the quick view, moved by the hand (a drag through the bridge),
// answering a right click with its native menu, letting the clicks of its empty parts through,
// and closed with the last main window where the platform quits without a window. Its quick view
// opens a route in a main window through the real navigator and IPC, a route a loading renderer
// queued comes back at its handshake, the voice of the Slime is announced before it is answered,
// and the floating window reaches the hosts through a transport of its own.

const root = await mkdtemp(path.join(tmpdir(), "paseo-slime-window-"));
const managerPath = fileURLToPath(new URL("../dist/window/slime-window.js", import.meta.url));
const navigationPath = fileURLToPath(
  new URL("../dist/window/slime-navigation.js", import.meta.url),
);
const positionPath = fileURLToPath(
  new URL("../dist/window/slime-window-position.js", import.meta.url),
);
const contextMenuPath = fileURLToPath(
  new URL("../dist/window/slime-context-menu.js", import.meta.url),
);
const daemonManagerPath = fileURLToPath(
  new URL("../dist/daemon/daemon-manager.js", import.meta.url),
);
const localTransportPath = fileURLToPath(
  new URL("../dist/daemon/local-transport.js", import.meta.url),
);
const outputMutePath = fileURLToPath(
  new URL("../dist/features/output-mute/index.js", import.meta.url),
);
const desktopSettingsPath = fileURLToPath(
  new URL("../dist/settings/desktop-settings.js", import.meta.url),
);
const preloadPath = fileURLToPath(new URL("../dist/preload.js", import.meta.url));
/** The one page the harness trusts as "the application". */
const TRUSTED_PAGE = "data:text/html,<h1>Slime</h1>";
const MAIN_PAGES = ["data:text/html,<h1>Main One</h1>", "data:text/html,<h1>Main Two</h1>"];

async function launchDesktopWithSlime() {
  const main = path.join(root, "main.cjs");
  await writeFile(
    main,
    `const { app, BrowserWindow, ipcMain, screen } = require("electron");
     const { createSlimeWindowManager, installSlimeWindowNavigationGuards, closeSlimeAfterLastMainWindowClosed, registerSlimeIpc } = require(${JSON.stringify(managerPath)});
     const { registerSlimeContextMenuIpc, SLIME_COMMAND_EVENT } = require(${JSON.stringify(contextMenuPath)});
     const { registerTransportWindow } = require(${JSON.stringify(localTransportPath)});
     const { createSlimePreferredWindow, registerSlimeRouteIpc, SlimeRouteNavigator } = require(${JSON.stringify(navigationPath)});
     const { registerDaemonManager } = require(${JSON.stringify(daemonManagerPath)});
     const { createSystemOutputMuteController } = require(${JSON.stringify(outputMutePath)});
     const { createDesktopSettingsStore } = require(${JSON.stringify(desktopSettingsPath)});
     const { SLIME_WINDOW_WIDTH, SLIME_WINDOW_HEIGHT, SLIME_FIGURE_SIZE, SLIME_DRAWER_WIDTH, slimeFigureOfWindowBounds, slimeDefaultFigurePosition } = require(${JSON.stringify(positionPath)});
     app.setPath("userData", ${JSON.stringify(path.join(root, "user-data"))});
     const state = (global.slimeState = { opened: [], visibility: [], presence: [], route: null, saved: [], menus: [], submenus: [], commands: [], ignoreMouse: [] });
     const PRELOAD = ${JSON.stringify(preloadPath)};
     const MAIN_PREFERENCES = { preload: PRELOAD, contextIsolation: true, nodeIntegration: false };
     const mainWindows = () => [global.mainWindow, global.secondWindow].filter((win) => win && !win.isDestroyed());
     const focusedMainWebContentsId = () => {
       const focused = BrowserWindow.getFocusedWindow();
       const found = mainWindows().find((win) => win.webContents.id === focused?.webContents.id);
       return found ? found.webContents.id : null;
     };
     // The window the route and the voice prefer: the helper main.ts uses as well.
     const slimePreferredMainWindow = createSlimePreferredWindow(() =>
       mainWindows().map((win) => ({ webContentsId: win.webContents.id })));
     const slimeRouteTargetOf = (win) => ({
       webContentsId: win.webContents.id,
       isMinimized: () => win.isMinimized(),
       restore: () => win.restore(),
       show: () => win.show(),
       focus: () => win.focus(),
       webContents: win.webContents,
     });
     const slimeRouteNavigator = new SlimeRouteNavigator({
       windows: () => mainWindows().map(slimeRouteTargetOf),
       preferredWebContentsId: () => slimePreferredMainWindow.preferred(focusedMainWebContentsId()),
       openMainWindowOnRoute: async (route) => { state.openedOnRoute.push(route); },
     });
     app.whenReady().then(async () => {
       global.mainWindow = new BrowserWindow({ show: false, webPreferences: MAIN_PREFERENCES });
       await global.mainWindow.loadURL(${JSON.stringify(MAIN_PAGES[0])});
       global.secondWindow = new BrowserWindow({ show: false, webPreferences: MAIN_PREFERENCES });
       await global.secondWindow.loadURL(${JSON.stringify(MAIN_PAGES[1])});
       // The handlers of main.ts, before the pages mount: the real navigator and its registration
       // over the windows this harness owns, the focus the route and the voice follow, and the
       // daemon commands, so the transport of the floating window can be driven like the app
       // drives it.
       registerDaemonManager({ outputMute: createSystemOutputMuteController({ platform: process.platform, info: () => {}, warn: () => {} }) });
       registerSlimeRouteIpc({ navigator: slimeRouteNavigator });
       app.on("browser-window-focus", (_event, win) => {
         const focused = mainWindows().find((candidate) => candidate.webContents.id === win?.webContents.id);
         if (focused) {
           slimePreferredMainWindow.focused(focused.webContents.id);
         }
         slimeRouteNavigator.announceVoice();
       });
       global.slimeRouteLoading = (webContentsId) => slimeRouteNavigator.windowLoading(webContentsId);
       // Each main window records the routes the quick view hands it and the voice facts it is
       // told, and it handshakes at mount the way the app's own listener does.
       for (const win of mainWindows()) {
         await win.webContents.executeJavaScript(
           "window.__routes = []; window.__voice = []; window.__ready = () => window.paseoDesktop.slime.routeReady().then((route) => { if (route !== null) window.__routes.push(route); return route; }); window.paseoDesktop.events.on('slime-open-route', (payload) => { window.__routes.push(payload.route); }); window.paseoDesktop.events.on('slime-voice', (payload) => { window.__voice.push(payload.isVoice); }); window.paseoDesktop.slime.routeReady().then((route) => { if (route !== null) window.__routes.push(route); }); undefined",
         );
       }
       global.slimeManager = createSlimeWindowManager({
         createWindow: (options) => {
           const win = (global.slimeWindow = new BrowserWindow(options));
           const realIgnore = win.setIgnoreMouseEvents.bind(win);
           win.setIgnoreMouseEvents = (ignore, opts) => {
             state.ignoreMouse.push(ignore);
             realIgnore(ignore, opts);
           };
           installSlimeWindowNavigationGuards(win, {
             isApplicationUrl: (url) => url === ${JSON.stringify(TRUSTED_PAGE)},
             openExternal: (url) => state.opened.push(url),
           });
           return win;
         },
         // The floating window reaches the hosts through a transport of its own, as a main
         // window does.
         onWindowCreated: (win) => {
           registerTransportWindow(win.webContents);
         },
         screen,
         boundsStore: {
           load: async () => null,
           save: async (position) => { state.saved.push(position); },
         },
         resolveAppUrl: (route) => { state.route = route; return ${JSON.stringify(TRUSTED_PAGE)}; },
         webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false },
         onVisibilityChanged: (visible) => state.visibility.push(visible),
         onPresenceChanged: (onScreen) => state.presence.push({ onScreen, visible: global.slimeWindow.isVisible() }),
       });
       registerSlimeIpc({ manager: global.slimeManager });
       // The hook of main.ts at quit: the manager closes its own window, allowing itself the
       // closability the window refuses the user, so a shown Slime never blocks the quit.
       app.on("before-quit", () => { global.slimeManager?.close(); });
       // The native menu of the figure: the template of the renderer is read, the menu is
       // "popped up" into the record of this harness, and the entry chosen goes back to the
       // renderer of the floating window as the real command event.
       registerSlimeContextMenuIpc({
         targetOf: (sender) => {
           const win = global.slimeWindow;
           if (!win || win.isDestroyed() || !sender || sender.id !== win.webContents.id) {
             return null;
           }
           return {
             send: (command) => {
               if (!win.isDestroyed()) win.webContents.send(SLIME_COMMAND_EVENT, command);
             },
             popup: (items) => {
               state.menus.push(items.map((item) => item.label));
               state.submenus.push(items.map((item) => ({
                 label: item.label,
                 submenu: (item.submenu ?? []).map((entry) => ({
                   label: entry.label,
                   checked: entry.checked === true,
                 })),
               })));
               // The first choice of the Chibi submenu and the first of the Animation submenu
               // come back as their commands, then the hide the earlier steps wait for.
               const chibi = items.find((item) => item.label === "Chibi");
               const first = chibi?.submenu?.[0];
               if (first && typeof first.click === "function") {
                 first.click();
               }
               const animation = items.find((item) => item.label === "Animation");
               const clip = animation?.submenu?.[0];
               if (clip && typeof clip.click === "function") {
                 clip.click();
               }
               win.webContents.send(SLIME_COMMAND_EVENT, { command: "hide" });
             },
           };
         },
       });
       // The setting of a fresh home: what main.ts reads at launch to decide the show.
       global.slimeSetting = await createDesktopSettingsStore({ userDataPath: app.getPath("userData") }).get();
       global.closedSize = { width: SLIME_WINDOW_WIDTH, height: SLIME_WINDOW_HEIGHT };
       global.drawerWidth = SLIME_DRAWER_WIDTH;
       global.figureSize = SLIME_FIGURE_SIZE;
       global.primaryWorkArea = screen.getPrimaryDisplay().workArea;
       global.figureOf = (win) => slimeFigureOfWindowBounds(win.getBounds());
       global.defaultFigure = () => slimeDefaultFigurePosition(screen.getPrimaryDisplay().workArea);
       global.focusedWindowId = () => (BrowserWindow.getFocusedWindow()?.id ?? null);
       // What main.ts runs on a platform that quits without a window, here on macOS.
       global.closeSlimeWithLastMain = (manager) => closeSlimeAfterLastMainWindowClosed({ platform: "win32", remainingMainWindowCount: 0, slimeWindowManager: manager });
     });`,
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key !== "ELECTRON_RUN_AS_NODE"),
  );
  return electron.launch({ args: ["--no-sandbox", main], env });
}

const slimePages = (desktop) => desktop.windows().filter((page) => page.url() === TRUSTED_PAGE);

async function expectOneSlimePage(desktop) {
  await expect.poll(() => slimePages(desktop).length).toBe(1);
  const page = slimePages(desktop)[0];
  await expect(page.getByRole("heading", { name: "Slime" })).toBeVisible();
  return page;
}

/** Reads the routes a main window recorded, by the name the harness gave it. */
const routesOf = (desktop, target) =>
  desktop.evaluate((_electron, named) => {
    const win = named === "second" ? global.secondWindow : global.mainWindow;
    return win.webContents.executeJavaScript("window.__routes");
  }, target);

/** Reads the voice facts a main window was told, by the name the harness gave it. */
const voiceOf = (desktop, target) =>
  desktop.evaluate((_electron, named) => {
    const win = named === "second" ? global.secondWindow : global.mainWindow;
    return win.webContents.executeJavaScript("window.__voice");
  }, target);

/** The bounds and the figure square of the floating window, read in the main process. */
const boundsOf = (desktop) =>
  desktop.evaluate(() => {
    const win = global.slimeWindow;
    const bounds = win.getBounds();
    return { ...bounds, figure: global.figureOf(win) };
  });

let desktop;
try {
  desktop = await launchDesktopWithSlime();
  await expect.poll(() => desktop.evaluate(() => global.slimeManager !== undefined)).toBe(true);
  await expect.poll(() => desktop.evaluate(() => global.secondWindow !== undefined)).toBe(true);
  await expect.poll(() => desktop.evaluate(() => global.slimeSetting !== undefined)).toBe(true);
  await expect
    .poll(() =>
      desktop.evaluate(() =>
        global.mainWindow.webContents.executeJavaScript("Array.isArray(window.__routes)"),
      ),
    )
    .toBe(true);

  // Shown from the start: on a fresh home the setting answers true, and the launch shows the
  // Slime because of it, the way main.ts does.
  expect(await desktop.evaluate(() => global.slimeSetting.slime.visible)).toBe(true);
  await desktop.evaluate(() =>
    global.slimeSetting.slime.visible ? global.slimeManager.show() : undefined,
  );
  await expectOneSlimePage(desktop);
  await expect.poll(() => desktop.evaluate(() => global.slimeWindow.isVisible())).toBe(true);
  console.log("On a fresh home the Slime is shown from the start, because the setting says so");

  // The bottom right of the primary display, with its margins of 24: the square of the figure is
  // the place that is kept, and the window is as wide and as tall as its bands need, no more.
  expect(await desktop.evaluate(() => global.slimeState.route)).toBe("/slime?surface=slime");
  const first = await desktop.evaluate(() => {
    const win = global.slimeWindow;
    const bounds = win.getBounds();
    const area = global.primaryWorkArea;
    return {
      visible: win.isVisible(),
      alwaysOnTop: win.isAlwaysOnTop(),
      isKey: global.focusedWindowId() === win.id,
      size: { width: bounds.width, height: bounds.height },
      expected: global.closedSize,
      figure: global.figureOf(win),
      expectedFigure: global.defaultFigure(),
      inside:
        bounds.x >= area.x &&
        bounds.y >= area.y &&
        bounds.x + bounds.width <= area.x + area.width &&
        bounds.y + bounds.height <= area.y + area.height,
    };
  });
  expect(first).toMatchObject({
    visible: true,
    alwaysOnTop: true,
    isKey: false,
    inside: true,
    figure: first.expectedFigure,
  });
  expect(first.size).toEqual(first.expected);
  // The line of status and the bubble have their room over the figure: the figure sits 100 right
  // and 108 down of the top left corner of the window.
  const margins = await desktop.evaluate(() => {
    const win = global.slimeWindow;
    const bounds = win.getBounds();
    const figure = global.figureOf(win);
    return { dx: figure.x - bounds.x, dy: figure.y - bounds.y };
  });
  expect(margins.dx).toBe(100);
  expect(margins.dy).toBe(108);
  console.log(
    "The Slime shows at the bottom right of the primary display with its margins, its bands reserved over the figure",
  );

  // A click of the owner reaches the renderer of the floating window: a real input event of the
  // window, over the square of the figure.
  await desktop.evaluate(() =>
    global.slimeWindow.webContents.executeJavaScript(
      "window.__clicks = []; document.addEventListener('pointerdown', (event) => { window.__clicks.push({ x: event.clientX, y: event.clientY, button: event.button }); }); document.addEventListener('contextmenu', (event) => { window.__menus = (window.__menus || []); window.__menus.push(event.defaultPrevented); window.paseoDesktop.slime.contextMenu({ entries: [ { command: 'talk', label: 'Talk to the Slime' }, { command: 'open-window', label: 'Open the window' }, { command: 'language', label: 'Language', languages: [ { language: 'en', label: 'English', checked: true }, { language: 'fr', label: 'Français', checked: false } ] }, { command: 'sync-sessions', label: 'Sync sessions' }, { command: 'hide', label: 'Hide the Slime' } ] }); }); window.__commands = []; window.paseoDesktop.events.on('slime-command', (payload) => { window.__commands.push(payload); }); undefined",
    ),
  );
  await desktop.evaluate(() => {
    const win = global.slimeWindow;
    win.webContents.sendInputEvent({
      type: "mouseDown",
      x: 164,
      y: 172,
      button: "left",
      clickCount: 1,
    });
    win.webContents.sendInputEvent({
      type: "mouseUp",
      x: 164,
      y: 172,
      button: "left",
      clickCount: 1,
    });
  });
  await expect
    .poll(() =>
      desktop.evaluate(() =>
        global.slimeWindow.webContents.executeJavaScript("window.__clicks.length"),
      ),
    )
    .toBe(1);
  console.log("A press on the figure reaches the renderer, which carries the hand from here");

  // The hand: a drag asked through the bridge moves the window with the pointer, and the square
  // of the figure moves with it; its place is kept when the hand lets go.
  const beforeDrag = await boundsOf(desktop);
  await desktop.evaluate(() =>
    global.slimeWindow.webContents.executeJavaScript(
      "window.paseoDesktop.slime.dragBegin({ x: 60, y: 180 }).then((ok) => window.__dragBegin = ok); undefined",
    ),
  );
  await desktop.evaluate(() =>
    global.slimeWindow.webContents.executeJavaScript(
      "window.paseoDesktop.slime.dragMove({ x: 20, y: 140 }); undefined",
    ),
  );
  await desktop.evaluate(() =>
    global.slimeWindow.webContents.executeJavaScript(
      "window.paseoDesktop.slime.dragEnd(); undefined",
    ),
  );
  await expect
    .poll(() => desktop.evaluate(() => global.slimeState.saved.length))
    .toBeGreaterThan(0);
  const afterDrag = await boundsOf(desktop);
  expect(afterDrag.x).toBe(beforeDrag.x - 40);
  expect(afterDrag.y).toBe(beforeDrag.y - 40);
  expect(afterDrag.figure.x).toBe(beforeDrag.figure.x - 40);
  expect(afterDrag.figure.y).toBe(beforeDrag.figure.y - 40);
  expect(await desktop.evaluate(() => global.slimeState.saved.at(-1))).toEqual(afterDrag.figure);
  console.log("A drag moves the square of the figure with the pointer, and its place is kept");

  // The announcement to the renderers follows the screen: one so far, made once the window was
  // visible, never while it loaded.
  await expect
    .poll(() => desktop.evaluate(() => global.slimeState.presence))
    .toEqual([{ onScreen: true, visible: true }]);
  console.log("The Slime was announced on screen only once its window was visible");

  // The guards on a real webContents: a navigation outside the application is refused and handed
  // over. Asked from the main process, so the page tracker of the harness never waits for a
  // navigation that was cancelled.
  const page = slimePages(desktop)[0];
  await desktop.evaluate(() =>
    global.slimeWindow.webContents.executeJavaScript(
      'location.href = "https://example.com/away"; undefined',
    ),
  );
  await desktop.evaluate(() =>
    global.slimeWindow.webContents.executeJavaScript(
      'window.open("https://example.org/popup", "_blank"); undefined',
    ),
  );
  await expect
    .poll(() => desktop.evaluate(() => global.slimeState.opened))
    .toEqual(["https://example.com/away", "https://example.org/popup"]);
  expect(page.url()).toBe(TRUSTED_PAGE);
  expect(
    await desktop.evaluate(() =>
      global.slimeWindow.webContents.executeJavaScript("document.querySelector('h1').textContent"),
    ),
  ).toBe("Slime");
  expect(desktop.windows().filter((other) => other.url().startsWith("https://"))).toHaveLength(0);
  console.log(
    "A navigation outside the application and a window.open are refused and handed to the opener",
  );

  // Hidden, then shown again: the same window, never a second one.
  const windowId = await desktop.evaluate(() => global.slimeWindow.id);
  await desktop.evaluate(() => global.slimeManager.hide());
  expect(await desktop.evaluate(() => global.slimeWindow.isVisible())).toBe(false);
  expect(await desktop.evaluate(() => global.slimeManager.get().visible)).toBe(false);
  await desktop.evaluate(() => global.slimeManager.toggle());
  await expect.poll(() => desktop.evaluate(() => global.slimeWindow.isVisible())).toBe(true);
  expect(await desktop.evaluate(() => global.slimeWindow.id)).toBe(windowId);
  expect(await desktop.evaluate(() => global.slimeState.visibility)).toEqual([true, false, true]);
  expect(await desktop.evaluate(() => global.slimeState.presence)).toEqual([
    { onScreen: true, visible: true },
    { onScreen: false, visible: false },
    { onScreen: true, visible: true },
  ]);
  console.log(
    "Hidden and shown again, the Slime keeps its window; each announcement follows the screen",
  );

  // The drawer of the quick view: 400 wide, as tall as the content the renderer measured, and
  // the square of the figure keeps its place on the screen while the window grows and shrinks.
  const beforeDrawer = await boundsOf(desktop);
  const asked = await desktop.evaluate(() =>
    global.slimeWindow.webContents.executeJavaScript(
      "window.paseoDesktop.slime.setQuickViewOpen(true, 300)",
    ),
  );
  expect(asked).toBe(true);
  const openDrawer = await boundsOf(desktop);
  expect(openDrawer.width).toBe(await desktop.evaluate(() => global.drawerWidth));
  expect(openDrawer.height).toBe(
    300 + 2 * 8 + 6 + (await desktop.evaluate(() => global.figureSize)),
  );
  expect(openDrawer.figure).toEqual(beforeDrawer.figure);
  const sized = await desktop.evaluate(() =>
    global.slimeWindow.webContents.executeJavaScript("window.paseoDesktop.slime.drawerHeight(220)"),
  );
  expect(sized).toBe(true);
  const sizedBounds = await boundsOf(desktop);
  expect(sizedBounds.height).toBe(
    220 + 2 * 8 + 6 + (await desktop.evaluate(() => global.figureSize)),
  );
  expect(sizedBounds.figure).toEqual(beforeDrawer.figure);
  const askedClose = await desktop.evaluate(() =>
    global.slimeWindow.webContents.executeJavaScript(
      "window.paseoDesktop.slime.setQuickViewOpen(false)",
    ),
  );
  expect(askedClose).toBe(true);
  const backDrawer = await boundsOf(desktop);
  expect(backDrawer.width).toBe(beforeDrawer.width);
  expect(backDrawer.height).toBe(beforeDrawer.height);
  expect(backDrawer.figure).toEqual(beforeDrawer.figure);
  console.log(
    "A click opens the drawer of 400 over the figure, its height follows the content, and the figure never moves",
  );

  // The native menu of the right click: the template of the renderer is read in the main
  // process, the entries come back in their order, and the chosen entry goes back to the
  // renderer as a command.
  await desktop.evaluate(() => {
    const win = global.slimeWindow;
    win.webContents.sendInputEvent({
      type: "mouseDown",
      x: 164,
      y: 172,
      button: "right",
      clickCount: 1,
    });
    win.webContents.sendInputEvent({
      type: "mouseUp",
      x: 164,
      y: 172,
      button: "right",
      clickCount: 1,
    });
  });
  await expect.poll(() => desktop.evaluate(() => global.slimeState.menus.length)).toBe(1);
  expect(await desktop.evaluate(() => global.slimeState.menus[0])).toEqual([
    "Talk to the Slime",
    "Open the window",
    "Language",
    "Sync sessions",
    "Hide the Slime",
  ]);
  await expect
    .poll(() =>
      desktop.evaluate(() =>
        global.slimeWindow.webContents.executeJavaScript(
          "(window.__commands || []).some((command) => command.command === 'hide')",
        ),
      ),
    )
    .toBe(true);
  console.log("A right click reaches the native menu, and its command comes back to the renderer");

  // The two submenus of the avatars: the template that carries Chibi and Animation is accepted by
  // the main process, the menu is built with them in their place, and the choice of the Chibi
  // submenu comes back to the renderer as its command. A template that names an avatar outside
  // the registry builds no menu at all.
  const fullMenu = await desktop.evaluate(() =>
    global.slimeWindow.webContents.executeJavaScript(
      "window.paseoDesktop.slime.contextMenu({ entries: [ { command: 'talk', label: 'Talk to the Slime' }, { command: 'open-window', label: 'Open the window' }, { command: 'language', label: 'Language', languages: [ { language: 'en', label: 'English', checked: true }, { language: 'fr', label: 'Français', checked: false } ] }, { command: 'chibi', label: 'Chibi', avatars: [ { id: 'slime', label: 'Slime', checked: true }, { id: 'cat', label: 'Cat', checked: false }, { id: 'pix-skeleton', label: 'Skeleton (pixel)', checked: false } ] }, { command: 'animation', label: 'Animation', clips: [ { id: 'hop', label: 'Hop' }, { id: 'cheer', label: 'Cheer' } ] }, { command: 'sync-sessions', label: 'Sync sessions' }, { command: 'hide', label: 'Hide the Slime' } ] })",
    ),
  );
  expect(fullMenu).toBe(true);
  await expect.poll(() => desktop.evaluate(() => global.slimeState.menus.length)).toBe(2);
  expect(await desktop.evaluate(() => global.slimeState.menus[1])).toEqual([
    "Talk to the Slime",
    "Open the window",
    "Language",
    "Chibi",
    "Animation",
    "Sync sessions",
    "Hide the Slime",
  ]);
  const submenus = await desktop.evaluate(() => global.slimeState.submenus[1]);
  expect(submenus[3].submenu).toEqual([
    { label: "Slime", checked: true },
    { label: "Cat", checked: false },
    { label: "Skeleton (pixel)", checked: false },
  ]);
  expect(submenus[4].submenu).toEqual([
    { label: "Hop", checked: false },
    { label: "Cheer", checked: false },
  ]);
  await expect
    .poll(() =>
      desktop.evaluate(() =>
        global.slimeWindow.webContents.executeJavaScript(
          "(window.__commands || []).some((command) => command.command === 'chibi' && command.avatar === 'slime')",
        ),
      ),
    )
    .toBe(true);
  await expect
    .poll(() =>
      desktop.evaluate(() =>
        global.slimeWindow.webContents.executeJavaScript(
          "(window.__commands || []).some((command) => command.command === 'animation' && command.clip === 'hop')",
        ),
      ),
    )
    .toBe(true);
  const refusedMenu = await desktop.evaluate(() =>
    global.slimeWindow.webContents.executeJavaScript(
      "window.paseoDesktop.slime.contextMenu({ entries: [ { command: 'chibi', label: 'Chibi', avatars: [ { id: 'dragon', label: 'Dragon', checked: true } ] } ] })",
    ),
  );
  expect(refusedMenu).toBe(false);
  expect(await desktop.evaluate(() => global.slimeState.menus.length)).toBe(2);
  console.log(
    "The menu with its two submenus is accepted, a choice of each submenu comes back, and an avatar outside the registry is refused",
  );

  // The empty parts of the window let the clicks through: the renderer asks it of the bridge,
  // the real window is told, and the manager knows what it asked for.
  const ignoring = await desktop.evaluate(() =>
    global.slimeWindow.webContents.executeJavaScript(
      "window.paseoDesktop.slime.setIgnoreMouseEvents(true)",
    ),
  );
  expect(ignoring).toBe(true);
  await expect
    .poll(() => desktop.evaluate(() => global.slimeManager.isIgnoringMouseEvents()))
    .toBe(true);
  expect(await desktop.evaluate(() => global.slimeState.ignoreMouse)).toEqual([true]);
  await desktop.evaluate(() =>
    global.slimeWindow.webContents.executeJavaScript(
      "window.paseoDesktop.slime.setIgnoreMouseEvents(false)",
    ),
  );
  await expect
    .poll(() => desktop.evaluate(() => global.slimeManager.isIgnoringMouseEvents()))
    .toBe(false);
  console.log("The empty parts pass the clicks through, and the window takes them back");

  // The last main window closing, on a platform that quits without a window: the Slime closes.
  await desktop.evaluate(() => {
    global.slimeClosed = false;
    global.slimeWindow.once("closed", () => {
      global.slimeClosed = true;
    });
    global.closeSlimeWithLastMain(global.slimeManager);
  });
  await expect.poll(() => desktop.evaluate(() => global.slimeClosed)).toBe(true);
  expect(await desktop.evaluate(() => global.slimeManager.get().visible)).toBe(false);
  expect(await desktop.evaluate(() => global.slimeState.saved.length)).toBeGreaterThan(0);
  console.log("The Slime closes with the last main window and keeps the place of its figure");

  // A show after the close builds a fresh window.
  await desktop.evaluate(() => global.slimeManager.show());
  await expectOneSlimePage(desktop);
  expect(await desktop.evaluate(() => global.slimeWindow.id)).not.toBe(windowId);
  console.log("A show after the close builds a fresh window");

  // The transport of the floating window answers its renderer: a session opened from the Slime
  // window is answered by its own transport, which no window but a registered one has.
  await desktop.evaluate(() =>
    global.slimeWindow.webContents.executeJavaScript(
      "window.__transport = []; window.paseoDesktop.events.on('local-daemon-transport-event', (payload) => { window.__transport.push(payload.kind); }); undefined",
    ),
  );
  const openedTransport = await desktop.evaluate(() =>
    global.slimeWindow.webContents.executeJavaScript(
      'window.paseoDesktop.invoke("open_local_daemon_transport", { sessionId: "slime-e2e", target: { transportType: "socket", transportPath: "/nonexistent-paseo-e2e" } })',
    ),
  );
  expect(openedTransport).toBeUndefined();
  await expect
    .poll(() =>
      desktop.evaluate(() =>
        global.slimeWindow.webContents.executeJavaScript("window.__transport.length"),
      ),
    )
    .toBeGreaterThan(0);
  console.log("The floating window has a transport of its own and its session is answered");

  // A route the rule refuses: no window receives it, and the answer says so. The rule is read in
  // the main process before any window is touched, so this proof needs no key window and runs
  // before the steps that do.
  const refused = await desktop.evaluate(() =>
    global.slimeWindow.webContents.executeJavaScript(
      "window.paseoDesktop.slime.navigateMainWindow('javascript:alert(1)')",
    ),
  );
  expect(refused).toBe(false);
  expect(await routesOf(desktop, "first")).toEqual([]);
  expect(await routesOf(desktop, "second")).toEqual([]);
  console.log("A route that is no route of the app is refused");

  // A command of the quick view, asked from the Slime window itself through the real navigator:
  // the focused main window takes the route and navigates itself, keeping its page. The steps
  // that follow read the window the operating system has given the key to, and a machine that
  // refuses a key window to an application it did not launch in the foreground can give none.
  // The run then ends here, naming every proof it did not carry; it only ends softly, with
  // everything before it proved, when PASEO_E2E_ALLOW_NO_FOCUS=1 says this machine may, and
  // fails otherwise, so a run is never green while proving less than it says.
  const FOCUSED_WINDOW_PROOFS = [
    "The quick view of the Slime opens the schedules in the focused main window",
    "Without a focused main window, the one worked in last takes the route",
    "The remembered window follows the focus, and never a loadURL",
    "A route for a loading renderer comes back at its handshake",
    "A voice ask announces the fact to every main window before it answers",
    "The voice of the Slime follows the window the owner worked in last",
  ];
  await desktop.evaluate(() => {
    global.secondWindow.show();
    global.secondWindow.focus();
  });
  let focusGranted = false;
  for (let spins = 0; spins < 25 && !focusGranted; spins += 1) {
    focusGranted =
      (await desktop.evaluate(() => global.focusedWindowId())) ===
      (await desktop.evaluate(() => global.secondWindow.id));
    if (!focusGranted) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  if (!focusGranted) {
    console.log(
      "This machine gives no key window to the application: the run ends here and these proofs are not proved: " +
        FOCUSED_WINDOW_PROOFS.join("; "),
    );
    await desktop.close();
    await rm(root, { recursive: true, force: true });
    if (process.env.PASEO_E2E_ALLOW_NO_FOCUS === "1") {
      process.exit(0);
    }
    process.exit(1);
  }
  await expect
    .poll(() => desktop.evaluate(() => global.focusedWindowId()))
    .toBe(await desktop.evaluate(() => global.secondWindow.id));
  await desktop.evaluate(() =>
    global.slimeWindow.webContents.executeJavaScript(
      "window.paseoDesktop.slime.navigateMainWindow('/schedules')",
    ),
  );
  await expect.poll(() => routesOf(desktop, "second")).toEqual(["/schedules"]);
  expect(await routesOf(desktop, "first")).toEqual([]);
  expect(
    await desktop.evaluate(() =>
      global.secondWindow.webContents.executeJavaScript("document.querySelector('h1').textContent"),
    ),
  ).toBe("Main Two");
  console.log("The quick view of the Slime opens the schedules in the focused main window");

  // Nothing is focused that is a main window (the Slime takes the focus): the window the owner
  // worked in last keeps the route, and a loadURL would have been heard.
  await desktop.evaluate(() => global.slimeWindow.focus());
  await expect
    .poll(() => desktop.evaluate(() => global.focusedWindowId()))
    .toBe(await desktop.evaluate(() => global.slimeWindow.id));
  await desktop.evaluate(() =>
    global.slimeWindow.webContents.executeJavaScript(
      "window.paseoDesktop.slime.navigateMainWindow('/new?serverId=h1')",
    ),
  );
  await expect.poll(() => routesOf(desktop, "second")).toEqual(["/schedules", "/new?serverId=h1"]);
  expect(await routesOf(desktop, "first")).toEqual([]);
  console.log("Without a focused main window, the one worked in last takes the route");

  // The memory follows the focus: the first window worked in last takes the next route.
  await desktop.evaluate(() => {
    global.mainWindow.show();
    global.mainWindow.focus();
  });
  await expect
    .poll(() => desktop.evaluate(() => global.focusedWindowId()))
    .toBe(await desktop.evaluate(() => global.mainWindow.id));
  await desktop.evaluate(() => global.slimeWindow.focus());
  await expect
    .poll(() => desktop.evaluate(() => global.focusedWindowId()))
    .toBe(await desktop.evaluate(() => global.slimeWindow.id));
  await desktop.evaluate(() =>
    global.slimeWindow.webContents.executeJavaScript(
      "window.paseoDesktop.slime.navigateMainWindow('/new')",
    ),
  );
  await expect.poll(() => routesOf(desktop, "first")).toEqual(["/new"]);
  expect(await routesOf(desktop, "second")).toEqual(["/schedules", "/new?serverId=h1"]);
  console.log("The remembered window follows the focus, and never a loadURL");

  // A renderer that is still loading takes its route at the handshake, not as a dropped event.
  const firstWebContentsId = await desktop.evaluate(() => global.mainWindow.webContents.id);
  await desktop.evaluate(
    (_electron, webContentsId) => global.slimeRouteLoading(webContentsId),
    firstWebContentsId,
  );
  await desktop.evaluate(() =>
    global.slimeWindow.webContents.executeJavaScript(
      "window.paseoDesktop.slime.navigateMainWindow('/new?serverId=h9')",
    ),
  );
  expect(await routesOf(desktop, "first")).toEqual(["/new"]);
  const handed = await desktop.evaluate(() =>
    global.mainWindow.webContents.executeJavaScript("window.__ready()"),
  );
  expect(handed).toBe("/new?serverId=h9");
  expect(await routesOf(desktop, "first")).toEqual(["/new", "/new?serverId=h9"]);
  console.log("A route for a loading renderer comes back at its handshake");

  // The voice of the Slime is announced before it is answered: one ask tells every main window.
  await desktop.evaluate(() => {
    global.secondWindow.focus();
  });
  await expect
    .poll(() => desktop.evaluate(() => global.focusedWindowId()))
    .toBe(await desktop.evaluate(() => global.secondWindow.id));
  expect(
    await desktop.evaluate(() =>
      global.secondWindow.webContents.executeJavaScript("window.paseoDesktop.slime.voice()"),
    ),
  ).toBe(true);
  expect(
    await desktop.evaluate(() =>
      global.mainWindow.webContents.executeJavaScript("window.paseoDesktop.slime.voice()"),
    ),
  ).toBe(false);
  expect(await voiceOf(desktop, "first")).toContain(false);
  expect(await voiceOf(desktop, "second")).toContain(true);
  console.log("A voice ask announces the fact to every main window before it answers");

  // The voice follows the window the owner worked in last, as the route does.
  await desktop.evaluate(() => global.slimeWindow.focus());
  await expect
    .poll(() => desktop.evaluate(() => global.focusedWindowId()))
    .toBe(await desktop.evaluate(() => global.slimeWindow.id));
  expect(
    await desktop.evaluate(() =>
      global.mainWindow.webContents.executeJavaScript("window.paseoDesktop.slime.voice()"),
    ),
  ).toBe(false);
  expect(
    await desktop.evaluate(() =>
      global.secondWindow.webContents.executeJavaScript("window.paseoDesktop.slime.voice()"),
    ),
  ).toBe(true);
  await desktop.evaluate(() => {
    global.mainWindow.show();
    global.mainWindow.focus();
  });
  await expect
    .poll(() => desktop.evaluate(() => global.focusedWindowId()))
    .toBe(await desktop.evaluate(() => global.mainWindow.id));
  expect(
    await desktop.evaluate(() =>
      global.mainWindow.webContents.executeJavaScript("window.paseoDesktop.slime.voice()"),
    ),
  ).toBe(true);
  expect(
    await desktop.evaluate(() =>
      global.secondWindow.webContents.executeJavaScript("window.paseoDesktop.slime.voice()"),
    ),
  ).toBe(false);
  console.log("The voice of the Slime follows the window the owner worked in last");
} finally {
  // A shown Slime window must not keep the application alive past its quit.
  await desktop?.close();
  await rm(root, { recursive: true, force: true });
}
