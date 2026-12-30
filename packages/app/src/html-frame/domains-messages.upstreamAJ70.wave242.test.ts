import { describe, expect, test } from "vitest";

import { parseHtmlFrameDomain, validateHtmlFrameCsp } from "./domains";
import {
  INTERNAL_MARKER,
  routeNativePageText,
  routePageMessage,
  serializeForPage,
} from "./messages";

describe("HTML frame domain and message boundaries upstream AJ70", () => {
  test("canonicalizes a mixed-case secure origin and numeric port without widening the path", () => {
    expect(parseHtmlFrameDomain("HTTPS://Api.Example.COM:443/v1/", "resourceDomains")).toEqual({
      ok: true,
      source: "https://api.example.com:443/v1/",
    });
  });

  test("rejects websocket resources while preserving websocket connect origins", () => {
    expect(parseHtmlFrameDomain("wss://stream.example.com", "resourceDomains")).toEqual({
      ok: false,
      reason: "resources load over https only",
    });
    expect(parseHtmlFrameDomain("wss://stream.example.com", "connectDomains")).toEqual({
      ok: true,
      source: "wss://stream.example.com",
    });
  });

  test("keeps valid CSP entries isolated from malformed and excess entries", () => {
    const result = validateHtmlFrameCsp({
      resourceDomains: [
        "https://cdn.example.com",
        "https://cdn.example.com",
        "https://bad.example.com/a",
      ],
      connectDomains: ["wss://socket.example.com", 42, "https://api.example.com"],
    });
    expect(result.resourceDomains).toEqual(["https://cdn.example.com"]);
    expect(result.connectDomains).toEqual(["wss://socket.example.com", "https://api.example.com"]);
    expect(result.dropped.map((entry) => entry.list)).toEqual([
      "resourceDomains",
      "connectDomains",
    ]);
    expect(result.dropped[1]?.message).toContain("not a string");
  });

  test("treats forged private markers as dropped unless their internal payload is valid", () => {
    expect(routePageMessage({ [INTERNAL_MARKER]: { type: "height", height: NaN } })).toEqual({
      kind: "dropped",
      reason: "malformed internal message",
    });
    expect(routePageMessage({ [INTERNAL_MARKER]: { type: "ready", token: "token-1" } })).toEqual({
      kind: "internal",
      message: { type: "ready", token: "token-1" },
    });
  });

  test("recovers from invalid native text and keeps ordinary JSON messages routable", () => {
    expect(routeNativePageText("not-json")).toEqual({
      kind: "dropped",
      reason: "page message is not JSON",
    });
    expect(routeNativePageText('{"event":"ready"}')).toEqual({
      kind: "page",
      value: { event: "ready" },
    });
  });

  test("serializes supported values and refuses cyclic or oversized payloads", () => {
    expect(serializeForPage({ event: "ping", count: 2 })).toEqual({
      ok: true,
      text: '{"event":"ping","count":2}',
    });
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    expect(serializeForPage(cyclic)).toEqual({
      ok: false,
      reason: "message is not JSON-serializable",
    });
  });
});
