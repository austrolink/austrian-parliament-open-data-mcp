import { AsyncLocalStorage } from "node:async_hooks";

export interface ChoiceOption {
  value: string;
  title: string;
}

interface ToolContext {
  signal: AbortSignal | undefined;
  progress: ((message: string) => void) | undefined;
  /** Asks the user to choose one option, if the client supports forms. */
  choose?:
    | ((
        message: string,
        options: ChoiceOption[],
      ) => Promise<string | undefined>)
    | undefined;
}

const toolContext = new AsyncLocalStorage<ToolContext>();

export function runWithToolContext<T>(
  context: ToolContext,
  callback: () => Promise<T>,
): Promise<T> {
  return toolContext.run(context, callback);
}

export function currentAbortSignal(): AbortSignal | undefined {
  return toolContext.getStore()?.signal;
}

export function throwIfCancelled(): void {
  currentAbortSignal()?.throwIfAborted();
}

/**
 * Asks the user to choose one of the options with an MCP elicitation form.
 * Returns undefined if the client has no forms or the user declines.
 */
export async function askUserToChoose(
  message: string,
  options: ChoiceOption[],
): Promise<string | undefined> {
  const choose = toolContext.getStore()?.choose;
  if (choose === undefined || options.length < 2) return undefined;
  try {
    return await choose(message, options);
  } catch {
    return undefined;
  }
}

export function reportProgress(message: string): void {
  toolContext.getStore()?.progress?.(message);
}

/**
 * MCP requires progress values to increase, so every completed work item
 * advances one counter across all phases of a tool call.
 */
export function createProgressNotifier(
  send: (progress: number, message: string) => Promise<void>,
  minimumIntervalMs = 500,
): (message: string) => void {
  let progress = 0;
  let lastSent = 0;
  return (message: string) => {
    progress += 1;
    const now = Date.now();
    if (now - lastSent < minimumIntervalMs) return;
    lastSent = now;
    void send(progress, message).catch(() => undefined);
  };
}
