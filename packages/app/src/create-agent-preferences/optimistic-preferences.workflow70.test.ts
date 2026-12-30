import { describe, expect, it } from "vitest";
import { OptimisticFormPreferences } from "./optimistic-preferences";

describe("optimistic preference workflow", () => {
  it("replays functional updates over the committed value and pending patch", () => {
    const preferences = new OptimisticFormPreferences({ isolation: "local", provider: "codex" });
    const providerUpdate = preferences.begin({ provider: "claude" });
    const toggleIsolation = preferences.begin((current) => ({
      ...current,
      isolation: current.isolation === "local" ? "worktree" : "local",
    }));

    expect(preferences.current()).toEqual({ isolation: "worktree", provider: "claude" });

    preferences.commit(providerUpdate, { isolation: "local", provider: "claude" });
    expect(preferences.current()).toEqual({ isolation: "worktree", provider: "claude" });

    preferences.reject(toggleIsolation);
    expect(preferences.current()).toEqual({ isolation: "local", provider: "claude" });
  });

  it("does not let an external snapshot overwrite queued user intent", () => {
    const preferences = new OptimisticFormPreferences({ provider: "codex" });
    const pending = preferences.begin({ provider: "claude" });

    preferences.reconcile({ provider: "pi", isolation: "worktree" });
    expect(preferences.current()).toEqual({ provider: "claude" });

    preferences.reject(pending);
    expect(preferences.current()).toEqual({ provider: "codex" });

    preferences.reconcile({ provider: "pi", isolation: "worktree" });
    expect(preferences.current()).toEqual({ provider: "pi", isolation: "worktree" });
  });
});
