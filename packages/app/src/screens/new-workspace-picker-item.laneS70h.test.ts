import { describe, expect, it } from "vitest";
import type { ForgeSearchItem } from "@getpaseo/protocol/messages";
import {
  buildPickerOptionData,
  pickerItemToCheckoutRequest,
  type BranchPickerDetail,
  type PickerItem,
} from "./new-workspace-picker-item";

const syncedMain: BranchPickerDetail = {
  name: "main",
  committerDate: 10,
  hasLocal: true,
  hasRemote: true,
  localAhead: 0,
  localBehind: 0,
};

const changeRequest: ForgeSearchItem = {
  kind: "change_request",
  number: 18,
  title: "Import the session branch",
  url: "https://example.test/pulls/18",
  state: "open",
  body: "Session branch details",
  labels: [],
  baseRefName: "main",
  headRefName: null,
};

describe("new-workspace picker recovery workflow", () => {
  it("inserts a stale local base ref and disambiguates it from the visible main branch", () => {
    const staleBase: PickerItem = {
      kind: "branch",
      name: "main",
      refName: "refs/heads/main",
      accessibilityLabel: "main, local branch",
    };

    const data = buildPickerOptionData({
      branchDetails: [syncedMain],
      prItems: [],
      baseItem: staleBase,
    });

    expect(data.selectedOptionId).toBe("branch:refs/heads/main");
    expect(data.options).toEqual([
      { id: "branch:refs/heads/main", label: "main (local)" },
      { id: "branch:refs/remotes/origin/main", label: "main" },
    ]);
    expect(data.itemById.get(data.selectedOptionId)).toEqual({
      kind: "branch",
      name: "main (local)",
      refName: "refs/heads/main",
      accessibilityLabel: "main (local), local branch",
    });
  });

  it("keeps a stale change request selectable even when the search response has no head ref", () => {
    const baseItem: PickerItem = { kind: "github-pr", item: changeRequest };
    const data = buildPickerOptionData({ branchDetails: [], prItems: [], baseItem });
    const selected = data.itemById.get(data.selectedOptionId) ?? null;

    expect(data.options).toEqual([
      {
        id: "github-pr:18",
        label: "#18 Import the session branch",
        searchText: "Session branch details",
      },
    ]);
    expect(pickerItemToCheckoutRequest(selected)).toEqual({
      action: "checkout",
      checkoutSource: { kind: "change_request", forge: "github", number: 18 },
      githubPrNumber: 18,
    });
  });

  it("drops search results without a checkout head while retaining a valid branch choice", () => {
    const data = buildPickerOptionData({
      branchDetails: [syncedMain],
      prItems: [changeRequest],
      baseItem: null,
    });

    expect(data.options).toEqual([{ id: "branch:refs/remotes/origin/main", label: "main" }]);
    expect(data.itemById.has("github-pr:18")).toBe(false);
  });
});
