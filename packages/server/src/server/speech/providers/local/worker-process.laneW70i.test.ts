import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import type {
  LocalSpeechWorkerRequest,
  LocalSpeechWorkerToParentMessage,
} from "./worker-protocol.js";

const workers: ChildProcess[] = [];

function resolveExecArgv(): string[] {
  const loaderUrl = new URL("../../../../terminal/terminal-ts-loader.mjs", import.meta.url).href;
  const importSource = [
    'import { register } from "node:module";',
    'import { pathToFileURL } from "node:url";',
    `register(${JSON.stringify(loaderUrl)}, pathToFileURL("./"));`,
  ].join(" ");
  return [
    "--experimental-strip-types",
    "--import",
    `data:text/javascript,${encodeURIComponent(importSource)}`,
  ];
}

function startWorker(): ChildProcess {
  const worker = fork(fileURLToPath(new URL("./worker-process.ts", import.meta.url)), [], {
    execArgv: resolveExecArgv(),
    serialization: "advanced",
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  workers.push(worker);
  return worker;
}

function request(
  worker: ChildProcess,
  message: LocalSpeechWorkerRequest,
): Promise<Extract<LocalSpeechWorkerToParentMessage, { type: "response" }>> {
  return new Promise((resolve, reject) => {
    const onMessage = (response: LocalSpeechWorkerToParentMessage): void => {
      if (response.type !== "response" || response.requestId !== message.requestId) return;
      worker.off("message", onMessage);
      worker.off("error", onError);
      resolve(response);
    };
    const onError = (error: Error): void => {
      worker.off("message", onMessage);
      worker.off("error", onError);
      reject(error);
    };
    worker.on("message", onMessage);
    worker.once("error", onError);
    worker.send(message);
  });
}

afterEach(() => {
  for (const worker of workers.splice(0)) {
    if (worker.connected) worker.disconnect();
    if (!worker.killed) worker.kill();
  }
});

describe("local speech worker process lane W70i", () => {
  it("answers control requests for unknown sessions without loading a speech model", async () => {
    const worker = startWorker();
    const response = await request(worker, {
      type: "session.append",
      requestId: "append-unknown",
      sessionId: "missing-session",
      audio: new ArrayBuffer(0),
    });
    expect(response).toEqual({ type: "response", requestId: "append-unknown", ok: true });
  });

  it("closes an unknown session id idempotently and returns an acknowledgement", async () => {
    const worker = startWorker();
    const first = await request(worker, {
      type: "session.close",
      requestId: "close-first",
      sessionId: "missing-session",
    });
    const second = await request(worker, {
      type: "session.close",
      requestId: "close-second",
      sessionId: "missing-session",
    });
    expect(first).toEqual({ type: "response", requestId: "close-first", ok: true });
    expect(second).toEqual({ type: "response", requestId: "close-second", ok: true });
  });
});
