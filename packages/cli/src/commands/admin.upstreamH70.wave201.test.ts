import { afterEach, describe, expect, it, vi } from "vitest";

const adminMocks = vi.hoisted(() => ({
  readAdminServerInfo: vi.fn(),
  resolveAdminListen: vi.fn(() => ({ host: "127.0.0.1", port: 6768 })),
  resolveAdminUrl: vi.fn(() => "http://127.0.0.1:6768/admin"),
  ensureAdminKey: vi.fn(),
  rotateAdminKey: vi.fn(),
  startAdminServer: vi.fn(),
}));
const daemonMocks = vi.hoisted(() => ({
  initializeDefaultPaseoHome: vi.fn(async () => undefined),
}));

vi.mock("@getpaseo/server/admin", () => adminMocks);
vi.mock("@getpaseo/server/daemon-control", () => daemonMocks);

import { createAdminCommand } from "./admin.js";

const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

afterEach(() => {
  vi.clearAllMocks();
  stdout.mockClear();
  stderr.mockClear();
});

describe("admin CLI command boundaries", () => {
  it("prints the running URL and falls back to configured listen when absent", async () => {
    adminMocks.readAdminServerInfo.mockResolvedValueOnce({ url: "http://127.0.0.1:7777/admin" });
    const command = createAdminCommand();
    await command.parseAsync(["node", "admin", "url", "--home", "/tmp/admin-upstream"]);
    expect(stdout.mock.calls.map(([value]) => String(value)).join("")).toContain(
      "http://127.0.0.1:7777/admin",
    );

    stdout.mockClear();
    adminMocks.readAdminServerInfo.mockResolvedValueOnce(null);
    await command.parseAsync(["node", "admin", "url", "--home", "/tmp/admin-upstream"]);
    expect(adminMocks.resolveAdminListen).toHaveBeenCalledOnce();
    expect(stdout.mock.calls.map(([value]) => String(value)).join("")).toContain(
      "http://127.0.0.1:6768/admin",
    );
  });

  it("rejects remote admin access and malformed listen values without starting services", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((code) => {
      throw new Error(`exit:${String(code)}`);
    });

    await expect(
      createAdminCommand().parseAsync(["node", "admin", "url", "--host", "remote.test:6767"]),
    ).rejects.toThrow("exit:1");
    await expect(
      createAdminCommand().parseAsync([
        "node",
        "admin",
        "serve",
        "--home",
        "/tmp/admin-upstream",
        "--listen",
        "malformed",
      ]),
    ).rejects.toThrow("exit:1");
    expect(adminMocks.startAdminServer).not.toHaveBeenCalled();
    exit.mockRestore();
  });

  it("keeps the real admin command tree and local selectors", () => {
    const command = createAdminCommand();
    expect(command.name()).toBe("admin");
    expect(command.commands.map((child) => child.name())).toEqual([
      "url",
      "key",
      "rotate-key",
      "serve",
    ]);
    expect(command.options.map((option) => option.long)).toEqual(
      expect.arrayContaining(["--home", "--host"]),
    );
    expect(
      command.commands
        .find((child) => child.name() === "serve")
        ?.options.map((option) => option.long),
    ).toContain("--listen");
  });
});
