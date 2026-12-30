import { Socket } from "node:net";
import { describe, expect, it } from "vitest";

import {
  attachFramedSocket,
  encodeFrame,
  FrameDecoder,
  TerminalWorkerFrameError,
} from "./terminal-worker-frames.js";

describe("terminal worker framed socket upstream lifecycle", () => {
  it("decodes split and coalesced v8 frames while preserving payload types", () => {
    const first = encodeFrame({ type: "screen", rows: 24, title: "main" });
    const second = encodeFrame({ type: "output", bytes: Buffer.from([1, 2, 3]) });
    const decoder = new FrameDecoder();

    expect(decoder.push(first.subarray(0, 3))).toEqual([]);
    expect(decoder.push(Buffer.concat([first.subarray(3), second]))).toEqual([
      { type: "screen", rows: 24, title: "main" },
      { type: "output", bytes: Buffer.from([1, 2, 3]) },
    ]);
  });

  it("destroys a connected socket when a malformed oversized frame arrives", () => {
    const socket = new Socket();
    const received: unknown[] = [];
    const framed = attachFramedSocket(socket, (message) => received.push(message));
    const errors: Error[] = [];
    socket.on("error", (error) => errors.push(error));

    const header = Buffer.alloc(4);
    header.writeUInt32BE(256 * 1024 * 1024 + 1, 0);
    socket.emit("data", header);

    expect(received).toEqual([]);
    expect(socket.destroyed).toBe(true);
    expect(errors).toHaveLength(0);
    framed.close();
  });

  it("reports frame-size violations before a socket wrapper is involved", () => {
    expect(() => {
      const decoder = new FrameDecoder();
      const header = Buffer.alloc(4);
      header.writeUInt32BE(256 * 1024 * 1024 + 1, 0);
      decoder.push(header);
    }).toThrow(TerminalWorkerFrameError);
  });
});
