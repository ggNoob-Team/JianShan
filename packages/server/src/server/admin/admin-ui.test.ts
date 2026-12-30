// @vitest-environment jsdom

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

type FixtureValue = Record<string, unknown>;

interface TeamMember {
  id: string;
  name: string;
  seconds: number;
  sessions: number;
  projects: Array<{ label: string; seconds: number }>;
  accounts: Array<{ label: string; seconds: number }>;
  completedTurns: number;
  timeComponents: Array<{ key: string; label: string; seconds: number }>;
  sessionDistribution: Array<{ label: string; seconds: number }>;
  heatmap: Array<{ date: string; slots: number[] }>;
  virtual?: boolean;
}

interface TeamData {
  start: string;
  end: string;
  timeZone: string;
  generatedAt: string;
  members: TeamMember[];
  unassigned: TeamMember;
}

interface TeamRequest {
  start: string;
  end: string;
  timeZone: string;
}

interface TeamReferenceInstance {
  getRange: () => { start: string; end: string };
  reload: () => Promise<TeamData | null>;
}

interface TeamReference {
  create: (options: {
    load: (request: TeamRequest) => Promise<TeamData>;
    onError?: (error: unknown) => void;
  }) => TeamReferenceInstance;
}

declare global {
  interface Window {
    QianDaoLakeTeamReference: TeamReference;
  }
}

const originalFetch = globalThis.fetch;
const fixtureRoot = join(import.meta.dirname, "ui");

function readFixture(name: string): string {
  return readFileSync(join(fixtureRoot, name), "utf8");
}

function mountFixture(name: string): void {
  const parsed = new DOMParser().parseFromString(readFixture(name), "text/html");
  const root = document.documentElement;
  if (!root || !parsed.documentElement) throw new Error(`Unable to mount ${name}`);
  root.replaceWith(parsed.documentElement);
}

function element<T extends Element>(selector: string): T {
  const found = document.querySelector<T>(selector);
  if (!found) throw new Error(`Missing fixture element: ${selector}`);
  return found;
}

function domText(selector: string): string {
  return document.querySelector(selector)?.textContent ?? "";
}

function domEvidence(): string {
  const body = document.body;
  return [
    `DOM text: ${(body?.textContent ?? "").trim().slice(0, 2000)}`,
    `DOM HTML: ${(body?.innerHTML ?? "").slice(0, 4000)}`,
  ].join("\n");
}

