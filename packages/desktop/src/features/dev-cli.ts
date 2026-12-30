import { createRequire } from "node:module";
import { homedir } from "node:os";
import { pathToFileURL } from "node:url";
import { configureDevHome } from "./dev-home.js";

const requireFromHere = createRequire(__filename);

configureDevHome(homedir(), process.env);
void import(pathToFileURL(requireFromHere.resolve("@getpaseo/cli/dist/index.js")).href).catch(
  (error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  },
);
