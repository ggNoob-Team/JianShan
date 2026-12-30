import { describe, expect, it } from "vitest";
import type { DirectConnectionHostLabels } from "@/components/direct-connection-host";
import {
  canSwitchToForm,
  commitHost,
  editHost,
  editPort,
  openDirectConnection,
  pasteDirectConnection,
  resolveConnection,
  switchMode,
} from "./direct-connection";

const OFFER_LINK = "https://app.paseo.sh/#connect=eyJ2IjoxLCJpZCI6Im9mZmVyIn0";
const labels: DirectConnectionHostLabels = {
  hostRequired: "Host is required",
  invalidPort: "Port is invalid",
};

function form(overrides: Partial<ReturnType<typeof openDirectConnection>>) {
  return { ...openDirectConnection(), ...overrides };
}

describe("upstream direct connection state", () => {
  it("smart-pastes a URI into the visible host form and preserves credentials", () => {
    const input = form({ host: "localhost" });
    const next = pasteDirectConnection(input, "tcp://example.test:7443?ssl=true&password=secret");

    expect(next).toEqual({
      mode: "form",
      host: "example.test",
      port: "7443",
      useTls: true,
      password: "secret",
    });
    expect(resolveConnection(next!, labels)).toEqual({
      kind: "direct",
      uri: "tcp://example.test:7443?ssl=true",
      endpoint: "example.test:7443",
      useTls: true,
      password: "secret",
    });
  });

  it("keeps manual typing literal but commits a complete host:port on blur", () => {
    const typed = editHost(openDirectConnection(), "example.test:7443", {
      allowSmartPaste: false,
    });
    expect(typed).toEqual({
      mode: "form",
      host: "example.test:7443",
      port: "6767",
      useTls: false,
      password: "",
    });

    const committed = commitHost(typed);
    expect(committed).toEqual({
      mode: "form",
      host: "example.test",
      port: "7443",
      useTls: false,
      password: "",
    });
  });

  it("smart-pastes IPv6 into Port and keeps pairing links out of form mode", () => {
    const input = form({ host: "localhost", port: "6767" });
    const ipv6 = editPort(input, "[::1]:7443", { selection: { start: 0, end: 0 } });
    expect(ipv6).toEqual({
      mode: "form",
      host: "::1",
      port: "7443",
      useTls: false,
      password: "",
    });

    const pairing = pasteDirectConnection(input, OFFER_LINK);
    expect(pairing).toEqual({ mode: "uri", uri: OFFER_LINK, prompt: null });
    expect(canSwitchToForm(pairing!)).toBe(false);
    expect(switchMode(pairing!, "form")).toEqual(pairing);
  });
});
