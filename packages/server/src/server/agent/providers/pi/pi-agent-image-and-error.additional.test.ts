import { existsSync, rmSync } from "node:fs";
import { expect, test } from "vitest";
import pino from "pino";

import type { AgentSessionConfig } from "../../agent-sdk-types.js";
import { PiRpcAgentClient } from "./agent.js";
import { FakePi } from "./test-utils/fake-pi.js";

const IMAGE_DATA =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=";

function createConfig(overrides: Partial<AgentSessionConfig> = {}): AgentSessionConfig {
  return { provider: "pi", cwd: "/tmp/pi-additional-test", ...overrides };
}

test("Pi forwards an image to a vision model and cleans the session after a terminal provider error", async () => {
  const runtime = new FakePi();
  runtime.queueSessionSetup((session) => {
    session.models = [
      {
        provider: "openai",
        id: "vision",
        name: "Vision",
        input: ["text", "image"],
        reasoning: false,
        thinkingLevelMap: {},
      },
    ];
    session.state = { ...session.state, model: session.models[0] };
  });
  const client = new PiRpcAgentClient({ logger: pino({ level: "silent" }), runtime });
  const session = await client.createSession(createConfig({ model: "openai/vision" }));
  const fakeSession = runtime.latestSession();
  const running = session.run([
    { type: "text", text: "Describe this" },
    { type: "image", data: IMAGE_DATA, mimeType: "image/png" },
  ]);
  await new Promise<void>((resolve) => setImmediate(resolve));
  fakeSession.finishTurn({
    role: "assistant",
    stopReason: "error",
    errorMessage: "quota exhausted",
    content: [],
  });

  await expect(running).rejects.toThrow(/quota exhausted/);
  expect(fakeSession.prompts).toEqual([{ message: "Describe this", imageCount: 1 }]);
  await session.close();
});

test("Pi uses a text hint for an image when the selected model does not advertise image input", async () => {
  const runtime = new FakePi();
  runtime.queueSessionSetup((session) => {
    session.models = [
      {
        provider: "openai",
        id: "text-only",
        name: "Text only",
        input: ["text"],
        reasoning: false,
        thinkingLevelMap: {},
      },
    ];
    session.state = { ...session.state, model: session.models[0] };
    session.setModelResult = session.models[0];
  });
  const client = new PiRpcAgentClient({ logger: pino({ level: "silent" }), runtime });
  const session = await client.createSession(createConfig({ model: "openai/text-only" }));
  const fakeSession = runtime.latestSession();
  let imagePath: string | undefined;
  try {
    const running = session.run([
      { type: "text", text: "Inspect" },
      { type: "image", data: IMAGE_DATA, mimeType: "image/png" },
    ]);
    await expect.poll(() => fakeSession.prompts.length, { timeout: 10_000 }).toBe(1);
    const prompt = fakeSession.prompts[0];
    if (!prompt) throw new Error("Pi did not record the image prompt");
    expect(prompt.message).toMatch(/^Inspect\n\n\[Image available at: .+\.png\]$/);
    imagePath = prompt.message.match(/\[Image available at: (.+\.png)\]/)?.[1];
    if (!imagePath) throw new Error("Pi image prompt did not include a materialized path");
    expect(existsSync(imagePath)).toBe(true);
    fakeSession.finishTurn();
    await running;
  } finally {
    if (imagePath) rmSync(imagePath, { force: true });
    await session.close();
  }
});
