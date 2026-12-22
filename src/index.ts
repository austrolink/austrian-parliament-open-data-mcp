#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { PACKAGE_VERSION } from "./package-info.js";
import { registerParliamentPrompts } from "./prompts/index.js";
import { registerParliamentResources } from "./resources/index.js";
import { registerParliamentTools } from "./tools/index.js";

const INSTRUCTIONS =
  "Tools for the Austrian Parliament (parlament.gv.at). To find a record, consultation, or page by words, start with " +
  "search_parliament_website. When a result has displayMarkdown or displayTable, show that Markdown directly in the " +
  "chat answer; do not save it to a file unless the user asks. When a result has appView, the user already sees the " +
  "table in the app view; do not repeat it. For a question about one person, start with " +
  "get_parliament_person_profile. Cite the official links from the results.";

const server = new McpServer(
  { name: "austrian-parliament-open-data-mcp", version: PACKAGE_VERSION },
  { instructions: INSTRUCTIONS },
);

registerParliamentTools(server);
registerParliamentPrompts(server);
registerParliamentResources(server);

// A failed background request must not stop the server for later calls.
process.on("unhandledRejection", (reason) => {
  console.error(
    "Unhandled rejection in the Austrian Parliament Open Data MCP server:",
    reason,
  );
});

const transport = new StdioServerTransport();
server.connect(transport).catch((error: unknown) => {
  console.error(
    "Failed to start the Austrian Parliament Open Data MCP server:",
    error,
  );
  process.exitCode = 1;
});
