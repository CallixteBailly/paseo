import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "playwright/test";

// The floating Slime window on a real Electron: built once, shown without taking the focus,
// guarded against a navigation outside the application, closed with the last main window where
// the platform quits without a window, and never in the way of the quit. Its quick view opens a
// route in a main window through the real navigator and IPC, a route a loading renderer queued
// comes back at its handshake, the voice of the Slime is announced before it is answered and
// follows the window the owner worked in last, and the floating window reaches the hosts through
// a transport of its own.

const root = await mkdtemp(path.join(tmpdir(), "paseo-slime-window-"));
const managerPath = fileURLToPath(new URL("../dist/window/slime-window.js", import.meta.url));
const navigationPath = fileURLToPath(
  new URL("../dist/window/slime-navigation.js", import.meta.url),
);
const positionPath = fileURLToPath(
  new URL("../dist/window/slime-window-position.js", import.meta.url),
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
     const { registerTransportWindow } = require(${JSON.stringify(localTransportPath)});
     const { createSlimePreferredWindow, registerSlimeRouteIpc, SlimeRouteNavigator } = require(${JSON.stringify(navigationPath)});
     const { registerDaemonManager } = require(${JSON.stringify(daemonManagerPath)});
     const { createSystemOutputMuteController } = require(${JSON.stringify(outputMutePath)});
     const { SLIME_WINDOW_SIZE } = require(${JSON.stringify(positionPath)});
     app.setPath("userData", ${JSON.stringify(path.join(root, "user-data"))});
     const state = (global.slimeState = { opened: [], visibility: [], presence: [], route: null, saved: null, openedOnRoute: [] });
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
           save: async (position) => { state.saved = position; },
         },
         resolveAppUrl: (route) => { state.route = route; return ${JSON.stringify(TRUSTED_PAGE)}; },
         webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false },
         onVisibilityChanged: (visible) => state.visibility.push(visible),
         onPresenceChanged: (onScreen) => state.presence.push({ onScreen, visible: global.slimeWindow.isVisible() }),
       });
       registerSlimeIpc({ manager: global.slimeManager });
       global.slimeSize = SLIME_WINDOW_SIZE;
       global.primaryWorkArea = screen.getPrimaryDisplay().workArea;
       global.focusedWindowId = () => (BrowserWindow.getFocusedWindow()?.id ?? null);
       global.primaryWorkArea = screen.getPrimaryDisplay().workArea;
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

let desktop;
try {
  desktop = await launchDesktopWithSlime();
  await expect.poll(() => desktop.evaluate(() => global.slimeManager !== undefined)).toBe(true);
  await expect.poll(() => desktop.evaluate(() => global.secondWindow !== undefined)).toBe(true);
  await expect
    .poll(() =>
      desktop.evaluate(() =>
        global.mainWindow.webContents.executeJavaScript("Array.isArray(window.__routes)"),
      ),
    )
    .toBe(true);

  // First show: one window, on the route of the Slime, inside the primary display, not the key window.
  await desktop.evaluate(() => global.slimeManager.show());
  await expectOneSlimePage(desktop);
  // The page is up a moment before the window is shown (it shows once ready): wait for the window.
  await expect.poll(() => desktop.evaluate(() => global.slimeWindow.isVisible())).toBe(true);
  expect(await desktop.evaluate(() => global.slimeState.route)).toBe("/slime?surface=slime");
  const first = await desktop.evaluate(() => {
    const win = global.slimeWindow;
    const bounds = win.getBounds();
    const area = global.primaryWorkArea;
    return {
      visible: win.isVisible(),
      alwaysOnTop: win.isAlwaysOnTop(),
      focusable: win.isFocusable(),
      isKey: global.focusedWindowId() === win.id,
      size: { width: bounds.width, height: bounds.height },
      expected: global.slimeSize,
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
    focusable: true,
    isKey: false,
    inside: true,
  });
  expect(first.size).toEqual(first.expected);
  console.log(
    "The Slime window shows once ready, on top, inside the primary display, without the focus",
  );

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
  expect(await desktop.evaluate(() => global.slimeState.saved)).not.toBeNull();
  console.log("The Slime closes with the last main window and keeps its position");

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

  // A command of the quick view, asked from the Slime window itself through the real navigator:
  // the focused main window takes the route and navigates itself, keeping its page.
  await desktop.evaluate(() => {
    global.secondWindow.show();
    global.secondWindow.focus();
  });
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
  expect(
    await desktop.evaluate(() =>
      global.secondWindow.webContents.executeJavaScript("document.querySelector('h1').textContent"),
    ),
  ).toBe("Main Two");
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
  expect(
    await desktop.evaluate(() =>
      global.mainWindow.webContents.executeJavaScript("document.querySelector('h1').textContent"),
    ),
  ).toBe("Main One");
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

  // A route the rule refuses: no window receives it, and the answer says so.
  const refused = await desktop.evaluate(() =>
    global.slimeWindow.webContents.executeJavaScript(
      "window.paseoDesktop.slime.navigateMainWindow('javascript:alert(1)')",
    ),
  );
  expect(refused).toBe(false);
  expect(await routesOf(desktop, "first")).toEqual(["/new", "/new?serverId=h9"]);
  expect(await routesOf(desktop, "second")).toEqual(["/schedules", "/new?serverId=h1"]);
  console.log("A route that is no route of the app is refused");

  // The quick view grows the floating window and takes its size back (ruling RE46): the right
  // edge of the Slime stays where it is within a pixel, and the window stays inside its work
  // area, which near the bottom edge gives the downward growth up.
  const area = await desktop.evaluate(() => global.primaryWorkArea);
  const closedBounds = await desktop.evaluate(() => {
    const bounds = global.slimeWindow.getBounds();
    return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
  });
  const asked = await desktop.evaluate(() =>
    global.slimeWindow.webContents.executeJavaScript(
      "window.paseoDesktop.slime.setQuickViewOpen(true)",
    ),
  );
  expect(asked).toBe(true);
  const openBounds = await desktop.evaluate(() => {
    const bounds = global.slimeWindow.getBounds();
    return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
  });
  expect(openBounds.width).toBeGreaterThan(closedBounds.width);
  expect(openBounds.height).toBeGreaterThan(closedBounds.height);
  expect(openBounds.x + openBounds.width).toBeCloseTo(closedBounds.x + closedBounds.width, 0);
  expect(openBounds.y).toBeGreaterThanOrEqual(area.y);
  expect(openBounds.y + openBounds.height).toBeLessThanOrEqual(area.y + area.height);
  const askedClose = await desktop.evaluate(() =>
    global.slimeWindow.webContents.executeJavaScript(
      "window.paseoDesktop.slime.setQuickViewOpen(false)",
    ),
  );
  expect(askedClose).toBe(true);
  const backBounds = await desktop.evaluate(() => {
    const bounds = global.slimeWindow.getBounds();
    return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
  });
  expect(backBounds.width).toBe(closedBounds.width);
  expect(backBounds.height).toBe(closedBounds.height);
  expect(backBounds.x + backBounds.width).toBeCloseTo(openBounds.x + openBounds.width, 0);
  expect(backBounds.y).toBeCloseTo(openBounds.y, 0);
  console.log("The quick view grows the floating window and the size comes back");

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
