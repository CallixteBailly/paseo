import { describe, expect, it } from "vitest";
import { SLIME_OPEN_ROUTE_MAX_LENGTH, slimeOpenRouteOf } from "./open-route.js";

describe("slimeOpenRouteOf", () => {
  it("accepts the routes the builders produce", () => {
    expect(slimeOpenRouteOf("/schedules")).toBe("/schedules");
    expect(slimeOpenRouteOf("/new")).toBe("/new");
    expect(slimeOpenRouteOf("/new?serverId=h1&projectId=p1")).toBe("/new?serverId=h1&projectId=p1");
    expect(slimeOpenRouteOf("/h/h1/workspace/ws-1?open=draft%3Adraft-1")).toBe(
      "/h/h1/workspace/ws-1?open=draft%3Adraft-1",
    );
    expect(slimeOpenRouteOf("/settings/hosts/h1/projects")).toBe("/settings/hosts/h1/projects");
    expect(slimeOpenRouteOf("/h/localhost/workspace/a-path")).toBe("/h/localhost/workspace/a-path");
  });

  it("accepts the root route, which opens a window on its own startup route", () => {
    expect(slimeOpenRouteOf("/")).toBe("/");
    expect(slimeOpenRouteOf("")).toBeNull();
  });

  it("refuses the backslashed shapes that send a window to another origin", () => {
    // The shapes the review ran through `new URL(route, devServer)`: each of them resolved to
    // another host, which a development window would load with its whole preload.
    const origins = [
      "/\\host",
      "/\\/host",
      "/\\t\\host",
      "/\\\\thost",
      "/\\t/host",
      "/\\n/host",
      "/\\r/host",
    ];
    for (const route of origins) {
      expect(slimeOpenRouteOf(route), route).toBeNull();
    }
  });

  it("refuses a protocol-relative route whatever follows it", () => {
    for (const route of [
      "//host",
      "//h:99999",
      "//h:notaport",
      "//%",
      "//[::1",
      "//\u0000",
      "//",
    ]) {
      expect(slimeOpenRouteOf(route), route).toBeNull();
    }
  });

  it("refuses control characters and whitespace anywhere in the route", () => {
    for (const route of [
      "/\thost",
      "/\nhost",
      "/\rhost",
      "/ schedules",
      "/schedules ",
      "/\u0000",
      "/\u007f",
      "/\u0080host",
      "/\u009fhost",
      "/\u00a0host",
    ]) {
      expect(slimeOpenRouteOf(route), JSON.stringify(route)).toBeNull();
    }
  });

  it("refuses a percent that does not open a valid escape", () => {
    for (const route of ["/%E0%A4%A", "/a%zz", "/h/%", "/%G1", "/h/%E0%A4%A/x?open=draft%3Ad1"]) {
      expect(slimeOpenRouteOf(route), route).toBeNull();
    }
    // A well formed escape stands, as the open intents the builders produce carry.
    expect(slimeOpenRouteOf("/h/h1/workspace/ws-1?open=draft%3Adraft-1")).toBe(
      "/h/h1/workspace/ws-1?open=draft%3Adraft-1",
    );
  });

  it("refuses anything that is not a route of the app", () => {
    for (const route of [
      "",
      "schedules",
      "javascript:alert(1)",
      "paseo://app/schedules",
      42,
      null,
      undefined,
      {},
    ]) {
      expect(slimeOpenRouteOf(route)).toBeNull();
    }
  });

  it("refuses a route beyond the cap", () => {
    const within = `/${"a".repeat(SLIME_OPEN_ROUTE_MAX_LENGTH - 1)}`;
    const beyond = `/${"a".repeat(SLIME_OPEN_ROUTE_MAX_LENGTH)}`;
    expect(within.length).toBe(SLIME_OPEN_ROUTE_MAX_LENGTH);
    expect(slimeOpenRouteOf(within)).toBe(within);
    expect(slimeOpenRouteOf(beyond)).toBeNull();
  });
});
