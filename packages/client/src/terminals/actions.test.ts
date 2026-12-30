import type { DaemonClient } from "../daemon-client.js";
import { expect, test } from "vitest";
import { createTerminalActions, type PaseoTerminal } from "./index.js";

const terminal = (id: string, cwd = "/repo"): PaseoTerminal => ({
  id,
  workspaceId: "workspace-1",
  cwd,
  name: id,
});

function driver() {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  let listed = [terminal("terminal-1")];
  let killSuccess = true;
  const client: Pick<
    DaemonClient,
    | "ensureConnected"
    | "getLastServerInfoMessage"
    | "createTerminal"
    | "listTerminals"
    | "sendTerminalInput"
    | "captureTerminal"
    | "killTerminal"
  > = {
    ensureConnected: () => {
      calls.push({ method: "ensureConnected", args: [] });
    },
    getLastServerInfoMessage: () => ({
      status: "server_info",
      serverId: "host-1",
      hostname: null,
      version: null,
      features: { workspaceTerminals: true },
    }),
    createTerminal: async (cwd, name, requestId, options) => {
      calls.push({ method: "createTerminal", args: [cwd, name, requestId, options] });
      return { terminal: terminal("created", cwd), error: null, requestId: "create-1" };
    },
    listTerminals: async (cwd, requestId, options) => {
      calls.push({ method: "listTerminals", args: [cwd, requestId, options] });
      return { terminals: listed, requestId: "list-1" };
    },
    sendTerminalInput: (id, input) => {
      calls.push({ method: "sendTerminalInput", args: [id, input] });
    },
    captureTerminal: async (id, options, requestId) => {
      calls.push({ method: "captureTerminal", args: [id, options, requestId] });
      return {
        terminalId: id,
        lines: ["captured"],
        totalLines: 1,
        requestId: "capture-1",
      };
    },
    killTerminal: async (terminalId, requestId) => {
      calls.push({ method: "killTerminal", args: [terminalId, requestId] });
      return { terminalId, success: killSuccess, requestId: "kill-1" };
    },
  };
  return {
    client,
    calls,
    setListed: (value: PaseoTerminal[]) => (listed = value),
    setKillSuccess: (value: boolean) => (killSuccess = value),
  };
}

test("creates a terminal in the resolved workspace directory and exposes its current snapshot", async () => {
  const d = driver();
  const resolveWorkspaceDirectory = async (workspaceId: string) => `/workspaces/${workspaceId}`;
  const actions = createTerminalActions(d.client, resolveWorkspaceDirectory);

  const handle = await actions.create({
    workspaceId: "workspace-1",
    name: "shell",
    command: "bash",
  });

  expect(handle.id).toBe("created");
  expect(handle.current()).toEqual(terminal("created", "/workspaces/workspace-1"));
  expect(d.calls.find((call) => call.method === "createTerminal")).toEqual({
    method: "createTerminal",
    args: [
      "/workspaces/workspace-1",
      "shell",
      undefined,
      { command: "bash", workspaceId: "workspace-1" },
    ],
  });
});

test("lists, writes literal and translated key input, captures, refreshes, and kills a terminal", async () => {
  const d = driver();
  const actions = createTerminalActions(d.client, async () => "/unused");
  const handle = actions.ref(terminal("terminal-1"));

  expect(await actions.list({ cwd: "/repo", requestId: "list-request" })).toEqual({
    entries: [terminal("terminal-1")],
    requestId: "list-1",
  });
  expect(handle.write("hello")).toBe(5);
  expect(handle.sendKeys(["A", "Enter", "Tab", "C-c"])).toBe(4);
  expect(
    await handle.capture({ start: 2, end: 4, stripAnsi: true, requestId: "capture-request" }),
  ).toEqual({
    terminalId: "terminal-1",
    lines: ["captured"],
    totalLines: 1,
    requestId: "capture-1",
  });

  d.setListed([terminal("other"), terminal("terminal-1", "/new-cwd")]);
  expect(await handle.refresh({ requestId: "refresh-request" })).toEqual(
    terminal("terminal-1", "/new-cwd"),
  );
  expect(handle.current()).toEqual(terminal("terminal-1", "/new-cwd"));
  await handle.kill("kill-request");
  expect(handle.current()).toBeNull();

  expect(d.calls.filter((call) => call.method === "sendTerminalInput")).toEqual([
    { method: "sendTerminalInput", args: ["terminal-1", { type: "input", data: "hello" }] },
    { method: "sendTerminalInput", args: ["terminal-1", { type: "input", data: "A\r\t\u0003" }] },
  ]);
  expect(d.calls.find((call) => call.method === "captureTerminal")).toEqual({
    method: "captureTerminal",
    args: ["terminal-1", { start: 2, end: 4, stripAnsi: true }, "capture-request"],
  });
});

test("reports daemon creation and kill failures as actionable errors", async () => {
  const d = driver();
  const actions = createTerminalActions(d.client, async () => "/repo");
  d.client.createTerminal = async () => ({
    terminal: null,
    error: "shell unavailable",
    requestId: "create-2",
  });

  await expect(actions.create({ workspaceId: "workspace-1" })).rejects.toThrow("shell unavailable");
  await expect(actions.create({ workspaceId: "" })).rejects.toThrow("workspaceId is required");

  const handle = actions.ref("terminal-1");
  d.setKillSuccess(false);
  await expect(handle.kill()).rejects.toThrow("Failed to kill terminal terminal-1");
  expect(handle.current()).toBeNull();
});
