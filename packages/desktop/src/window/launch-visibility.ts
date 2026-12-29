/** What the launch knows of the Slime: whether it is shown, and whether the dashboard is asked. */
export interface LaunchVisibilityInput {
  slimeVisible: boolean;
  dashboardAtLaunch: boolean;
}

/**
 * Whether the first main window shows at launch. The Slime shown and the setting off, the Slime
 * opens alone and the window waits hidden until a way in shows it; the Slime hidden, the dashboard
 * opens as before, since the app must show something.
 */
export function dashboardShowsAtLaunch(input: LaunchVisibilityInput): boolean {
  return !input.slimeVisible || input.dashboardAtLaunch;
}
