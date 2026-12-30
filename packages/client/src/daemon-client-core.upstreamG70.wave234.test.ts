import { expect, test } from "vitest";
import {
  createHelloRejectedError,
  DaemonAuthenticationError,
  DaemonHelloRejectedError,
  getDaemonAuthFailureReason,
  getDaemonHelloRejection,
  normalizeHelloRejection,
} from "./daemon-client-core.js";

test("normalizes Unicode code points, controls, bidi marks, accepts, and message limits", () => {
  const normalized = normalizeHelloRejection({
    reason: `\u001b[31m${"🚧".repeat(80)}\u001b[0m`,
    accepts: [" password ", "password", "", "\u202e invite", "token"],
    message: `Line 1\n\t\u001b[31m${"🙂".repeat(250)}\u001b[0m`,
  });
  expect(normalized.reason).toBe("🚧".repeat(64));
  expect(normalized.accepts).toEqual(["password", "invite", "token"]);
  expect(normalized.message).toBe(`Line 1 ${"🙂".repeat(192)}…`);
});

test("normalizes blank reasons and suppresses accepts for incompatible protocols", () => {
  expect(normalizeHelloRejection({ reason: "\u200b\u202e\n\t", accepts: ["password"] })).toEqual({
    reason: "connection_refused",
    accepts: ["password"],
  });
  expect(
    normalizeHelloRejection({ reason: "incompatible_protocol", accepts: ["password", "invite"] }),
  ).toEqual({ reason: "incompatible_protocol", accepts: [] });
});

test("creates typed authentication and generic rejection errors with preserved metadata", () => {
  const authRejection = normalizeHelloRejection({
    reason: "incorrect_password",
    accepts: ["password"],
    message: "Try again",
  });
  const authError = createHelloRejectedError(authRejection);
  expect(authError).toBeInstanceOf(DaemonAuthenticationError);
  expect(authError).toBeInstanceOf(DaemonHelloRejectedError);
  expect(getDaemonAuthFailureReason(authError)).toBe("incorrect_password");
  expect(getDaemonHelloRejection(authError)).toEqual(authRejection);
  expect(authError.message).toBe("Incorrect password");

  const generic = createHelloRejectedError({ reason: "maintenance", accepts: ["invite"] });
  expect(generic).toBeInstanceOf(DaemonHelloRejectedError);
  expect(generic).not.toBeInstanceOf(DaemonAuthenticationError);
  expect(getDaemonAuthFailureReason(generic)).toBeNull();
  expect(getDaemonHelloRejection(generic)).toEqual({ reason: "maintenance", accepts: ["invite"] });
  expect(generic.message).toBe("Connection refused (maintenance)");
});

test("extracts only daemon hello rejection errors from arbitrary failures", () => {
  const rejection = normalizeHelloRejection({ reason: "password_required", accepts: ["password"] });
  const error = createHelloRejectedError(rejection);
  expect(getDaemonHelloRejection(error)).toEqual(rejection);
  expect(getDaemonHelloRejection(new Error("ordinary transport failure"))).toBeNull();
  expect(getDaemonHelloRejection({ rejection })).toBeNull();
});
