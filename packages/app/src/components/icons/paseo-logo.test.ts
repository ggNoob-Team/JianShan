import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

const CANONICAL_SVG = readFileSync(
  path.resolve(import.meta.dirname, "../../../assets/images/QianDaoLake.icon/Assets/lake.svg"),
  "utf8",
);
const CANONICAL_PATHS = [...CANONICAL_SVG.matchAll(/\bd="([^"]+)"/g)].map((match) => match[1]);
async function renderWebProbe(contents: string) {
  const { outputFiles } = await build({
    stdin: {
      contents,
      resolveDir: path.resolve(import.meta.dirname, "../../.."),
      loader: "jsx",
    },
    bundle: true,
    platform: "node",
    format: "cjs",
    write: false,
    mainFields: ["browser", "module", "main"],
    conditions: ["browser"],
    resolveExtensions: [".web.tsx", ".web.ts", ".web.js", ".tsx", ".ts", ".js", ".json"],
    alias: { "react-native": "react-native-web", "@": path.resolve(import.meta.dirname, "../..") },
    jsx: "automatic",
    define: { __DEV__: "true", "process.env.NODE_ENV": '"development"' },
  });
  return spawnSync(process.execPath, ["-"], {
    input: outputFiles[0].text,
    encoding: "utf8",
  });
}

describe("PaseoLogo", () => {
  it("renders the QianDaoLake island and wave mark and tracks theme foreground color", async () => {
    const result = await renderWebProbe(`
      import React from "react";
      import { renderToStaticMarkup } from "react-dom/server";
      import { StyleSheet, UnistylesRuntime } from "react-native-unistyles";
      import { PaseoLogo } from "./src/components/icons/paseo-logo";

      StyleSheet.configure({
        themes: {
          light: { colors: { foreground: "#111111" } },
          dark: { colors: { foreground: "#eeeeee" } },
        },
        settings: { initialTheme: "light" },
      });

      const explicit = renderToStaticMarkup(<PaseoLogo size={24} color="#123456" />);
      const light = renderToStaticMarkup(<PaseoLogo size={32} />);
      UnistylesRuntime.setTheme("dark");
      const dark = renderToStaticMarkup(<PaseoLogo size={32} />);
      console.log(JSON.stringify({ explicit, light, dark }));
    `);

    expect(result.status, result.stderr).toBe(0);
    const rendered = JSON.parse(result.stdout) as {
      explicit: string;
      light: string;
      dark: string;
    };

    expect(CANONICAL_PATHS).toHaveLength(4);
    expect(rendered.explicit).toContain('width="24"');
    expect(rendered.explicit).toContain('height="24"');
    expect(rendered.explicit).toContain('viewBox="0 0 700 700"');
    for (const d of CANONICAL_PATHS) expect(rendered.explicit).toContain(`d="${d}"`);

    expect(rendered.explicit).toContain('fill="#123456"');

    expect(rendered.light).toContain('width="32"');
    expect(rendered.light).toContain('fill="#111111"');
    expect(rendered.dark).toContain('fill="#eeeeee"');
  });

  it("renders the QianDaoLake lockup and tracks theme foreground color", async () => {
    const result = await renderWebProbe(`
      import React from "react";
      import { renderToStaticMarkup } from "react-dom/server";
      import { StyleSheet, UnistylesRuntime } from "react-native-unistyles";
      import { PaseoLockup } from "./src/components/icons/paseo-logo";

      StyleSheet.configure({
        themes: {
          light: { colors: { foreground: "#111111" } },
          dark: { colors: { foreground: "#eeeeee" } },
        },
        settings: { initialTheme: "light" },
      });

      const explicit = renderToStaticMarkup(<PaseoLockup name="QianDaoLake" height={22} color="#123456" />);
      const light = renderToStaticMarkup(<PaseoLockup name="千岛湖" height={22} />);
      UnistylesRuntime.setTheme("dark");
      const dark = renderToStaticMarkup(<PaseoLockup name="千岛湖" height={22} />);
      console.log(JSON.stringify({ explicit, light, dark }));
    `);

    expect(result.status, result.stderr).toBe(0);
    const rendered = JSON.parse(result.stdout) as {
      explicit: string;
      light: string;
      dark: string;
    };

    expect(rendered.explicit).toContain('height="22"');
    expect(rendered.explicit).toContain('viewBox="0 0 580 144"');
    for (const d of CANONICAL_PATHS) expect(rendered.explicit).toContain(`d="${d}"`);
    expect(rendered.explicit).toContain("QianDaoLake");
    expect(rendered.light).toContain("千岛湖");
    expect(rendered.light).toContain('fill="#062B3C"');
    expect(rendered.light.match(/<linearGradient/g)).toHaveLength(4);
    expect(rendered.dark).toContain("千岛湖");
    expect(rendered.explicit).toContain('fill="#123456"');

    expect(rendered.light).toContain('fill="#111111"');
    expect(rendered.dark).toContain('fill="#eeeeee"');
  });
});
