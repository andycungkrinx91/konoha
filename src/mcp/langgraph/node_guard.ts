const { globalCircuitRegistry } = require('../../circuit_breaker') as {
  globalCircuitRegistry: {
    getOrCreate: (key: string) => {
      allowRequest: () => boolean;
      recordFailure: () => void;
      recordSuccess: () => void;
      getStatus: () => { state: string; failure_count: number };
    };
  };
};

export type GuardedNodeFn = (
  state: Record<string, unknown> | null | undefined,
  config: { configurable?: { thread_id?: string } } | null | undefined
) => unknown;

/**
 * Runs a graph node behind the shared circuit breaker. A tripped breaker returns an
 * error state with `circuitOpen` rather than throwing, so the graph can resume at the
 * same node once the breaker closes.
 */
export function wrapGuardedNode(nodeName: string, nodeFn: GuardedNodeFn) {
  return async function guardedNode(
    state: Record<string, unknown> | null | undefined,
    config: { configurable?: { thread_id?: string } } | null | undefined
  ): Promise<unknown> {
    const threadId = state?.threadId || config?.configurable?.thread_id || '';
    const breakerKey = threadId ? `workflow:${threadId}` : 'workflow';
    const breaker = globalCircuitRegistry.getOrCreate(breakerKey);

    if (!breaker.allowRequest()) {
      const status = breaker.getStatus();
      return {
        error: `Circuit breaker OPEN at node ${nodeName}: failure count ${status.failure_count}`,
        circuitOpen: true,
        circuitState: status.state,
        resumeNode: nodeName,
        trace: [nodeName],
        phase: 'error',
      };
    }

    try {
      const res = (await nodeFn(state, config)) as Record<string, unknown> | null | undefined;
      if (res && (res.error || res.circuitOpen)) {
        breaker.recordFailure();
      } else {
        breaker.recordSuccess();
      }

      if (res && typeof res === 'object') {
        return {
          ...res,
          trace: [nodeName],
        };
      }
      return res;
    } catch (err) {
      breaker.recordFailure();
      const status = breaker.getStatus();
      const message = err instanceof Error ? err.message : String(err);
      return {
        error: `Node failure in ${nodeName}: ${message}`,
        circuitOpen: status.state === 'OPEN',
        circuitState: status.state,
        resumeNode: nodeName,
        trace: [nodeName],
        phase: 'error',
      };
    }
  };
}
