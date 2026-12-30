import { describe, expect, it } from "vitest";

import {
  FRAME_CODEC_DEFLATE_RAW,
  FrameTransport,
  FrameTransportProtocolError,
  selectFrameCodec,
  type FrameCodec,
  type TransportFrame,
} from "./frame-transport.js";

function transport(options: {
  frameBytes?: number;
  enabled?: boolean;
  codec?: FrameCodec;
  minCompressBytes?: number;
  deliver?: TransportFrame[];
  sent?: Array<{ frame: TransportFrame; waitForDrain: boolean }>;
  protocolErrors?: FrameTransportProtocolError[];
  failures?: unknown[];
}) {
  const sent = options.sent ?? [];
  const deliver = options.deliver ?? [];
  const protocolErrors = options.protocolErrors ?? [];
  const failures = options.failures ?? [];
  const instance = new FrameTransport({
    frameBytes: options.frameBytes ?? 8,
    supportsDrain: true,
    minCompressBytes: options.minCompressBytes ?? 1024,
    send: (frame, waitForDrain) => {
      sent.push({ frame, waitForDrain });
    },
    deliver: (frame) => deliver.push(frame),
    onProtocolError: (error) => protocolErrors.push(error),
    onFailure: (error) => failures.push(error),
  });
  instance.enabled = options.enabled ?? false;
  instance.codec = options.codec;
  return { instance, sent, deliver, protocolErrors, failures };
}

function identityCodec(): FrameCodec {
  return {
    id: FRAME_CODEC_DEFLATE_RAW,
    encode: (input) => input,
    decode: (input) => input,
  };
}

describe("FrameTransport framing and recovery", () => {
  it("selects the first deterministic server/local codec intersection", () => {
    const first = identityCodec();
    const second = { ...identityCodec(), id: "other" };
    expect(selectFrameCodec(["other", FRAME_CODEC_DEFLATE_RAW], [first, second])).toBe(second);
    expect(selectFrameCodec([FRAME_CODEC_DEFLATE_RAW], [first, { ...first }])).toBe(first);
    expect(selectFrameCodec(["missing"], [first])).toBeUndefined();
    expect(selectFrameCodec(undefined, [first])).toBeUndefined();
  });

  it("reassembles half-delivered text frames and preserves frame kind", async () => {
    const sender = transport({ frameBytes: 8, enabled: true });
    await sender.instance.send("abcdefghijk");
    expect(sender.sent.length).toBeGreaterThan(1);
    expect(
      sender.sent.every(({ frame, waitForDrain }) => frame instanceof Uint8Array && waitForDrain),
    ).toBe(true);

    const receiver = transport({ frameBytes: 8, enabled: true });
    const frames = sender.sent.map(({ frame }) => frame);
    receiver.instance.receive(frames[0]!);
    expect(receiver.deliver).toEqual([]);
    for (const frame of frames.slice(1)) receiver.instance.receive(frame);
    await receiver.instance.flushInbound();
    expect(receiver.deliver).toEqual(["abcdefghijk"]);
  });

  it("rejects malformed chunk sequences, closes, and refuses later sends", () => {
    const receiver = transport({ enabled: true });
    const malformed = new Uint8Array([0x31, 1, 0, 0, 0x41]);
    expect(() => receiver.instance.receive(malformed)).toThrow(FrameTransportProtocolError);
    expect(() => receiver.instance.send("after close")).toThrow("Transport closed");
    expect(receiver.deliver).toEqual([]);
  });

  it("decodes encoded frames, reports async codec failures, and closes the connection", async () => {
    const encoded = new Uint8Array([0x31, 1, 0, 7, 0x42]);
    const codec: FrameCodec = {
      id: FRAME_CODEC_DEFLATE_RAW,
      encode: (input) => input,
      decode: async () => {
        throw new Error("codec corrupt");
      },
    };
    const receiver = transport({ enabled: true, codec, protocolErrors: [] });
    receiver.instance.receive(encoded);
    await receiver.instance.flushInbound();
    expect(receiver.protocolErrors).toEqual([
      expect.objectContaining({ message: "codec corrupt" }),
    ]);
    expect(receiver.deliver).toEqual([]);
    expect(() => receiver.instance.send("after codec failure")).toThrow("Transport closed");
  });

  it("keeps asynchronous decodes FIFO and drops pending work after close", async () => {
    const resolvers: Array<(value: Uint8Array) => void> = [];
    let secondStarted!: () => void;
    const secondDecodeStarted = new Promise<void>((resolve) => {
      secondStarted = resolve;
    });
    const codec: FrameCodec = {
      id: FRAME_CODEC_DEFLATE_RAW,
      encode: (input) => input,
      decode: (input) =>
        new Promise<Uint8Array>((resolve) => {
          resolvers.push(resolve);
          if (input[0] === 0x42) secondStarted();
        }),
    };
    const receiver = transport({ enabled: true, codec });
    const first = new Uint8Array([0x31, 1, 0, 7, 0x41]);
    const second = new Uint8Array([0x31, 1, 0, 7, 0x42]);
    receiver.instance.receive(first);
    receiver.instance.receive(second);
    expect(resolvers).toHaveLength(1);
    resolvers[0]!(new Uint8Array([0x41]));
    await secondDecodeStarted;
    expect(resolvers).toHaveLength(2);
    resolvers[1]!(new Uint8Array([0x42]));
    await receiver.instance.flushInbound();
    expect(receiver.deliver).toEqual(["A", "B"]);

    const droppedResolvers: Array<(value: Uint8Array) => void> = [];
    const dropped = transport({
      enabled: true,
      codec: {
        ...codec,
        decode: () => new Promise<Uint8Array>((resolve) => droppedResolvers.push(resolve)),
      },
    });
    dropped.instance.receive(first);
    dropped.instance.close();
    droppedResolvers[0]!(new Uint8Array([0x5a]));
    await dropped.instance.flushInbound();
    expect(dropped.deliver).toEqual([]);
  });
});