async function waitForDom(label: string, predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for ${label}\n${domEvidence()}`);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
}

function jsonResponse(value: FixtureValue | TeamData, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function textResponse(value: string, status: number): Response {
  return new Response(value, { status, headers: { "Content-Type": "text/plain" } });
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function teamMember(
  id: string,
  name: string,
  seconds: number,
  sessions: number,
  virtual = false,
): TeamMember {
  return {
    id,
    name,
    seconds,
    sessions,
    projects: [{ label: "Paseo", seconds }],
    accounts: [{ label: "codex", seconds }],
    completedTurns: sessions,
    timeComponents: [
      { key: "input", label: "输入表达", seconds: Math.round(seconds / 4) },
      { key: "agent", label: "AI 运行/查看", seconds: Math.round(seconds / 2) },
      { key: "thinking", label: "思考/阅读", seconds: Math.round(seconds / 4) },
    ],
    sessionDistribution: [{ label: "主会话", seconds }],
    heatmap: [{ date: today(), slots: [0, 900, 0, 0] }],
    ...(virtual ? { virtual: true } : {}),
  };
}

function teamFixture(): TeamData {
  return {
    start: today(),
    end: today(),
    timeZone: "UTC",
    generatedAt: "2026-12-28T09:00:00.000Z",
    members: [teamMember("alice", "Alice", 3_600, 2), teamMember("bob", "Bob", 1_800, 1)],
    unassigned: teamMember("unassigned", "未分配", 0, 0, true),
  };
}

class FixtureTransport {
  readonly requests: Array<{ path: string; method: string; body: FixtureValue | null }> = [];
  readonly teamPublicRequests: TeamRequest[] = [];
  readonly settingsBodies: FixtureValue[] = [];
  readonly team = teamFixture();
  nextSettingsReloadError: string | null = null;
  nextSettingsSaveStatus: number | null = null;
  private pendingSettingsSave: Promise<Response> | null = null;
  private resolvePendingSettingsSave: ((response: Response) => void) | null = null;

  async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const url = new URL(String(input), "http://admin.test");
    const method = (init?.method ?? "GET").toUpperCase();
    const body: FixtureValue | null = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    this.requests.push({ path: url.pathname, method, body });
    return this.route(url.pathname, method, body);
  }

  private route(
    path: string,
    method: string,
    body: FixtureValue | null,
  ): Response | Promise<Response> {
    switch (`${method} ${path}`) {
      case "GET /api/session":
        return jsonResponse({ authenticated: true });
      case "GET /api/overview":
        return jsonResponse({
          daemon: {
            version: "0.14.8",
            pid: 4242,
            listen: "127.0.0.1:6767",
            nodePath: "/usr/bin/node",
            startedAt: "2026-12-28T08:00:00.000Z",
          },
          counts: { agents: 2, archivedAgents: 1, roles: 2, projects: 1, workspaces: 2 },
          roles: [{ name: "Alice" }, { name: "Bob" }],
        });
      case "GET /api/roles":
        return jsonResponse({
          roles: [
            { id: "role-alice", name: "Alice", role: "admin", sessions: 2, questions: 3 },
            { id: "role-bob", name: "Bob", role: "member", sessions: 1, questions: 1 },
          ],
        });
      case "GET /api/agents":
        return jsonResponse({
          roles: [
            { id: "role-alice", name: "Alice" },
            { id: "role-bob", name: "Bob" },
          ],
          agents: [
            {
              id: "agent-1",
              title: "Release checklist",
              projectName: "Paseo",
              ownerName: "Alice",
              provider: "codex",
              model: "gpt-5",
              status: "running",
              updatedAt: "2026-12-28T08:30:00.000Z",
            },
            {
              id: "agent-2",
              title: "Docs review",
              projectName: "Paseo",
              ownerName: "Bob",
              provider: "claude",
              model: null,
              status: "done",
              updatedAt: "2026-12-28T08:20:00.000Z",
            },
          ],
        });
      case "GET /api/settings":
      case "PUT /api/settings":
      case "POST /api/settings/reload":
        return this.settingsRoute(method, body);
      case "GET /api/team/public":
        return jsonResponse(this.team);
      case "GET /api/team":
        return jsonResponse(this.team);
      default:
        return textResponse(`No fixture route for ${method} ${path}`, 404);
    }
  }

  private settingsRoute(method: string, body: FixtureValue | null): Response | Promise<Response> {
    if (method === "GET") {
      const config = this.defaultConfig();
      return jsonResponse({ config, runtimeConfig: config });
    }
    if (method === "POST") {
      return jsonResponse({
        ok: true,
        runtimeConfig: this.settingsResponse().runtimeConfig,
        reload: { appliedPaths: ["daemon.listen"], restartRequiredPaths: [] },
      });
    }
    if (body) this.settingsBodies.push(body);
    if (this.pendingSettingsSave) return this.pendingSettingsSave;
    if (this.nextSettingsSaveStatus !== null) {
      const status = this.nextSettingsSaveStatus;
      this.nextSettingsSaveStatus = null;
      return textResponse("settings fixture failed", status);
    }
    const reloadError = this.nextSettingsReloadError;
    this.nextSettingsReloadError = null;
    const config = body?.config ?? this.defaultConfig();
    return jsonResponse({
      ok: true,
      config,
      runtimeConfig: config,
      reload: reloadError ? null : { appliedPaths: ["daemon.listen"], restartRequiredPaths: [] },
      reloadError: reloadError ?? null,
    });
  }

  deferNextSettingsSave(): { resolve: () => void } {
    let resolve: (response: Response) => void = () => undefined;
    this.pendingSettingsSave = new Promise<Response>((promiseResolve) => {
      resolve = promiseResolve;
    });
    this.resolvePendingSettingsSave = resolve;
    return {
      resolve: () => {
        this.resolvePendingSettingsSave?.(jsonResponse(this.settingsResponse()));
        this.resolvePendingSettingsSave = null;
        this.pendingSettingsSave = null;
      },
    };
  }

  reset(): void {
    this.requests.length = 0;
    this.teamPublicRequests.length = 0;
    this.settingsBodies.length = 0;
    this.nextSettingsReloadError = null;
    this.nextSettingsSaveStatus = null;
    this.pendingSettingsSave = null;
    this.resolvePendingSettingsSave = null;
  }

  settingsResponse(config: unknown = this.defaultConfig()): FixtureValue {
    return {
      ok: true,
      config,
      runtimeConfig: config,
      reload: { appliedPaths: ["daemon.listen"], restartRequiredPaths: [] },
    };
  }

  defaultConfig(): FixtureValue {
    return {
      daemon: {
        listen: "127.0.0.1:6767",
        cors: { allowedOrigins: ["https://paseo.example"] },
        hostnames: true,
      },
      app: { baseUrl: "https://paseo.example" },
    };
  }
}

const transport = new FixtureTransport();
const importAdminModule = (entry: string): Promise<unknown> => import(entry);

async function startAppFixture(): Promise<void> {
  mountFixture("index.html");
  document.dispatchEvent(new Event("DOMContentLoaded"));
  await waitForDom(
    "authenticated app shell",
    () => document.querySelector<HTMLElement>("#app-shell")?.hidden === false,
  );
  element<HTMLButtonElement>('[data-view="overview"]').click();
  await waitForDom("overview daemon status", () => domText("#daemon-pill") === "Daemon 0.14.8");
}

function startPublicTeamFixture(): TeamReferenceInstance {
  mountFixture("team.html");
  return window.QianDaoLakeTeamReference.create({
    load: async (request) => {
      transport.teamPublicRequests.push(request);
      return transport.team;
    },
  });
}

describe("admin console frontend", () => {
  beforeAll(async () => {
    globalThis.fetch = transport.fetch.bind(transport);
    await importAdminModule("./ui/team-reference.js");
    await importAdminModule("./ui/app.js");
  });

  beforeEach(() => {
    transport.reset();
  });

  afterAll(() => {
    globalThis.fetch = originalFetch;
  });

  it("renders the authenticated overview from the HTML fixture and transport data", async () => {
    await startAppFixture();

    expect(element<HTMLElement>("#app-shell").hidden).toBe(false);
    expect(element<HTMLElement>("#login-view").hidden).toBe(true);
    expect(element<HTMLElement>("#daemon-pill").textContent).toBe("Daemon 0.14.8");
    expect(element<HTMLElement>("#overview-cards").textContent).toContain("活动会话");
    expect(element<HTMLElement>("#overview-roles").textContent).toContain("Alice");
  });

  it("loads the roles view and renders role controls from the fixture response", async () => {
    await startAppFixture();
    element<HTMLButtonElement>('[data-view="roles"]').click();
    await waitForDom("roles count", () => domText("#role-count") === "2 个角色");

    expect(element<HTMLElement>("#roles-list").querySelectorAll(".role-row")).toHaveLength(2);
    expect(element<HTMLSelectElement>("[data-role-value]").value).toBe("admin");
  });

  it("keeps the settings status pending until the save transport resolves", async () => {
    await startAppFixture();
    element<HTMLButtonElement>('[data-view="settings"]').click();
    await waitForDom("settings form load", () => {
      const input = document.querySelector<HTMLInputElement>('[data-config-path="daemon.listen"]');
      return input !== null && input.value !== "";
    });
    const input = element<HTMLInputElement>('[data-config-path="daemon.listen"]');
    input.value = "127.0.0.1:6770";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const pending = transport.deferNextSettingsSave();

    element<HTMLFormElement>("#daemon-settings-form").requestSubmit();
    expect(element<HTMLElement>("#daemon-settings-status").textContent).toBe("正在保存…");

    pending.resolve();
    await waitForDom(
      "settings save success",
      () => domText("#daemon-settings-status") === "已保存并立即生效",
    );
    expect(transport.settingsBodies.at(-1)?.config).toEqual(
      expect.objectContaining({ daemon: expect.objectContaining({ listen: "127.0.0.1:6770" }) }),
    );
  });

  it("keeps a hot-reload failure actionable and clears it after retry succeeds", async () => {
    await startAppFixture();
    element<HTMLButtonElement>('[data-view="settings"]').click();
    await waitForDom("settings form load", () => {
      const input = document.querySelector<HTMLInputElement>('[data-config-path="daemon.listen"]');
      return input !== null && input.value !== "";
    });
    const input = element<HTMLInputElement>('[data-config-path="daemon.listen"]');
    input.value = "127.0.0.1:6771";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    transport.nextSettingsReloadError = "daemon reload failed";

    element<HTMLFormElement>("#daemon-settings-form").requestSubmit();
    await waitForDom(
      "settings reload retry button",
      () => document.querySelector<HTMLButtonElement>("#retry-common-reload")?.hidden === false,
    );
    expect(element<HTMLElement>("#daemon-settings-status").textContent).toContain("热重载失败");

    element<HTMLButtonElement>("#retry-common-reload").click();
    await waitForDom(
      "settings reload success",
      () => domText("#daemon-settings-status") === "配置已重新应用",
    );
    expect(element<HTMLButtonElement>("#retry-common-reload").hidden).toBe(true);
  });

  it("surfaces a settings save failure in the rendered global error region", async () => {
    await startAppFixture();
    element<HTMLButtonElement>('[data-view="settings"]').click();
    await waitForDom("settings form load", () => {
      const input = document.querySelector<HTMLInputElement>('[data-config-path="daemon.listen"]');
      return input !== null && input.value !== "";
    });
    const input = element<HTMLInputElement>('[data-config-path="daemon.listen"]');
    input.value = "127.0.0.1:6772";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    transport.nextSettingsSaveStatus = 500;

    element<HTMLFormElement>("#daemon-settings-form").requestSubmit();
    await waitForDom(
      "settings global error",
      () => document.querySelector<HTMLElement>("#global-error")?.hidden === false,
    );
    expect(element<HTMLElement>("#global-error").textContent).toContain("settings fixture failed");
  });

  it("renders public team members and selects a member without a daemon or network", async () => {
    const instance = startPublicTeamFixture();
    await instance.reload();
    element<HTMLButtonElement>('[data-team-member="alice"]').click();

    expect(element<HTMLElement>("#team-gate").hidden).toBe(true);
    expect(element<HTMLElement>("#team-dashboard").hidden).toBe(false);
    expect(element<HTMLElement>("#team-member-count").textContent).toBe("2 人团队 · 1 项自动统计");
    expect(element<HTMLElement>("#team-total-time").textContent).toBe("1 小时");

    element<HTMLButtonElement>('[data-team-member="bob"]').click();
    expect(element<HTMLElement>("#team-total-time").textContent).toBe("30 分钟");
    expect(
      element<HTMLButtonElement>('[data-team-member="bob"]').getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("opens the public team calendar and reloads the selected quick range", async () => {
    const instance = startPublicTeamFixture();
    await instance.reload();
    element<HTMLButtonElement>("#personal-range-trigger").click();
    expect(element<HTMLElement>("#personal-range-popover").hidden).toBe(false);

    element<HTMLButtonElement>('[data-personal-quick-days="2"]').click();
    await waitForDom("public team quick range", () =>
      domText("#personal-range-value").includes("2 天"),
    );
    const lastRequest = transport.teamPublicRequests.at(-1);
    expect(lastRequest).toEqual({
      start: expect.any(String),
      end: expect.any(String),
      timeZone: expect.any(String),
    });
    expect(instance.getRange().start).not.toBe(instance.getRange().end);
  });

  it("moves the public calendar to the previous month and keeps future navigation disabled", async () => {
    const instance = startPublicTeamFixture();
    await instance.reload();
    element<HTMLButtonElement>("#personal-range-trigger").click();
    const currentMonth = element<HTMLElement>("#personal-calendar-month").textContent;
    const next = element<HTMLButtonElement>('[data-personal-calendar-shift="1"]');
    expect(next.disabled).toBe(true);

    element<HTMLButtonElement>('[data-personal-calendar-shift="-1"]').click();
    expect(element<HTMLElement>("#personal-calendar-month").textContent).not.toBe(currentMonth);
  });

  it("keeps the public team gate visible with a user-facing error when the fixture transport fails", async () => {
    mountFixture("team.html");
    const instance = window.QianDaoLakeTeamReference.create({
      load: async () => {
        throw new Error("fixture unavailable");
      },
    });
    await instance.reload();

    expect(element<HTMLElement>("#team-gate").hidden).toBe(false);
    expect(element<HTMLElement>("#team-gate").textContent).toContain("fixture unavailable");
    expect(element<HTMLElement>("#team-dashboard").hidden).toBe(true);
  });
});
