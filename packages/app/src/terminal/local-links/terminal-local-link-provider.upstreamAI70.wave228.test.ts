/** @vitest-environment jsdom */
import type { ILink, Terminal } from "@xterm/xterm";
import { describe, expect, it, vi } from "vitest";
import type { InlinePathTarget } from "@/assistant-file-links";
import { createTerminalLocalFileLinkProvider } from "./terminal-local-link-provider";

if (typeof HTMLCanvasElement !== "undefined") {
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => ({
      measureText: () => ({ width: 0 }),
      fillRect: () => undefined,
      clearRect: () => undefined,
      getImageData: () => ({ data: [] }),
      putImageData: () => undefined,
      createImageData: () => ({ data: [] }),
      setTransform: () => undefined,
      resetTransform: () => undefined,
      drawImage: () => undefined,
      save: () => undefined,
      restore: () => undefined,
      translate: () => undefined,
      scale: () => undefined,
      rotate: () => undefined,
      beginPath: () => undefined,
      closePath: () => undefined,
      stroke: () => undefined,
      fill: () => undefined,
    }),
  });
}

let XtermTerminal: typeof import("@xterm/xterm").Terminal | null = null;

async function createTerminal(lines: string[], cols = 80): Promise<Terminal> {
  XtermTerminal ??= (await import("@xterm/xterm")).Terminal;
  const terminal = new XtermTerminal({
    cols,
    rows: Math.max(lines.length + 5, 10),
    convertEol: true,
  });
  await new Promise<void>((resolve) => {
    terminal.write(lines.join("\n"), resolve);
  });
  return terminal;
}

function provideLinks(
  provider: ReturnType<typeof createTerminalLocalFileLinkProvider>,
  line: number,
): Promise<ILink[] | undefined> {
  return new Promise<ILink[] | undefined>((resolve) => {
    provider.provideLinks(line, resolve);
  });
}

function target(path: string): InlinePathTarget {
  return { raw: path, path: `/repo/${path}` };
}

describe("terminal local link provider upstream AI70 Wave228", () => {
  it("joins wrapped terminal rows and maps the link back to the visible buffer range", async () => {
    const terminal = await createTerminal(["prefix src/file.ts:42"], 10);
    const resolveLink = vi.fn(async () => target("src/file.ts"));
    const provider = createTerminalLocalFileLinkProvider(terminal, {
      resolveLink,
      openLink: vi.fn(),
    });

    const links = await provideLinks(provider, 2);
    expect(resolveLink).toHaveBeenCalledWith({
      text: "src/file.ts:42",
      path: "src/file.ts",
      lineStart: 42,
    });
    expect(links).toHaveLength(1);
    expect(links?.[0]?.range).toEqual({
      start: { x: 8, y: 1 },
      end: { x: 1, y: 3 },
    });
  });

  it("coalesces concurrent resolution for one line and releases the request after completion", async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const terminal = await createTerminal(["file.ts:7"]);
    const resolveLink = vi.fn(async () => {
      await pending;
      return target("file.ts");
    });
    const provider = createTerminalLocalFileLinkProvider(terminal, {
      resolveLink,
      openLink: vi.fn(),
    });

    const first = provideLinks(provider, 1);
    const second = provideLinks(provider, 1);
    expect(resolveLink).toHaveBeenCalledTimes(1);
    release();
    const [firstLinks, secondLinks] = await Promise.all([first, second]);
    expect(firstLinks).toEqual(secondLinks);
    expect(resolveLink).toHaveBeenCalledTimes(1);

    const third = await provideLinks(provider, 1);
    expect(third).toHaveLength(1);
    expect(resolveLink).toHaveBeenCalledTimes(2);
  });

  it("skips oversized lines, overlong paths, unresolved candidates, and caps resolved links", async () => {
    const tooLongPath = `${"a".repeat(501)}.ts:1`;
    const manyLinks = Array.from({ length: 12 }, (_, index) => `file${index}.ts:1`).join(" ");
    const resolveLink = vi.fn(async (source: { path: string }) =>
      source.path === "missing.ts" ? null : target(source.path),
    );
    const provider = createTerminalLocalFileLinkProvider(
      await createTerminal(["x".repeat(2_001)]),
      {
        resolveLink,
        openLink: vi.fn(),
      },
    );
    expect(await provideLinks(provider, 1)).toBeUndefined();
    expect(resolveLink).not.toHaveBeenCalled();

    const pathProvider = createTerminalLocalFileLinkProvider(
      await createTerminal([`${tooLongPath} missing.ts:1`]),
      { resolveLink, openLink: vi.fn() },
    );
    expect(await provideLinks(pathProvider, 1)).toBeUndefined();
    expect(resolveLink).toHaveBeenCalledWith({
      text: "missing.ts:1",
      path: "missing.ts",
      lineStart: 1,
    });

    const cappedProvider = createTerminalLocalFileLinkProvider(await createTerminal([manyLinks]), {
      resolveLink,
      openLink: vi.fn(),
    });
    const capped = await provideLinks(cappedProvider, 1);
    expect(capped).toHaveLength(10);
  });

  it("opens links in main or side disposition and prevents the browser default", async () => {
    const opened: Array<{ disposition: string; event: MouseEvent }> = [];
    const event = new MouseEvent("click", { cancelable: true });
    const sideEvent = new MouseEvent("click", { cancelable: true, ctrlKey: true });
    const provider = createTerminalLocalFileLinkProvider(await createTerminal(["file.ts:8"]), {
      resolveLink: async () => target("file.ts"),
      openLink: (_target, disposition, receivedEvent) =>
        opened.push({ disposition, event: receivedEvent }),
    });
    const links = await provideLinks(provider, 1);
    const link = links?.[0];
    if (!link) throw new Error("Expected local link");
    link.activate(event, link.text);
    link.activate(sideEvent, link.text);

    expect(opened).toEqual([
      { disposition: "main", event },
      { disposition: "side", event: sideEvent },
    ]);
    expect(event.defaultPrevented).toBe(true);
    expect(sideEvent.defaultPrevented).toBe(true);
  });
});
