import { describe, expect, it } from "vitest";
import {
  defaultHostAppearance,
  normalizeStoredHostAppearance,
  selectHostBadges,
} from "./appearance";

describe("host appearance selection details", () => {
  it("renders an explicitly named badge with its trimmed display label", () => {
    const badges = selectHostBadges({
      hosts: [
        {
          serverId: "remote-1",
          label: "  Build server  ",
          appearance: { color: "violet", badgeDisplay: "name" },
        },
      ],
      localServerId: null,
      enabled: true,
    });

    expect(badges.get("remote-1")).toEqual({
      serverId: "remote-1",
      label: "Build server",
      color: "violet",
      icon: "server",
      showLabel: true,
    });
  });

  it("rejects extra persisted fields instead of partially accepting an old shape", () => {
    expect(
      normalizeStoredHostAppearance({
        ...defaultHostAppearance(),
        badgeDisplay: "name",
        obsolete: true,
      }),
    ).toEqual(defaultHostAppearance());
  });

  it("lets duplicate host records resolve to the last registry entry", () => {
    const badges = selectHostBadges({
      hosts: [
        {
          serverId: "remote-1",
          label: "Old name",
          appearance: { color: "blue", badgeDisplay: "name" },
        },
        {
          serverId: "remote-1",
          label: "New name",
          appearance: { color: "orange", badgeDisplay: "icon" },
        },
      ],
      localServerId: null,
      enabled: true,
    });

    expect(badges.get("remote-1")).toEqual({
      serverId: "remote-1",
      label: "New name",
      color: "orange",
      icon: "server",
      showLabel: false,
    });
  });
});
