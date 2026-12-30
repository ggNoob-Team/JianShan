import type { OutputOptions, SingleResult } from "../../output/index.js";
import { describe, expect, it } from "vitest";
import { createProviderCommand } from "./index.js";
import { providerDiagnosticSchema, type ProviderDiagnosticResult } from "./diagnostic.js";
import { providerLsSchema } from "./ls.js";
import { providerModelsSchema, type ModelListItem } from "./models.js";

const tableOptions: OutputOptions = {
  format: "table",
  quiet: false,
  noHeaders: false,
  noColor: true,
};

describe("createProviderCommand", () => {
  it("registers provider listing, model, and diagnostic commands", () => {
    const command = createProviderCommand();

    expect(command.name()).toBe("provider");
    expect(command.commands.map((child) => child.name())).toEqual(["ls", "models", "diagnostic"]);
  });

  it("requires a provider name for model and diagnostic lookups", () => {
    const command = createProviderCommand();
    const models = command.commands.find((child) => child.name() === "models");
    const diagnostic = command.commands.find((child) => child.name() === "diagnostic");

    expect(models?.registeredArguments.map((argument) => argument.name())).toEqual(["provider"]);
    expect(diagnostic?.registeredArguments.map((argument) => argument.name())).toEqual([
      "provider",
    ]);
    expect(models?.options.map((option) => option.long)).toContain("--thinking");
  });
});

describe("provider output schemas", () => {
  it("declares stable provider table columns", () => {
    expect(providerLsSchema.columns.map((column) => column.header)).toEqual([
      "PROVIDER",
      "LABEL",
      "STATUS",
      "ENABLED",
      "DEFAULT MODE",
      "MODES",
    ]);
    expect(providerLsSchema.idField).toBe("provider");
  });

  it("renders diagnostic text and model thinking fields without losing defaults", () => {
    const diagnosticResult: SingleResult<ProviderDiagnosticResult> = {
      type: "single",
      data: { provider: "codex", diagnostic: "ready" },
      schema: providerDiagnosticSchema,
    };
    const renderDiagnostic = providerDiagnosticSchema.renderHuman;
    if (!renderDiagnostic) throw new Error("Provider diagnostic schema has no human renderer");
    expect(renderDiagnostic(diagnosticResult, tableOptions)).toBe("ready");

    const model: ModelListItem = {
      id: "model-1",
      model: "Model One",
      description: "",
      thinkingOptionIds: [],
      defaultThinkingOptionId: null,
      thinkingOptions: "none",
    };
    expect(
      providerModelsSchema.columns.map((column) => {
        if (typeof column.field === "function") return column.field(model);
        return model[column.field];
      }),
    ).toEqual(["model-1", "Model One", ""]);
  });
});
