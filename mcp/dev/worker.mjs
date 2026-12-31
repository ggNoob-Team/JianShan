import { build } from "./build.mjs";

function notify(message) {
  if (process.connected) process.send(message, () => {});
}

try {
  await build(JSON.parse(process.argv[2]), notify);
} catch (error) {
  notify({ error: error.message });
  process.exitCode = 1;
}
