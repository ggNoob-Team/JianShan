import { describe, expect, it } from "vitest";
import { mapCheckStatus } from "./check-status";

describe("mapCheckStatus", () => {
  it.each(["success", "failure", "pending", "skipped", "cancelled"])(
    "keeps the protocol status %s",
    (status) => {
      expect(mapCheckStatus(status)).toBe(status);
    },
  );

  it.each(["queued", "in_progress", "neutral", "", "SUCCESS"])(
    "maps unknown status %s to pending",
    (status) => {
      expect(mapCheckStatus(status)).toBe("pending");
    },
  );
});
