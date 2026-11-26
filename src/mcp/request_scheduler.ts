/**
 * Narrow JSON-RPC request scheduler for MCP stdio listeners.
 *
 * Serializes only stateful workflow-graph tools (e.g. `sannin`) while letting control
 * methods (`initialize`, `tools/list`, `ping`), `code_*`, and file tools run concurrently.
 */

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: unknown;
  method?: string;
  params?: { name?: string; [key: string]: unknown };
}

export interface SchedulerOptions {
  serializedTools?: string[];
  handleRequest: (req: JsonRpcRequest) => unknown | Promise<unknown>;
  writeLine?: (obj: unknown) => void;
  onIdleClose?: (() => void) | null;
}

export interface RequestScheduler {
  enqueueLine: (line: unknown) => Promise<void> | null;
  markClosing: () => void;
  isSerializedRequest: (req: JsonRpcRequest | null) => boolean;
  pendingCount: () => number;
}

export function createRequestScheduler(options: SchedulerOptions): RequestScheduler {
  const serializedTools = new Set(
    Array.isArray(options.serializedTools) ? options.serializedTools : ['sannin']
  );
  const handleRequest = options.handleRequest;
  const writeLine =
    options.writeLine || ((obj: unknown) => process.stdout.write(`${JSON.stringify(obj)}\n`));
  const onIdleClose = typeof options.onIdleClose === 'function' ? options.onIdleClose : null;

  let workflowQueue: Promise<unknown> = Promise.resolve();
  const inFlight = new Set<Promise<unknown>>();
  let closing = false;

  function maybeClose(): void {
    if (closing && inFlight.size === 0 && onIdleClose) {
      onIdleClose();
    }
  }

  function isSerializedRequest(req: JsonRpcRequest | null): boolean {
    return Boolean(
      req && req.method === 'tools/call' && req.params && serializedTools.has(req.params.name as string)
    );
  }

  async function runOne(req: JsonRpcRequest): Promise<void> {
    try {
      const response = await handleRequest(req);
      if (response) writeLine(response);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      writeLine({
        jsonrpc: '2.0',
        id: req && req.id !== undefined ? req.id : null,
        error: { code: -32603, message }
      });
    }
  }

  function parseLine(trimmed: string): JsonRpcRequest | null {
    try {
      return JSON.parse(trimmed) as JsonRpcRequest;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      writeLine({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: `Parse error: ${message}` }
      });
      return null;
    }
  }

  function scheduleTask(req: JsonRpcRequest): Promise<void> {
    if (!isSerializedRequest(req)) return runOne(req);
    const task = workflowQueue.then(() => runOne(req));
    workflowQueue = task.catch((err) => {
      process.stderr.write(`[mcp request_scheduler] queued workflow error: ${err instanceof Error ? err.stack || err.message : String(err)}\n`);
    });
    return task;
  }

  function enqueueLine(line: unknown): Promise<void> | null {
    const trimmed = String(line || '').trim();
    if (!trimmed) return null;
    const req = parseLine(trimmed);
    if (!req) return null;

    const task = scheduleTask(req);
    inFlight.add(task);
    task.finally(() => {
      inFlight.delete(task);
      maybeClose();
    });
    return task;
  }

  function markClosing(): void {
    closing = true;
    maybeClose();
  }

  return {
    enqueueLine,
    markClosing,
    isSerializedRequest,
    pendingCount: () => inFlight.size
  };
}
