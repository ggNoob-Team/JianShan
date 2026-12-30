import { expect, test, vi } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import {
  buildACPClientCapabilities,
  createLoggedNdJsonStream,
  summarizeACPRequestError,
} from "./acp-agent.js";
import { RequestError } from "@agentclientprotocol/sdk";
import { PassThrough, Readable, Writable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

function readableFromText(text: string): NodeReadableStream {
  return Readable.toWeb(Readable.from([Buffer.from(text)]));
}

test("ACP client capabilities preserve filesystem defaults and metadata overrides", () => {
  expect(buildACPClientCapabilities()).toEqual({
    fs: { readTextFile: false, writeTextFile: false },
    terminal: true,
  });
  expect(
    buildACPClientCapabilities(
      { source: "offline" },
      { fs: { readTextFile: true }, terminal: false },
    ),
  ).toEqual({
    fs: { readTextFile: true, writeTextFile: false },
    terminal: false,
    _meta: { source: "offline" },
  });
});

test("ACP NDJSON stream normalizes numeric response IDs, ignores malformed lines, and writes frames", async () => {
  const logger = createTestLogger();
  const warn = vi.spyOn(logger, "warn");
  const output = new PassThrough();
  const stream = createLoggedNdJsonStream(
    Writable.toWeb(output),
    readableFromText('{"id":"42","result":{"ok":true}}\nnot-json\n\n'),
    { logger, provider: "offline-acp" },
  );
  const reader = stream.readable.getReader();
  await expect(reader.read()).resolves.toEqual({
    done: false,
    value: { id: 42, result: { ok: true } },
  });
  await expect(reader.read()).resolves.toEqual({ done: true, value: undefined });
  expect(warn).toHaveBeenCalledWith(
    expect.objectContaining({ provider: "offline-acp" }),
    "ACP agent emitted non-JSON stdout; ignoring line",
  );

  const outputReader = Readable.toWeb(output).getReader();
  const writer = stream.writable.getWriter();
  await writer.write({ jsonrpc: "2.0", id: 7, result: { ready: true } });
  await writer.releaseLock();
  const frame = await outputReader.read();
  if (frame.done || !frame.value) throw new Error("Expected an ACP output frame");
  expect(new TextDecoder().decode(frame.value)).toBe(
    '{"jsonrpc":"2.0","id":7,"result":{"ready":true}}\n',
  );
});

test("ACP request errors retain structured detail without object stringification", () => {
  const summary = summarizeACPRequestError(
    new RequestError(-32603, "Internal error", { details: "offline provider stopped" }),
  );
  expect(summary).toEqual({
    message: "Internal error: offline provider stopped",
    code: "-32603",
    diagnostic:
      'Internal error: offline provider stopped | code=-32603 | data={"details":"offline provider stopped"}',
  });
});
