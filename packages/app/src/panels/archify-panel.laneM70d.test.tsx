import { describe, expect, it } from "vitest";
import type { ArchifyArtifactSummary } from "@getpaseo/protocol/messages";
import {
  buildArchifyFocusScript,
  buildArchifySearchEntries,
  filterArchifySearchEntries,
  latestArchifyArtifactByType,
  resolveArchifyAgentConfig,
  resolveArchifyArtifactTabLabel,
  type ArchifySearchEntry,
} from "@/archify/model";

function artifact(overrides: Partial<ArchifyArtifactSummary> = {}): ArchifyArtifactSummary {
  return {
    id: "artifact-1",
    type: "architecture",
    title: "Architecture",
    createdAt: "2026-12-28T08:00:00.000Z",
    updatedAt: "2026-12-28T08:00:00.000Z",
    specBytes: 10,
    artifactBytes: 20,
    generatorAgentId: "agent-1",
    request: null,
    scope: null,
    ...overrides,
  };
}

describe("archify panel model user flows", () => {
  it("chooses a ready preferred provider and falls back to its default model", () => {
    const config = resolveArchifyAgentConfig({
      entries: [
        {
          provider: "offline",
          status: "ready",
          enabled: false,
          models: [{ provider: "offline", id: "disabled-model", label: "Disabled" }],
          modes: [],
        },
        {
          provider: "codex",
          status: "ready",
          enabled: true,
          models: [
            { provider: "codex", id: "small", label: "Small" },
            { provider: "codex", id: "large", label: "Large", isDefault: true },
          ],
          modes: [],
        },
        {
          provider: "claude",
          status: "unavailable",
          enabled: true,
          models: [{ provider: "claude", id: "claude-model", label: "Claude" }],
          modes: [],
        },
      ],
      preferences: {
        provider: "codex",
        providerPreferences: { codex: { model: "missing-model" } },
      },
    });

    expect(config).toEqual({ provider: "codex", model: "large", modeId: "full-access" });
  });

  it("returns no generation config when no enabled ready provider has models", () => {
    expect(
      resolveArchifyAgentConfig({
        entries: [
          {
            provider: "codex",
            status: "ready",
            enabled: true,
            models: [],
            modes: [],
          },
          {
            provider: "claude",
            status: "error",
            enabled: true,
            models: [{ provider: "claude", id: "model", label: "Model" }],
            modes: [],
          },
        ],
        preferences: {},
      }),
    ).toBeNull();
  });

  it("keeps only the newest artifact for each diagram type", () => {
    const older = artifact({ id: "old", createdAt: "2026-12-28T08:00:00.000Z" });
    const newer = artifact({ id: "new", createdAt: "2026-12-28T09:00:00.000Z" });
    const sequence = artifact({ id: "sequence", type: "sequence", title: "Calls" });

    const latest = latestArchifyArtifactByType([newer, older, sequence]);

    expect([...latest.entries()].map(([type, item]) => [type, item.id])).toEqual([
      ["architecture", "new"],
      ["sequence", "sequence"],
    ]);
  });

  it("builds and filters lifecycle search entries while skipping malformed records", () => {
    const entries = buildArchifySearchEntries({
      diagram_type: "lifecycle",
      states: [
        { id: "draft", label: "Draft", role: "initial" },
        { id: "done", name: "Done", note: "terminal" },
        { label: "missing id" },
        null,
      ],
      transitions: [
        { from: "draft", to: "done", label: "publish", type: "state change" },
        { label: "ignored" },
      ],
    });

    expect(entries).toEqual([
      {
        key: "node:draft",
        kind: "node",
        label: "Draft",
        detail: "initial",
        nodeIds: ["draft"],
      },
      {
        key: "node:done",
        kind: "node",
        label: "Done",
        detail: "terminal",
        nodeIds: ["done"],
      },
      {
        key: "relationship:draft->done",
        kind: "relationship",
        label: "publish",
        detail: "draft · done · state change",
        nodeIds: ["draft", "done"],
      },
    ]);
    expect(filterArchifySearchEntries(entries, "done terminal").map((entry) => entry.key)).toEqual([
      "node:done",
    ]);
    expect(filterArchifySearchEntries(entries, "")).toEqual([]);
  });

  it("limits search results deterministically and focuses all selected nodes", () => {
    const entries: ArchifySearchEntry[] = Array.from({ length: 3 }, (_, index) => ({
      key: `node:${index}`,
      kind: "node",
      label: `Node ${index}`,
      detail: "component",
      nodeIds: [`node-${index}`],
    }));

    expect(filterArchifySearchEntries(entries, "node", 2)).toHaveLength(2);
    expect(
      buildArchifyFocusScript({
        key: "relationship:a->b",
        kind: "relationship",
        label: "connects",
        detail: "a · b",
        nodeIds: ["a", "b"],
      }),
    ).toContain('Archify.focus.setMany(["a","b"]');
  });

  it("uses a numbered tab label for blank and generic artifact titles", () => {
    expect(
      resolveArchifyArtifactTabLabel({
        artifact: artifact({ title: "  architecture  " }),
        typeLabel: "Architecture",
        ordinal: 3,
      }),
    ).toBe("Architecture 3");
    expect(
      resolveArchifyArtifactTabLabel({
        artifact: artifact({ title: "Customer journey" }),
        typeLabel: "Architecture",
        ordinal: 1,
      }),
    ).toBe("Customer journey");
  });
});
