import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { createTempDir } from "../../test-utils/temp-dir.js";
import {
  DEFAULT_ADMIN_HOST,
  DEFAULT_ADMIN_PORT,
  clearAdminServerInfo,
  formatAdminListen,
  readAdminServerInfo,
  resolveAdminListen,
  resolveAdminStatePath,
  resolveAdminUrl,
  setAdminKey,
  writeAdminServerInfo,
} from "./admin-control.js";

test("admin control resolves isolated listen and URL contracts", () => {
  expect(resolveAdminListen({})).toEqual({ host: DEFAULT_ADMIN_HOST, port: DEFAULT_ADMIN_PORT });
  expect(resolveAdminListen({ PASEO_ADMIN_LISTEN: "localhost:7777" })).toEqual({
    host: DEFAULT_ADMIN_HOST,
    port: 7777,
  });
  expect(resolveAdminListen({ PASEO_ADMIN_LISTEN: "[::1]:7788" })).toEqual({
    host: "[::1]",
    port: 7788,
  });
  expect(formatAdminListen({ host: "127.0.0.1", port: 6769 })).toBe("127.0.0.1:6769");
  expect(resolveAdminUrl({ host: "0.0.0.0", port: 6769 })).toBe("http://127.0.0.1:6769/");
  expect(() => resolveAdminListen({ PASEO_ADMIN_LISTEN: "bad-value" })).toThrow(
    "Invalid PASEO_ADMIN_LISTEN value",
  );
  expect(() => resolveAdminListen({ PASEO_ADMIN_LISTEN: "127.0.0.1:0" })).toThrow(
    "Invalid admin port",
  );
});

test("admin server info writes a private status record and clears only the matching process", async () => {
  const home = await createTempDir("paseo-admin-control-status-");
  const info = {
    pid: 4242,
    listen: "127.0.0.1:6769",
    url: "http://127.0.0.1:6769/",
    startedAt: "2026-12-30T00:00:00.000Z",
  };

  await writeAdminServerInfo(home, info);
  expect(await readAdminServerInfo(home)).toEqual(info);
  expect(JSON.parse(await readFile(resolveAdminStatePath(home), "utf8"))).toEqual(info);

  await clearAdminServerInfo(home, 9999);
  expect(await readAdminServerInfo(home)).toEqual(info);
  await clearAdminServerInfo(home, info.pid);
  expect(await readAdminServerInfo(home)).toBeNull();
});

test("admin server status treats absent, malformed, and incomplete records as stopped", async () => {
  const home = await createTempDir("paseo-admin-control-invalid-");
  expect(await readAdminServerInfo(home)).toBeNull();
  const statePath = resolveAdminStatePath(home);
  await mkdir(path.dirname(statePath), { recursive: true });
  await writeFile(statePath, "not-json\n", "utf8");
  expect(await readAdminServerInfo(home)).toBeNull();
  await writeFile(statePath, JSON.stringify({ pid: 1, listen: "127.0.0.1:6769" }), "utf8");
  expect(await readAdminServerInfo(home)).toBeNull();
  await clearAdminServerInfo(home, 1);
  expect(await readAdminServerInfo(home)).toBeNull();
});

test("admin key validation rejects unsafe synthetic values and leaves no temporary status files", async () => {
  const home = await createTempDir("paseo-admin-control-key-");
  await expect(setAdminKey(home, "short")).rejects.toThrow("至少需要");
  await expect(setAdminKey(home, "valid\nkey")).rejects.toThrow("不能包含换行");
  await expect(setAdminKey(home, "valid\0key")).rejects.toThrow("不能包含换行");
  expect(await readAdminServerInfo(home)).toBeNull();
  const adminDir = path.join(home, "admin");
  await expect(readFile(path.join(adminDir, "server.json"), "utf8")).rejects.toMatchObject({
    code: "ENOENT",
  });
});
