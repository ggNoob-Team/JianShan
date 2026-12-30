import { describe, expect, it } from "vitest";
import {
  ADD_HOST_OPTION_ID,
  ALL_HOSTS_OPTION_ID,
  getHostPickerLabel,
} from "./host-picker-constants";

const hosts = [
  { serverId: "local", label: "This computer" },
  { serverId: "remote", label: "Build server" },
];

describe("host picker labels", () => {
  it("prefers the selected host label over fallback labels", () => {
    expect(getHostPickerLabel(hosts, "remote", { includeAllHost: true })).toBe("Build server");
  });

  it("only exposes special labels when their options are enabled", () => {
    expect(getHostPickerLabel(hosts, ALL_HOSTS_OPTION_ID, { includeAllHost: true })).toBe(
      "All hosts",
    );
    expect(getHostPickerLabel(hosts, ADD_HOST_OPTION_ID, { includeAddHost: true })).toBe(
      "Add host",
    );
    expect(getHostPickerLabel(hosts, ALL_HOSTS_OPTION_ID)).toBe("Host");
  });

  it("uses the all-host fallback for an unknown value when enabled", () => {
    expect(getHostPickerLabel(hosts, "missing", { includeAllHost: true })).toBe("All hosts");
    expect(getHostPickerLabel(hosts, "missing")).toBe("Host");
  });
});
