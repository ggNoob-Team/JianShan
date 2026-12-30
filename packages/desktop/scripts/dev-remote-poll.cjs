// Loaded only in the remote Expo subprocess on hosts out of inotify instances.
// Metro registers a non-recursive fs.watch per directory and has no polling
// backend. Fan out one bounded source watcher instead of polling node_modules.
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const chokidar = require("chokidar");

// Forked transform workers can inherit --require. Only the CLI owns watches.
if (
  path.resolve(process.argv[1] ?? "") ===
  path.resolve(__dirname, "../../../node_modules/expo/bin/cli")
) {
  enablePolling();
}

function enablePolling() {
  const root = process.cwd();
  const subscriptions = new Map();
  const source = chokidar.watch(
    ["src", "assets", "public", "index.ts"].map((name) => path.join(root, name)),
    {
      ignoreInitial: true,
      usePolling: true,
      interval: 850,
      binaryInterval: 1800,
      followSymlinks: false,
      ignored: /(?:^|[/\\])(?:node_modules|\.git|__tests__|dist|build)(?:[/\\]|$)/,
    },
  );
  source.on("all", (event, file) => {
    const directory = path.dirname(file);
    for (const listener of subscriptions.get(directory) ?? []) {
      listener.emit("change", event === "change" ? "change" : "rename", path.basename(file));
    }
  });
  fs.watch = (file, options, handler) => {
    const target = path.resolve(String(file));
    const watcher = new EventEmitter();
    const listener = typeof options === "function" ? options : handler;
    if (listener) watcher.on("change", listener);
    if (
      target === root ||
      (target.startsWith(root + path.sep) && !target.includes(`${path.sep}node_modules${path.sep}`))
    ) {
      const group = subscriptions.get(target) ?? new Set();
      group.add(watcher);
      subscriptions.set(target, group);
    }
    watcher.close = () => {
      const group = subscriptions.get(target);
      group?.delete(watcher);
      if (group?.size === 0) subscriptions.delete(target);
      process.nextTick(() => watcher.emit("close"));
    };
    watcher.ref = watcher.unref = () => watcher;
    return watcher;
  };
}
