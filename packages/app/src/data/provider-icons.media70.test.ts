import { describe, expect, it } from "vitest";
import { providerSnapshotIcons, replaceProviderSnapshotIcons } from "./provider-icons";

describe("provider snapshot icon media behavior", () => {
  it("replaces one host's icon map while omitting entries without SVG content", () => {
    providerSnapshotIcons.setState(new Map(), true);
    replaceProviderSnapshotIcons("host-a", [
      { provider: "claude", iconSvg: "<svg>claude</svg>" },
      { provider: "codex", iconSvg: "" },
    ]);
    replaceProviderSnapshotIcons("host-b", [{ provider: "codex", iconSvg: "<svg>codex</svg>" }]);
    expect([...providerSnapshotIcons.getState().entries()]).toEqual([
      ["host-a", new Map([["claude", "<svg>claude</svg>"]])],
      ["host-b", new Map([["codex", "<svg>codex</svg>"]])],
    ]);
  });
});
