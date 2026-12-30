import { PendingOpenProjectStore } from "../pending-open-project-store.js";

export interface OwnedDesktopWindow<TNavigationTarget> {
  webContentsId: number;
  isDestroyed(): boolean;
  isVisible(): boolean;
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
  sendNavigation(target: TNavigationTarget): void;
}

interface DesktopWindowOwnerPort<TNavigationTarget> {
  create(input: {
    initialRoute: string | null;
    restoreWindowState: boolean;
    /** True when the window is created hidden and waits for a way in to show it. */
    hidden: boolean;
    onCreated(webContentsId: number): void;
    onClosed(webContentsId: number): void;
  }): Promise<OwnedDesktopWindow<TNavigationTarget>>;
  windows(): OwnedDesktopWindow<TNavigationTarget>[];
  focusedWindow(): OwnedDesktopWindow<TNavigationTarget> | null;
  navigationRoute(target: TNavigationTarget): string;
  deliverNavigation(webContentsId: number, target: TNavigationTarget): TNavigationTarget | null;
}

export interface DesktopWindowOwner<TNavigationTarget> {
  /** The first window of a session; `hidden` keeps it unseen until a way in shows it. */
  openPrimary(input?: {
    initialRoute?: string | null;
    pendingProjectPath?: string | null;
    hidden?: boolean;
  }): Promise<void>;
  openAdditional(input?: { pendingProjectPath?: string | null }): Promise<void>;
  openOrFocusNavigation(
    target: TNavigationTarget,
    options?: { preferredWindow?: OwnedDesktopWindow<TNavigationTarget> | null },
  ): Promise<void>;
  /** What an activation asks (the icon of the Dock): a window back when none is left, then the
   * dashboard on screen when none is. */
  restoreWhenActivated(): Promise<void>;
  /** Shows the dashboard: the window that waits, else a new one. */
  showDashboard(): Promise<void>;
  /**
   * Shows the dashboard only when no main window is on screen (a minimized one is not): what
   * hides the Slime or activates the app calls, so the screen never loses both. Whether it showed.
   */
  showDashboardWhenNoneVisible(): Promise<boolean>;
  takePendingProject(webContentsId: number): string | null;
}

export function createDesktopWindowOwner<TNavigationTarget>(
  port: DesktopWindowOwnerPort<TNavigationTarget>,
): DesktopWindowOwner<TNavigationTarget> {
  const pendingProjects = new PendingOpenProjectStore();
  let navigationWindowCreation: Promise<void> | null = null;

  const open = async (input: {
    initialRoute: string | null;
    pendingProjectPath: string | null;
    restoreWindowState: boolean;
    hidden: boolean;
  }): Promise<void> => {
    await port.create({
      initialRoute: input.initialRoute,
      restoreWindowState: input.restoreWindowState,
      hidden: input.hidden,
      onCreated: (webContentsId) => {
        pendingProjects.set(webContentsId, input.pendingProjectPath);
      },
      onClosed: (webContentsId) => {
        pendingProjects.delete(webContentsId);
      },
    });
  };

  const owner: DesktopWindowOwner<TNavigationTarget> = {
    openPrimary: (input = {}) =>
      open({
        initialRoute: input.initialRoute ?? null,
        pendingProjectPath: input.pendingProjectPath ?? null,
        restoreWindowState: true,
        hidden: input.hidden ?? false,
      }),
    openAdditional: (input = {}) =>
      open({
        initialRoute: null,
        pendingProjectPath: input.pendingProjectPath ?? null,
        restoreWindowState: false,
        hidden: false,
      }),
    async openOrFocusNavigation(target, options) {
      const preferred = options?.preferredWindow;
      const windows = port.windows();
      const window =
        (preferred &&
        windows.some((candidate) => candidate.webContentsId === preferred.webContentsId) &&
        !preferred.isDestroyed()
          ? preferred
          : null) ??
        port.focusedWindow() ??
        windows.find((candidate) => candidate.isVisible()) ??
        windows[0];
      if (!window || window.isDestroyed()) {
        if (!navigationWindowCreation) {
          navigationWindowCreation = owner
            .openPrimary({ initialRoute: port.navigationRoute(target) })
            .finally(() => {
              navigationWindowCreation = null;
            });
          await navigationWindowCreation;
          return;
        }
        await navigationWindowCreation;
        await owner.openOrFocusNavigation(target, options);
        return;
      }
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
      const deliverable = port.deliverNavigation(window.webContentsId, target);
      if (deliverable) window.sendNavigation(deliverable);
    },
    async restoreWhenActivated() {
      if (port.windows().length === 0) await owner.openPrimary();
      // The dashboard may wait hidden since a launch that opened the Slime alone: the Dock is a
      // way in like the others. After the restore, never beside it: run together, each saw no
      // window and the Dock opened two.
      await owner.showDashboardWhenNoneVisible();
    },
    async showDashboard() {
      const windows = port.windows();
      const window =
        port.focusedWindow() ?? windows.find((candidate) => candidate.isVisible()) ?? windows[0];
      // No window is left, or the one remembered is gone: the dashboard opens as at a launch.
      if (!window || window.isDestroyed()) {
        await owner.openPrimary();
        return;
      }
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
    },
    async showDashboardWhenNoneVisible() {
      const onScreen = port
        .windows()
        .some(
          (candidate) =>
            !candidate.isDestroyed() && candidate.isVisible() && !candidate.isMinimized(),
        );
      if (onScreen) {
        return false;
      }
      await owner.showDashboard();
      return true;
    },
    takePendingProject: (webContentsId) => pendingProjects.take(webContentsId),
  };
  return owner;
}
