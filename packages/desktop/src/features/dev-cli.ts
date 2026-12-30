import { homedir } from "node:os";
import { pathToFileURL } from "node:url";
import { configureDevHome } from "./dev-home.js";

configureDevHome(homedir(), process.env);
const entry = require.resolve("@getpaseo/cli/dist/index.js");
process.argv[1] = entry;
void import(pathToFileURL(entry).href).catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
