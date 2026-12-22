import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type {
  ServerNotification,
  ServerRequest,
} from "@modelcontextprotocol/sdk/types.js";
import type { ChoiceOption } from "../api/request-context.js";
import {
  createProgressNotifier,
  runWithToolContext,
} from "../api/request-context.js";

type ToolExtra = RequestHandlerExtra<ServerRequest, ServerNotification>;

/** A user may need some time to read the options. */
const CHOICE_TIMEOUT_MS = 5 * 60_000;

/**
 * Creates a function that asks the user to choose an option with an MCP
 * elicitation form, or undefined if the client does not support forms.
 */
function choiceAsker(
  server: McpServer,
  extra: ToolExtra,
  callSignal: AbortSignal,
):
  | ((message: string, options: ChoiceOption[]) => Promise<string | undefined>)
  | undefined {
  if (server.server.getClientCapabilities()?.elicitation?.form === undefined) {
    return undefined;
  }
  return async (message, options) => {
    if (callSignal.aborted) return undefined;
    // A form stays open only while the tool call runs. The SDK keeps its abort
    // listener after the answer, so each form gets its own signal.
    const form = new AbortController();
    const close = () => {
      form.abort(callSignal.reason);
    };
    callSignal.addEventListener("abort", close, { once: true });
    try {
      return await askWithForm(server, extra, form.signal, message, options);
    } finally {
      callSignal.removeEventListener("abort", close);
    }
  };
}

async function askWithForm(
  server: McpServer,
  extra: ToolExtra,
  signal: AbortSignal,
  message: string,
  options: ChoiceOption[],
): Promise<string | undefined> {
  const result = await server.server.elicitInput(
    {
      mode: "form",
      message,
      requestedSchema: {
        type: "object",
        properties: {
          choice: {
            type: "string",
            title: "Auswahl",
            oneOf: options.map((option) => ({
              const: option.value,
              title: option.title,
            })),
          },
        },
        required: ["choice"],
      },
    },
    {
      signal,
      timeout: CHOICE_TIMEOUT_MS,
      relatedRequestId: extra.requestId,
    },
  );
  const choice =
    result.action === "accept" ? result.content?.choice : undefined;
  return typeof choice === "string" &&
    options.some((option) => option.value === choice)
    ? choice
    : undefined;
}

/**
 * Runs every tool call with the client's cancellation signal and progress
 * token, so long searches stop early and report their state.
 */
export function withToolContext(server: McpServer): McpServer {
  const register = server.registerTool.bind(server) as (
    ...args: unknown[]
  ) => unknown;
  return new Proxy(server, {
    get(target, property, receiver) {
      if (property !== "registerTool") {
        return Reflect.get(target, property, receiver) as unknown;
      }
      return (
        name: string,
        config: unknown,
        handler: (args: unknown, extra: ToolExtra) => Promise<unknown>,
      ) =>
        register(name, config, (args: unknown, extra: ToolExtra) => {
          const progressToken = extra._meta?.progressToken;
          const callEnded = new AbortController();
          // Work that still runs after the response must not report progress.
          const sendProgress = (progress: number, message: string) =>
            callEnded.signal.aborted || progressToken === undefined
              ? Promise.resolve()
              : extra.sendNotification({
                  method: "notifications/progress",
                  params: { progressToken, progress, message },
                });
          return runWithToolContext(
            {
              signal: extra.signal,
              choose: choiceAsker(
                server,
                extra,
                AbortSignal.any([extra.signal, callEnded.signal]),
              ),
              progress:
                progressToken === undefined
                  ? undefined
                  : createProgressNotifier(sendProgress),
            },
            () => handler(args, extra),
          ).finally(() => {
            callEnded.abort("The tool call ended.");
          });
        });
    },
  });
}
