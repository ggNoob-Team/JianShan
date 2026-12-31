#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createReleaseServer } from "./server.mjs";

await createReleaseServer().connect(new StdioServerTransport());
