import { describe, expect, it } from "vitest";
import { configurationEnvironment, daemonLaunchEnvironment } from "./config-environment.js";

describe("daemon environment projections", () => {
  it("keeps only configuration and context environment keys", () => {
    const result = configurationEnvironment({
      PASEO_LISTEN: "127.0.0.1:6767",
      PASEO_NODE_ENV: "test",
      OPENAI_API_KEY: "secret",
      NOT_FOR_CONFIG: "ignored",
    });
    expect(result).toMatchObject({
      PASEO_LISTEN: "127.0.0.1:6767",
      PASEO_NODE_ENV: "test",
      OPENAI_API_KEY: "secret",
    });
    expect(result).not.toHaveProperty("NOT_FOR_CONFIG");
  });

  it("strips managed controls and applies the target home", () => {
    const result = daemonLaunchEnvironment({
      env: { PASEO_LISTEN: "old", PASEO_HOME: "old-home", PASEO_HOST: "legacy", KEEP: "yes" },
      home: "/new-home",
      mode: "managed",
      desktopManaged: true,
    });
    expect(result).toMatchObject({
      PASEO_HOME: "/new-home",
      PASEO_DESKTOP_MANAGED: "1",
      KEEP: "yes",
    });
    expect(result).not.toHaveProperty("PASEO_LISTEN");
    expect(result).not.toHaveProperty("PASEO_HOST");
  });
});
