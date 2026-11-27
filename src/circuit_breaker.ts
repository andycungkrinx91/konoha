/**
 * Thread-safe circuit breaker for Konoha MCP services.
 *
 * Guards external requests (SearXNG instances, API calls, subagent tasks) with
 * fast-failing state transitions (CLOSED -> OPEN -> HALF_OPEN). Pure Node.js
 * replacement for the former `src/circuit_breaker.py`.
 *
 * The snake_case aliases (`allow_request`, `record_success`, `get_status`, ...)
 * are kept because Python-era callers and tests still use them; they are thin
 * forwards, not a second implementation.
 */

export const CircuitState = {
  CLOSED: 'CLOSED',
  OPEN: 'OPEN',
  HALF_OPEN: 'HALF_OPEN'
} as const;

export type CircuitStateValue = (typeof CircuitState)[keyof typeof CircuitState];

export interface CircuitStatus {
  name: string;
  state: CircuitStateValue;
  failure_count: number;
  success_count: number;
  last_failure_time: number;
  last_state_change: number;
  recovery_timeout_sec: number;
  failure_threshold: number;
}

export class CircuitBreaker {
  readonly name: string;
  readonly failureThreshold: number;
  readonly recoveryTimeoutSec: number;
  readonly halfOpenMaxProbes: number;

  state: CircuitStateValue = CircuitState.CLOSED;
  failureCount = 0;
  successCount = 0;
  halfOpenInFlight = 0;
  lastStateChange: number = Date.now() / 1000;
  lastFailureTime = 0;

  constructor(
    name: string,
    failureThreshold = 3,
    recoveryTimeoutSec = 60,
    halfOpenMaxProbes = 1
  ) {
    this.name = name;
    this.failureThreshold = failureThreshold;
    this.recoveryTimeoutSec = recoveryTimeoutSec;
    this.halfOpenMaxProbes = halfOpenMaxProbes;
  }

  get failure_count(): number {
    return this.failureCount;
  }

  allowRequest(): boolean {
    const now = Date.now() / 1000;
    if (this.state === CircuitState.CLOSED) return true;

    if (this.state === CircuitState.OPEN) {
      if (now - this.lastStateChange >= this.recoveryTimeoutSec) {
        this.state = CircuitState.HALF_OPEN;
        this.lastStateChange = now;
        this.successCount = 0;
        this.halfOpenInFlight = 1;
        return true;
      }
      return false;
    }

    if (this.state === CircuitState.HALF_OPEN) {
      if (this.halfOpenInFlight < this.halfOpenMaxProbes) {
        this.halfOpenInFlight += 1;
        return true;
      }
      return false;
    }

    return false;
  }

  allow_request(): boolean {
    return this.allowRequest();
  }

  recordSuccess(): void {
    if (this.state === CircuitState.CLOSED) {
      this.failureCount = 0;
      return;
    }
    if (this.state === CircuitState.HALF_OPEN) {
      this.halfOpenInFlight = Math.max(0, this.halfOpenInFlight - 1);
      this.successCount += 1;
      if (this.successCount >= this.halfOpenMaxProbes) {
        this.state = CircuitState.CLOSED;
        this.failureCount = 0;
        this.halfOpenInFlight = 0;
        this.lastStateChange = Date.now() / 1000;
      }
    }
  }

  record_success(): void {
    this.recordSuccess();
  }

  recordFailure(): void {
    const now = Date.now() / 1000;
    this.failureCount += 1;
    this.lastFailureTime = now;

    if (this.state === CircuitState.CLOSED) {
      if (this.failureCount >= this.failureThreshold) {
        this.state = CircuitState.OPEN;
        this.halfOpenInFlight = 0;
        this.lastStateChange = now;
      }
    } else if (this.state === CircuitState.HALF_OPEN) {
      this.state = CircuitState.OPEN;
      this.halfOpenInFlight = 0;
      this.lastStateChange = now;
    }
  }

  record_failure(): void {
    this.recordFailure();
  }

  reset(): void {
    this.state = CircuitState.CLOSED;
    this.failureCount = 0;
    this.successCount = 0;
    this.halfOpenInFlight = 0;
    this.lastStateChange = Date.now() / 1000;
  }

  getStatus(): CircuitStatus {
    return {
      name: this.name,
      state: this.state,
      failure_count: this.failureCount,
      success_count: this.successCount,
      last_failure_time: this.lastFailureTime,
      last_state_change: this.lastStateChange,
      recovery_timeout_sec: this.recoveryTimeoutSec,
      failure_threshold: this.failureThreshold
    };
  }

  get_status(): CircuitStatus {
    return this.getStatus();
  }
}

export class CircuitBreakerRegistry {
  private breakers = new Map<string, CircuitBreaker>();

  getOrCreate(name: string, failureThreshold = 3, recoveryTimeoutSec = 60): CircuitBreaker {
    let breaker = this.breakers.get(name);
    if (!breaker) {
      breaker = new CircuitBreaker(name, failureThreshold, recoveryTimeoutSec);
      this.breakers.set(name, breaker);
    }
    return breaker;
  }

  get_or_create(name: string, failureThreshold = 3, recoveryTimeoutSec = 60): CircuitBreaker {
    return this.getOrCreate(name, failureThreshold, recoveryTimeoutSec);
  }

  getAllStatuses(): Record<string, CircuitStatus> {
    const result: Record<string, CircuitStatus> = {};
    for (const [name, breaker] of this.breakers.entries()) {
      result[name] = breaker.getStatus();
    }
    return result;
  }

  get_all_statuses(): Record<string, CircuitStatus> {
    return this.getAllStatuses();
  }

  resetAll(): void {
    for (const breaker of this.breakers.values()) breaker.reset();
  }

  reset_all(): void {
    this.resetAll();
  }
}

export const globalCircuitRegistry = new CircuitBreakerRegistry();
