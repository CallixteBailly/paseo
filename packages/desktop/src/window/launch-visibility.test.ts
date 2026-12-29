import { describe, expect, it } from "vitest";
import { dashboardShowsAtLaunch } from "./launch-visibility.js";

describe("launch visibility", () => {
  it("shows the dashboard at launch when the setting asks for it", () => {
    expect(dashboardShowsAtLaunch({ slimeVisible: true, dashboardAtLaunch: true })).toBe(true);
  });

  it("leaves the dashboard hidden when the Slime is shown and the setting is off", () => {
    expect(dashboardShowsAtLaunch({ slimeVisible: true, dashboardAtLaunch: false })).toBe(false);
  });

  it("shows the dashboard when the Slime is hidden: the app must show something", () => {
    expect(dashboardShowsAtLaunch({ slimeVisible: false, dashboardAtLaunch: false })).toBe(true);
  });
});
