import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "playwright/test";

// The floating Slime window on a real Electron: built once, shown without taking the focus,
// guarded against a navigation outside the application, closed with the last main window where
// the platform quits without a window, and never in the way of the quit. Its quick view opens a
// route in a main window through the real preload and IPC, and the voice of the Slime follows
// one main window.

const root = await mkdtemp(path.join(tmpdir(), "paseo-slime-window-"));
const managerPath = fileURLToPath(new URL("../dist/window/slime-window.js", import.meta.url));
const positionPath = fileURLToPath(
  new URL("../dist/window/slime-window-position.js", import.meta.url),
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
     const { createSlimeWindowManager, installSlimeWindowNavigationGuards, closeSlimeAfterLastMainWindowClosed, registerSlimeIpc, sendSlimeRouteToMainWindow, slimeOpenRouteOf, pickSlimeVoiceWindowId } = require(${JSON.stringify(managerPath)});
     const { SLIME_WINDOW_SIZE } = require(${JSON.stringify(positionPath)});
     app.setPath("userData", ${JSON.stringify(path.join(root, "user-data"))});
     const state = (global.slimeState = { opened: [], visibility: [], presence: [], route: null, saved: null, asked: [], unrouted: [] });
     const PRELOAD = ${JSON.stringify(preloadPath)};
     const MAIN_PREFERENCES = { preload: PRELOAD, contextIsolation: true, nodeIntegration: false };
     const mainWindows = () => [global.mainWindow, global.secondWindow].filter((win) => win && !win.isDestroyed());
     const focusedMainWebContentsId = () => {
       const focused = BrowserWindow.getFocusedWindow();
       const found = mainWindows().find((win) => win.webContents.id === focused?.webContents.id);
       return found ? found.webContents.id : null;
     };
     const slimeRouteTargetOf = (win) => ({
       webContentsId: win.webContents.id,
       isMinimized: () => win.isMinimized(),
       restore: () => win.restore(),
       show: () => win.show(),
       focus: () => win.focus(),
       webContents: win.webContents,
     });
     const slimeVoiceTargetOf = (win) => ({ webContentsId: win.webContents.id, webContents: win.webContents });
     app.whenReady().then(async () => {
       global.mainWindow = new BrowserWindow({ show: false, webPreferences: MAIN_PREFERENCES });
       await global.mainWindow.loadURL(${JSON.stringify(MAIN_PAGES[0])});
       global.secondWindow = new BrowserWindow({ show: false, webPreferences: MAIN_PREFERENCES });
       await global.secondWindow.loadURL(${JSON.stringify(MAIN_PAGES[1])});
       // Each main window records the routes the quick view of the Slime hands it, the way the
       // SlimeOpenRouteListener of the app would.
       for (const win of mainWindows()) {
         await win.webContents.executeJavaScript(
           "window.__routes = []; window.paseoDesktop.events.on('slime-open-route', (payload) => { window.__routes.push(payload.route); }); undefined",
         );
       }
       // The handlers of main.ts, over the windows this harness owns.
       ipcMain.handle("paseo:slime:navigate-main-window", (_event, route) => {
         state.asked.push(route);
         const took = sendSlimeRouteToMainWindow({
           windows: mainWindows().map(slimeRouteTargetOf),
           focusedWebContentsId: focusedMainWebContentsId(),
           route,
         });
         if (took !== null) {
           return true;
         }
         // No main window took it: main opens a new one on the route. The harness has no
         // application to load, so it records what would have been opened.
         if (slimeOpenRouteOf(route) !== null) {
           state.unrouted.push(route);
           return true;
         }
         return false;
       });
       ipcMain.handle("paseo:slime:voice", (event) =>
         event.sender.id === pickSlimeVoiceWindowId({
           windows: mainWindows().map(slimeVoiceTargetOf),
           focusedWebContentsId: focusedMainWebContentsId(),
         }));
       global.slimeManager = createSlimeWindowManager({
         createWindow: (options) => {
           const win = (global.slimeWindow = new BrowserWindow(options));
           installSlimeWindowNavigationGuards(win, {
             isApplicationUrl: (url) => url === ${JSON.stringify(TRUSTED_PAGE)},
             openExternal: (url) => state.opened.push(url),
           });
           return win;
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

/** The routes a main window recorded, read from the main process. */
const routesOf = (desktop, target) =>
  desktop.evaluate((_electron, named) => {
    const win = named === "second" ? global.secondWindow : global.mainWindow;
    return win.webContents.executeJavaScript("window.__routes");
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

  // A command of the quick view, asked from the Slime window itself through the real preload:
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

  // Nothing is focused that is a main window (the Slime takes the focus): the first takes it.
  await desktop.evaluate(() => global.slimeWindow.focus());
  await expect
    .poll(() => desktop.evaluate(() => global.focusedWindowId()))
    .toBe(await desktop.evaluate(() => global.slimeWindow.id));
  await desktop.evaluate(() =>
    global.slimeWindow.webContents.executeJavaScript(
      "window.paseoDesktop.slime.navigateMainWindow('/new?serverId=h1')",
    ),
  );
  await expect.poll(() => routesOf(desktop, "first")).toEqual(["/new?serverId=h1"]);
  expect(await routesOf(desktop, "second")).toEqual(["/schedules"]);
  expect(
    await desktop.evaluate(() =>
      global.mainWindow.webContents.executeJavaScript("document.querySelector('h1').textContent"),
    ),
  ).toBe("Main One");
  console.log("Without a focused main window, the first takes the route, never a loadURL");

  // A route the main process refuses: no window receives it, and the answer says so.
  const refused = await desktop.evaluate(() =>
    global.slimeWindow.webContents.executeJavaScript(
      "window.paseoDesktop.slime.navigateMainWindow('javascript:alert(1)')",
    ),
  );
  expect(refused).toBe(false);
  expect(await routesOf(desktop, "first")).toEqual(["/new?serverId=h1"]);
  expect(await routesOf(desktop, "second")).toEqual(["/schedules"]);
  console.log("A route that is no route of the app is refused");

  // The voice of the Slime lives in one main window: the focused one answers, the others do not,
  // and the Slime window itself never carries the voice.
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
  await desktop.evaluate(() => global.slimeWindow.focus());
  await expect
    .poll(() => desktop.evaluate(() => global.focusedWindowId()))
    .toBe(await desktop.evaluate(() => global.slimeWindow.id));
  expect(
    await desktop.evaluate(() =>
      global.mainWindow.webContents.executeJavaScript("window.paseoDesktop.slime.voice()"),
    ),
  ).toBe(true);
  expect(
    await desktop.evaluate(() =>
      global.slimeWindow.webContents.executeJavaScript("window.paseoDesktop.slime.voice()"),
    ),
  ).toBe(false);
  console.log("The voice of the Slime follows the focused main window, else the first");
} finally {
  // A shown Slime window must not keep the application alive past its quit.
  await desktop?.close();
  await rm(root, { recursive: true, force: true });
}
