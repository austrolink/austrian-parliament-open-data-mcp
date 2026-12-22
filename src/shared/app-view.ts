import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { PACKAGE_VERSION } from "../package-info.js";
import {
  APP_MIME_TYPE,
  APP_VIEW_META_KEY,
  markdownTableRows,
  TABLE_VIEW_URI,
  tableViewHtml,
  UI_EXTENSION_ID,
  withoutLinks,
} from "../presentation/table-view.js";

/** Longer tables reach the model without links; the view shows the links. */
const MAX_LINKED_ROWS_FOR_MODEL = 30;

const APP_VIEW_NOTE =
  "The user sees markdownShownInApp as a table in the app view of this tool call. Do not repeat the table in " +
  "your answer; summarize it and refer to the view.";
const APP_VIEW_NOTE_WITHOUT_LINKS =
  "The user sees markdownShownInApp with all links as a table in the app view of this tool call. Do not repeat " +
  "the table in your answer; summarize it and refer to the view. This copy has no links; for a link, call the " +
  "tool again with a narrower filter.";

/** PARLIAMENT_MCP_APP_VIEW=off turns the view off, for example for a host that does not show it. */
export function appViewEnabled(
  environment: NodeJS.ProcessEnv = process.env,
): boolean {
  return !/^(?:0|false|off|no)$/iu.test(
    environment.PARLIAMENT_MCP_APP_VIEW?.trim() ?? "",
  );
}

export function clientSupportsAppView(server: McpServer): boolean {
  const extension = server.server.getClientCapabilities()?.extensions?.[
    UI_EXTENSION_ID
  ] as { mimeTypes?: unknown } | undefined;
  return (
    Array.isArray(extension?.mimeTypes) &&
    extension.mimeTypes.includes(APP_MIME_TYPE)
  );
}

/**
 * Moves the Markdown of a result to the view. The model gets the other
 * fields and a copy of the Markdown, without links for long tables, and a
 * note that the user already sees the table. Some hosts give the model the
 * structured content instead of the text, so the view reads the result
 * metadata, which is not for the model.
 */
export function toAppViewResult(result: CallToolResult): CallToolResult {
  const first = result.content[0];
  if (result.isError === true || first?.type !== "text") return result;
  let payload: unknown;
  try {
    payload = JSON.parse(first.text);
  } catch {
    return result;
  }
  if (typeof payload !== "object" || payload === null) return result;
  const { displayMarkdown, displayTable, ...rest } = payload as Record<
    string,
    unknown
  >;
  const markdown = [displayMarkdown, displayTable]
    .filter((part): part is string => typeof part === "string" && part !== "")
    .join("\n\n");
  if (markdown === "") return result;
  const long = markdownTableRows(markdown) > MAX_LINKED_ROWS_FOR_MODEL;
  return {
    ...result,
    content: [
      {
        type: "text",
        text: JSON.stringify({
          appView: long ? APP_VIEW_NOTE_WITHOUT_LINKS : APP_VIEW_NOTE,
          ...rest,
          markdownShownInApp: long ? withoutLinks(markdown) : markdown,
        }),
      },
      ...result.content.slice(1),
    ],
    _meta: { ...result._meta, [APP_VIEW_META_KEY]: { markdown } },
  };
}

type ToolHandler = (args: unknown, extra: unknown) => Promise<CallToolResult>;

/**
 * Shows the Markdown tables of the given tools in an MCP App view when the
 * client supports the MCP Apps extension. Other clients get the results
 * unchanged.
 */
export function withAppView(
  server: McpServer,
  tools: McpServer,
  toolNames: ReadonlySet<string>,
): McpServer {
  if (!appViewEnabled()) return tools;
  server.server.registerCapabilities({
    extensions: { [UI_EXTENSION_ID]: {} },
  });
  server.registerResource(
    "table-view",
    TABLE_VIEW_URI,
    {
      title: "Tabellenansicht",
      description:
        "MCP App view that shows the tables of the tool results in the chat.",
      mimeType: APP_MIME_TYPE,
    },
    (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: APP_MIME_TYPE,
          text: tableViewHtml(PACKAGE_VERSION),
        },
      ],
    }),
  );
  const register = tools.registerTool.bind(tools) as (
    ...args: unknown[]
  ) => unknown;
  return new Proxy(tools, {
    get(target, property, receiver) {
      if (property !== "registerTool") {
        return Reflect.get(target, property, receiver) as unknown;
      }
      return (
        name: string,
        config: Record<string, unknown>,
        handler: ToolHandler,
      ) => {
        if (!toolNames.has(name)) return register(name, config, handler);
        const meta = (config._meta ?? {}) as Record<string, unknown>;
        return register(
          name,
          {
            ...config,
            _meta: { ...meta, ui: { resourceUri: TABLE_VIEW_URI } },
          },
          async (args: unknown, extra: unknown) => {
            const result = await handler(args, extra);
            return clientSupportsAppView(server)
              ? toAppViewResult(result)
              : result;
          },
        );
      };
    },
  });
}
