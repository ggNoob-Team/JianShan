import { describe, expect, it } from "vitest";
import { parseOmpHtmlForm } from "./html-form.js";

describe("OMP HTML form public parser", () => {
  it("extracts labeled text fields, textarea values, defaults, placeholders, and trailing notes", () => {
    expect(
      parseOmpHtmlForm(`
        <form>
          <h2>Deploy service</h2>
          <label>Branch <input name="branch" value="main" placeholder="git branch" required></label>
          <label>Notes <textarea name="notes">keep this note</textarea></label>
          <p>Review the deployment before continuing.</p>
        </form>
      `),
    ).toEqual({
      fields: [
        {
          kind: "text",
          name: "branch",
          prompt: "Deploy service\n\nBranch",
          value: "main",
          placeholder: "git branch",
          required: true,
        },
        {
          kind: "text",
          name: "notes",
          prompt: "Notes",
          value: "keep this note",
          placeholder: "",
          required: false,
        },
      ],
      notes: "Review the deployment before continuing.",
    });
  });

  it("groups radio and checkbox controls, preserves disabled/checked options, and derives required state", () => {
    const form = parseOmpHtmlForm(`
      <form>
        <p>Choose a region</p>
        <label><input type="radio" name="region" value="us" checked>United States</label>
        <label><input type="radio" name="region" value="eu" disabled>Europe</label>
        <p>Features</p>
        <label><input type="checkbox" name="feature" value="logs" required checked>Logs</label>
        <label><input type="checkbox" name="feature" value="metrics">Metrics</label>
      </form>
    `);

    expect(form.fields).toEqual([
      {
        kind: "choice",
        name: "region",
        control: "radio",
        multi: false,
        other: true,
        prompt: "Choose a region",
        required: false,
        options: [
          { value: "us", label: "United States", checked: true, disabled: false },
          { value: "eu", label: "Europe", checked: false, disabled: true },
        ],
      },
      {
        kind: "choice",
        name: "feature",
        control: "checkbox",
        multi: true,
        other: true,
        prompt: "Features",
        required: true,
        options: [
          { value: "logs", label: "Logs", checked: true, disabled: false },
          { value: "metrics", label: "Metrics", checked: false, disabled: false },
        ],
      },
    ]);
  });

  it("normalizes single-select defaults, explicit values, multiple selects, labels, and ignored inputs", () => {
    expect(
      parseOmpHtmlForm(`
        <form>
          <label for="role">Role</label>
          <select id="role" name="role">
            <option value="admin">Admin</option><option>Viewer</option><option disabled>Blocked</option>
          </select>
          <label>Tools <select name="tools" multiple><option value="git" selected>Git</option><option>Node</option></select></label>
          <input type="hidden" name="secret" value="no">
          <input type="submit" value="Send">
          <input name="aria" aria-label="Accessible label" title="Title">
        </form>
      `),
    ).toEqual({
      fields: [
        {
          kind: "choice",
          name: "role",
          control: "select",
          multi: false,
          other: false,
          prompt: "Role",
          required: false,
          options: [
            { value: "admin", label: "Admin", checked: true, disabled: false },
            { value: "Viewer", label: "Viewer", checked: false, disabled: false },
            { value: "Blocked", label: "Blocked", checked: false, disabled: true },
          ],
        },
        {
          kind: "choice",
          name: "tools",
          control: "select",
          multi: true,
          other: false,
          prompt: "Tools",
          required: false,
          options: [
            { value: "git", label: "Git", checked: true, disabled: false },
            { value: "Node", label: "Node", checked: false, disabled: false },
          ],
        },
        {
          kind: "text",
          name: "aria",
          prompt: "Accessible label",
          value: "",
          placeholder: "",
          required: false,
        },
      ],
      notes: "",
    });
  });

  it("keeps content outside the form out of fields while retaining readable notes and malformed nesting", () => {
    expect(
      parseOmpHtmlForm(`
        <p>outside</p>
        <form><p>Pick <strong>one</strong></p><label><input type="radio" name="pick" value="a">A<label><input type="radio" name="pick" value="b">B</form>
        <p>also outside</p>
      `),
    ).toMatchObject({
      fields: [
        {
          kind: "choice",
          name: "pick",
          options: [
            { value: "a", label: "A" },
            { value: "b", label: "B also outside" },
          ],
          prompt: "Pick one",
        },
      ],
      notes: "",
    });
  });
});
