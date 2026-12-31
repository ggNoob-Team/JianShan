#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createDevServer } from "./server.mjs";

await createDevServer().connect(new StdioServerTransport());
