import { expect, test } from "vitest";
import { HostTransportBudget } from "./buffering.js";
import { resolveSshFailureDetail } from "./ssh-tunnel.js";

test("tracks reserved host bytes and makes each release idempotent", () => {
  const budget = new HostTransportBudget(10);
  const release = budget.reserve(6);

  expect(budget.bufferedBytes).toBe(6);
  expect(() => budget.assertCapacity(5)).toThrowError("Connected host buffer limit reached");
  release();
  release();
  expect(budget.bufferedBytes).toBe(0);
  expect(() => budget.reserve(10)).not.toThrow();
});

test("rejects a reservation that exceeds the remaining host buffer", () => {
  const budget = new HostTransportBudget(4);

  expect(() => budget.reserve(5)).toThrowError("Connected host buffer limit reached");
  expect(budget.bufferedBytes).toBe(0);
});

test("prefers a captured SSH failure over stderr and trims fallback stderr", () => {
  expect(resolveSshFailureDetail("ssh exited with code 255", "earlier stderr")).toBe(
    "ssh exited with code 255",
  );
  expect(resolveSshFailureDetail(null, "  Permission denied.\n")).toBe("Permission denied.");
  expect(resolveSshFailureDetail(null, "\n")).toBeNull();
});
