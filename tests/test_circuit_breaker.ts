#!/usr/bin/env node
'use strict';

const assert = require('assert');
const { CircuitBreaker, CircuitState, CircuitBreakerRegistry } = require('@konoha/kernel');

function testInitialStateClosed() {
  const cb = new CircuitBreaker('test-service', 3, 1.0);
  assert.strictEqual(cb.state, CircuitState.CLOSED);
  assert.strictEqual(cb.allowRequest(), true);
}

function testTripToOpenOnThreshold() {
  const cb = new CircuitBreaker('test-service', 3, 0.5);

  cb.recordFailure();
  assert.strictEqual(cb.state, CircuitState.CLOSED);
  assert.strictEqual(cb.allowRequest(), true);

  cb.recordFailure();
  assert.strictEqual(cb.state, CircuitState.CLOSED);
  assert.strictEqual(cb.allowRequest(), true);

  cb.recordFailure();
  assert.strictEqual(cb.state, CircuitState.OPEN);
  assert.strictEqual(cb.allowRequest(), false);
}

function testRecoveryToHalfOpenAndClosed() {
  const cb = new CircuitBreaker('test-service', 2, 0.2);

  cb.recordFailure();
  cb.recordFailure();
  assert.strictEqual(cb.state, CircuitState.OPEN);
  assert.strictEqual(cb.allowRequest(), false);

  const start = Date.now();
  while (Date.now() - start < 250) {}

  assert.strictEqual(cb.allowRequest(), true);
  assert.strictEqual(cb.state, CircuitState.HALF_OPEN);

  cb.recordSuccess();
  assert.strictEqual(cb.state, CircuitState.CLOSED);
  assert.strictEqual(cb.failureCount, 0);
  assert.strictEqual(cb.allowRequest(), true);
}

function testHalfOpenFailureReTripsToOpen() {
  const cb = new CircuitBreaker('test-service', 2, 0.1);

  cb.recordFailure();
  cb.recordFailure();
  assert.strictEqual(cb.state, CircuitState.OPEN);

  const start = Date.now();
  while (Date.now() - start < 150) {}

  assert.strictEqual(cb.allowRequest(), true);
  assert.strictEqual(cb.state, CircuitState.HALF_OPEN);

  cb.recordFailure();
  assert.strictEqual(cb.state, CircuitState.OPEN);
  assert.strictEqual(cb.allowRequest(), false);
}

function testRegistry() {
  const registry = new CircuitBreakerRegistry();
  const cb1 = registry.getOrCreate('host1.example.com', 3);
  const cb2 = registry.getOrCreate('host1.example.com', 3);
  assert.strictEqual(cb1, cb2);

  const cb3 = registry.getOrCreate('host2.example.com');
  assert.notStrictEqual(cb1, cb3);

  const statuses = registry.getAllStatuses();
  assert.ok('host1.example.com' in statuses);
  assert.ok('host2.example.com' in statuses);

  registry.resetAll();
  assert.strictEqual(cb1.state, CircuitState.CLOSED);
}

function testNoPythonEraSnakeCaseAliases() {
  const cb = new CircuitBreaker('alias-check', 2, 1.0);
  const registry = new CircuitBreakerRegistry();
  for (const removed of ['allow_request', 'record_success', 'record_failure', 'get_status', 'failure_count']) {
    assert.strictEqual((cb as Record<string, unknown>)[removed], undefined, `CircuitBreaker.${removed} must be removed`);
  }
  for (const removed of ['get_or_create', 'get_all_statuses', 'reset_all']) {
    assert.strictEqual((registry as Record<string, unknown>)[removed], undefined, `CircuitBreakerRegistry.${removed} must be removed`);
  }
}

console.log('Running test_circuit_breaker.js...');
testInitialStateClosed();
testTripToOpenOnThreshold();
testRecoveryToHalfOpenAndClosed();
testHalfOpenFailureReTripsToOpen();
testRegistry();
testNoPythonEraSnakeCaseAliases();
console.log('test_circuit_breaker.js passed cleanly.');
