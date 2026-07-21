#!/usr/bin/env node
// Entry point for the Umami Cloud MCP server (stdio transport).
//
// Read-only by construction: the only network calls this process makes go
// through UmamiClient.get(). There is no write path anywhere in the code.

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

import { UmamiClient, UmamiError, DEFAULT_BASE_URL } from "./client.js";
import { TOOL_DEFINITIONS, TOOL_HANDLERS } from "./tools.js";

const PACKAGE_NAME = "@rampstack/umami-mcp";
const PACKAGE_VERSION = "0.1.0";

function readClientFromEnv(): UmamiClient {
  const apiKey = process.env.UMAMI_API_KEY;
  if (!apiKey) {
    // Fail fast with a clear message; never reference the (absent) key value.
    process.stderr.write(
      `${PACKAGE_NAME}: UMAMI_API_KEY is not set. Export your Umami Cloud API key ` +
        `(Settings -> API keys) before starting the server.\n`,
    );
    process.exit(1);
  }
  const baseUrl = process.env.UMAMI_API_BASE || DEFAULT_BASE_URL;
  return new UmamiClient({ apiKey, baseUrl });
}

async function main(): Promise<void> {
  const client = readClientFromEnv();

  const server = new Server(
    { name: PACKAGE_NAME, version: PACKAGE_VERSION },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOL_DEFINITIONS,
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: rawArgs } = request.params;
    const handler = TOOL_HANDLERS[name];
    if (!handler) {
      return errorResult(`Unknown tool "${name}"`);
    }
    try {
      const result = await handler(client, (rawArgs ?? {}) as Record<string, unknown>, Date.now());
      // Compact JSON, no prose (per spec).
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    } catch (err) {
      return errorResult(formatError(err));
    }
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

function formatError(err: unknown): string {
  if (err instanceof UmamiError) {
    const parts = [err.message];
    if (err.retryHint) parts.push(err.retryHint);
    return parts.join(" ");
  }
  return err instanceof Error ? err.message : String(err);
}

function errorResult(message: string): {
  content: Array<{ type: "text"; text: string }>;
  isError: true;
} {
  return { content: [{ type: "text", text: message }], isError: true };
}

main().catch((err) => {
  process.stderr.write(`${PACKAGE_NAME}: fatal ${formatError(err)}\n`);
  process.exit(1);
});
