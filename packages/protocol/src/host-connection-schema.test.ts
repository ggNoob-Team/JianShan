import { describe, expect, it } from "vitest";
import { DirectTcpHostConnectionSchema } from "./host-connection-schema.js";

describe("DirectTcpHostConnectionSchema", () => {
  it("defaults TLS to false for legacy connection input", () => {
    expect(
      DirectTcpHostConnectionSchema.parse({
        id: "host-1",
        type: "directTcp",
        endpoint: "127.0.0.1:6767",
      }),
    ).toEqual({
      id: "host-1",
      type: "directTcp",
      endpoint: "127.0.0.1:6767",
      useTls: false,
    });
  });

  it("preserves explicit TLS and optional password", () => {
    expect(
      DirectTcpHostConnectionSchema.parse({
        id: "host-1",
        type: "directTcp",
        endpoint: "daemon.example.test:6767",
        useTls: true,
        password: "secret",
      }),
    ).toEqual({
      id: "host-1",
      type: "directTcp",
      endpoint: "daemon.example.test:6767",
      useTls: true,
      password: "secret",
    });
  });

  it.each([
    { id: 42, type: "directTcp", endpoint: "127.0.0.1:6767" },
    { id: "host-1", type: "wrong", endpoint: "127.0.0.1:6767" },
    { id: "host-1", type: "directTcp", endpoint: 6767 },
    { id: "host-1", type: "directTcp", endpoint: "127.0.0.1:6767", useTls: "true" },
  ])("rejects invalid connection input %#", (input) => {
    expect(DirectTcpHostConnectionSchema.safeParse(input).success).toBe(false);
  });
});
