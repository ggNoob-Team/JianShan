import { Duplex, PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  Socks5Error,
  Socks5ReplyCode,
  performSocks5Handshake,
  writeSocks5Reply,
} from "./socks5.js";

function socketPair(): { client: Duplex; server: Duplex } {
  const aToB = new PassThrough();
  const bToA = new PassThrough();
  const client = new Duplex({
    read() {},
    write(chunk, encoding, callback) {
      aToB.write(chunk, encoding, callback);
    },
    final(callback) {
      aToB.end(callback);
    },
  });
  const server = new Duplex({
    read() {},
    write(chunk, encoding, callback) {
      bToA.write(chunk, encoding, callback);
    },
    final(callback) {
      bToA.end(callback);
    },
  });
  aToB.on("data", (chunk) => server.push(chunk));
  aToB.on("end", () => server.push(null));
  bToA.on("data", (chunk) => client.push(chunk));
  bToA.on("end", () => client.push(null));
  return { client, server };
}

function writeChunks(client: Duplex, chunks: number[][]): void {
  for (const chunk of chunks) client.write(Buffer.from(chunk));
}

describe("SOCKS5 upstream I behavior", () => {
  it("handles every handshake component in fragmented chunks and preserves pipelined bytes", async () => {
    const { client, server } = socketPair();
    const handshake = performSocks5Handshake(server);
    writeChunks(client, [[0x05], [0x02], [0x02], [0x00]]);
    writeChunks(client, [
      [0x05, 0x01],
      [0x00, 0x03],
      [0x0b],
      [...Buffer.from("api.example")],
      [0x1a],
      [0xe9],
      [...Buffer.from("POST /")],
    ]);

    await expect(handshake).resolves.toEqual({
      host: "api.example",
      port: 6889,
      leftover: Buffer.from("POST /"),
    });
    writeSocks5Reply(server, Socks5ReplyCode.Succeeded);
  });

  it("fails closed when the client ends during a fragmented request and cleans listeners", async () => {
    const { client, server } = socketPair();
    const handshake = performSocks5Handshake(server);
    client.write(Buffer.from([0x05, 0x01, 0x00]));
    client.write(Buffer.from([0x05, 0x01, 0x00, 0x03, 0x10]));
    client.end();

    await expect(handshake).rejects.toEqual(
      expect.objectContaining({
        name: Socks5Error.name,
        message: "SOCKS5 client closed during handshake",
      }),
    );
    expect(server.listenerCount("data")).toBe(0);
    expect(server.listenerCount("end")).toBe(0);
    expect(server.listenerCount("error")).toBe(0);
    expect(server.listenerCount("close")).toBe(0);
  });

  it("propagates socket errors during handshake without emitting a success reply", async () => {
    const { client, server } = socketPair();
    const handshake = performSocks5Handshake(server);
    client.write(Buffer.from([0x05, 0x01, 0x00]));
    const error = new Error("synthetic transport failure");
    server.emit("error", error);

    await expect(handshake).rejects.toBe(error);
    expect(server.listenerCount("data")).toBe(0);
  });

  it("rejects empty domains and zero ports with protocol replies", async () => {
    const empty = socketPair();
    const emptyHandshake = performSocks5Handshake(empty.server);
    empty.client.write(Buffer.from([0x05, 0x01, 0x00]));
    await new Promise((resolve) => setImmediate(resolve));
    empty.client.write(Buffer.from([0x05, 0x01, 0x00, 0x03, 0x00]));
    await expect(emptyHandshake).rejects.toMatchObject({
      replyCode: Socks5ReplyCode.GeneralFailure,
    });

    const zero = socketPair();
    const zeroHandshake = performSocks5Handshake(zero.server);
    zero.client.write(Buffer.from([0x05, 0x01, 0x00]));
    await new Promise((resolve) => setImmediate(resolve));
    zero.client.write(Buffer.from([0x05, 0x01, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
    await expect(zeroHandshake).rejects.toMatchObject({
      replyCode: Socks5ReplyCode.GeneralFailure,
    });
  });
});
