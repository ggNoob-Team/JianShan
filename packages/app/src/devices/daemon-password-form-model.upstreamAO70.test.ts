import { describe, expect, test } from "vitest";
import { openDaemonPasswordForm } from "./daemon-password-form-model";

describe("daemon password form model upstream AO70", () => {
  test("validates the form and clears field errors when corrected", () => {
    const form = openDaemonPasswordForm({ mode: "set", isLocalCredential: true });

    form.setNewPassword("short");
    form.setConfirmPassword("different-synthetic-value");

    expect(form.beginSubmit()).toEqual({ valid: false });
    expect(form.getState().fieldErrors).toEqual({
      currentPassword: null,
      newPassword: "too_short",
      confirmPassword: null,
    });

    form.setNewPassword("synthetic-password-123");
    expect(form.getState().fieldErrors).toEqual({
      currentPassword: null,
      newPassword: null,
      confirmPassword: null,
    });

    expect(form.beginSubmit()).toEqual({ valid: false });
    expect(form.getState().fieldErrors).toEqual({
      currentPassword: null,
      newPassword: null,
      confirmPassword: "mismatch",
    });

    form.setConfirmPassword("synthetic-password-123");
    expect(form.beginSubmit()).toEqual({
      valid: true,
      payload: { password: "synthetic-password-123" },
    });
  });

  test("marks a valid save as submitting and rejects duplicate submissions while disabled", () => {
    const form = openDaemonPasswordForm({ mode: "set", isLocalCredential: true });
    form.setNewPassword("synthetic-password-123");
    form.setConfirmPassword("synthetic-password-123");

    expect(form.beginSubmit()).toEqual({
      valid: true,
      payload: { password: "synthetic-password-123" },
    });
    expect(form.getState().submitting).toBe(true);

    expect(form.beginSubmit()).toEqual({ valid: false });
    expect(form.getState().submitting).toBe(true);
  });

  test("keeps a save failure visible, resets it on edit, and permits retry after failure", () => {
    const form = openDaemonPasswordForm({ mode: "set", isLocalCredential: true });
    form.setNewPassword("synthetic-password-123");
    form.setConfirmPassword("synthetic-password-123");
    expect(form.beginSubmit()).toEqual({
      valid: true,
      payload: { password: "synthetic-password-123" },
    });

    form.finishSubmitError({ message: "Synthetic save failure" });
    expect(form.getState().submitting).toBe(false);
    expect(form.getState().submitError).toBe("Synthetic save failure");

    form.setNewPassword("synthetic-password-retry");
    expect(form.getState().submitError).toBeNull();
    form.setConfirmPassword("synthetic-password-retry");

    expect(form.beginSubmit()).toEqual({
      valid: true,
      payload: { password: "synthetic-password-retry" },
    });
    expect(form.getState().submitting).toBe(true);

    form.finishSubmitSuccess();
    expect(form.getState().submitting).toBe(false);
    expect(form.getState().submitError).toBeNull();
    expect(form.getState().fieldErrors).toEqual({
      currentPassword: null,
      newPassword: null,
      confirmPassword: null,
    });
  });
});
