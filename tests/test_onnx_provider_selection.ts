'use strict';
require('./helpers/isolate_db.ts');

/**
 * tests/test_onnx_provider_selection.ts — Regression suite for Phase 3 (Issue #74):
 * Runtime-only ONNX Execution Provider discovery, representative inference probing,
 * deterministic fallback to CPU, tensor/model disposal on failure, shared embed + rerank
 * policy, and getRuntimeStatus().executionProvider diagnostics.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const kernel = require('@konoha/kernel');
const { checkOnnxComputeMode, formatOnnxComputeModeDetail } = require('../dist/bin/commands/doctor_runtime.js');

function createDummyBundledModelsDir(): string {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_ep_models_'));
  for (const repo of [kernel.EMBED_MODEL_REPO, kernel.RERANK_MODEL_REPO]) {
    const repoDir = path.join(baseDir, ...repo.split('/'));
    fs.mkdirSync(path.join(repoDir, 'onnx'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'config.json'), '{}');
    fs.writeFileSync(path.join(repoDir, 'tokenizer.json'), '{}');
    fs.writeFileSync(path.join(repoDir, 'tokenizer_config.json'), '{}');
    fs.writeFileSync(path.join(repoDir, 'onnx', 'model_quantized.onnx'), '');
  }
  return baseDir;
}

function makeProbeTensors(kind: 'embed' | 'rerank', disposalLog: string[], valid = true) {
  const inputTensor = { dispose: () => { disposalLog.push(`${kind}:input`); } };
  const outTensor = kind === 'embed'
    ? {
        ...(valid ? { slice: () => ({ normalize: () => ({ data: new Float32Array(384), dims: [1, 384] }) }) } : {}),
        dispose: () => { disposalLog.push(`${kind}:out`); }
      }
    : {
        ...(valid ? { data: new Float32Array([0.5]), dims: [1, 1] } : {}),
        dispose: () => { disposalLog.push(`${kind}:out`); }
      };
  const outMap = kind === 'embed'
    ? { last_hidden_state: outTensor }
    : { logits: outTensor };
  return { inputs: { input_ids: inputTensor }, outMap };
}

async function testEpDiscoveryAndFallbackToCpu(): Promise<void> {
  console.log('\n=== 1. EP Discovery & Init/Inference Fallback to CPU ===');
  const prevCI = process.env.CI;
  delete process.env.CI;
  try {
    await kernel.resetPipelinesForTest();
    kernel.resetExecutionProviderStateForTests();

    const disposalLog: string[] = [];
    const initCalls: Array<{ repo: string; device: string }> = [];
    let getSupportedCalls = 0;

    const mockMod = {
      env: {
        cacheDir: null,
        allowRemoteModels: false,
        allowLocalModels: true,
        backends: {
          onnx: {
            getSupportedDevices: () => {
              getSupportedCalls += 1;
              return ['cuda', 'auto', 'gpu', 'dml', 'cuda', 'cpu'];
            }
          }
        }
      },
      AutoTokenizer: {
        from_pretrained: async () => (texts: string[]) => {
          const isRerank = texts.length === 1 && texts[0] === 'konoha';
          return { input_ids: { dispose: () => { disposalLog.push(isRerank ? 'rerank:input' : 'embed:input'); } } };
        }
      },
      AutoModel: {
        from_pretrained: async (repo: string, opts: { device: string }) => {
          initCalls.push({ repo, device: opts.device });
          if (opts.device === 'cuda') {
            throw new Error('CUDA driver missing');
          }
          if (opts.device === 'dml') {
            const model = Object.assign(
              async () => {
                const { outMap } = makeProbeTensors('embed', disposalLog, false);
                return outMap;
              },
              { dispose: async () => { disposalLog.push('embed:dml:model'); } }
            );
            return model;
          }
          return Object.assign(
            async () => {
              const { outMap } = makeProbeTensors('embed', disposalLog, true);
              return outMap;
            },
            { dispose: async () => { disposalLog.push('embed:cpu:model'); } }
          );
        }
      },
      AutoModelForSequenceClassification: {
        from_pretrained: async (repo: string, opts: { device: string }) => {
          initCalls.push({ repo, device: opts.device });
          return Object.assign(
            async () => {
              const { outMap } = makeProbeTensors('rerank', disposalLog, true);
              return outMap;
            },
            { dispose: async () => { disposalLog.push('rerank:cpu:model'); } }
          );
        }
      }
    };

    kernel.setTransformersModuleForTest(mockMod);

    const embedSession = await kernel.getEmbedPipeline();
    assert.ok(embedSession, 'embed pipeline must initialize via CPU fallback');
    assert.strictEqual(getSupportedCalls, 1, 'getSupportedDevices() should be queried once');

    // Verify meta-tokens ('auto', 'gpu') were excluded and deduplicated
    const embedDevices = initCalls.map((c) => c.device);
    assert.deepStrictEqual(embedDevices, ['cuda', 'dml', 'cpu']);

    // Verify probe tensors and failed dml model were disposed
    assert.ok(disposalLog.includes('embed:dml:model'), 'failed probe model must be disposed');
    assert.ok(disposalLog.includes('embed:input'), 'probe input tensors must be disposed');
    assert.ok(disposalLog.includes('embed:out'), 'probe output tensors must be disposed');

    // Verify diagnostics in getRuntimeStatus()
    const statusAfterEmbed = kernel.getRuntimeStatus();
    assert.strictEqual(statusAfterEmbed.executionProvider.selected, 'cpu');
    assert.deepStrictEqual(statusAfterEmbed.executionProvider.supportedDevices, ['cuda', 'auto', 'gpu', 'dml', 'cpu']);
    assert.deepStrictEqual(statusAfterEmbed.executionProvider.attempted, ['cuda', 'dml', 'cpu']);
    assert.strictEqual(statusAfterEmbed.executionProvider.fallbackReasons.length, 2);
    assert.deepStrictEqual(statusAfterEmbed.executionProvider.fallbackReasons[0], {
      pipeline: 'embed',
      device: 'cuda',
      stage: 'init',
      error: 'CUDA driver missing'
    });
    assert.strictEqual(statusAfterEmbed.executionProvider.fallbackReasons[1].pipeline, 'embed');
    assert.strictEqual(statusAfterEmbed.executionProvider.fallbackReasons[1].device, 'dml');
    assert.strictEqual(statusAfterEmbed.executionProvider.fallbackReasons[1].stage, 'inference');
    assert.strictEqual(statusAfterEmbed.executionProvider.embed.selected, 'cpu');
    assert.deepStrictEqual(statusAfterEmbed.executionProvider.embed.attempted, ['cuda', 'dml', 'cpu']);
    assert.strictEqual(statusAfterEmbed.executionProvider.embed.fallbackReasons.length, 2);
    assert.deepStrictEqual(statusAfterEmbed.executionProvider.rerank, {
      selected: null,
      attempted: [],
      fallbackReasons: []
    });

    // Rerank must reuse cached sibling selected device ('cpu') directly without re-probing cuda/dml
    initCalls.length = 0;
    const rerankSession = await kernel.getRerankPipeline();
    assert.ok(rerankSession, 'rerank pipeline must initialize');
    assert.strictEqual(getSupportedCalls, 1, 'getSupportedDevices() must not be repeated on rerank');
    assert.deepStrictEqual(initCalls.map((c) => c.device), ['cpu']);
    const statusAfterRerank = kernel.getRuntimeStatus();
    assert.strictEqual(statusAfterRerank.executionProvider.selected, 'cpu');
    assert.strictEqual(statusAfterRerank.executionProvider.rerank.selected, 'cpu');
    assert.deepStrictEqual(statusAfterRerank.executionProvider.rerank.attempted, ['cpu']);
    assert.deepStrictEqual(statusAfterRerank.executionProvider.rerank.fallbackReasons, []);

    console.log('  ✓ EP discovery, meta-token filtering, init/inference fallback, disposal, and caching verified');
  } finally {
    if (prevCI === undefined) delete process.env.CI;
    else process.env.CI = prevCI;
  }
}

async function testSharedFallbackWhenRerankFailsOnCachedAccelerator(): Promise<void> {
  console.log('\n=== 2. Shared Embed + Rerank Fallback When Cached Accelerator Fails on Rerank ===');
  await kernel.resetPipelinesForTest();
  kernel.resetExecutionProviderStateForTests();

  const disposalLog: string[] = [];
  const rerankDevices: string[] = [];

  const mockMod = {
    env: {
      cacheDir: null,
      allowRemoteModels: false,
      allowLocalModels: true,
      backends: {
        onnx: {
          getSupportedDevices: () => ['cuda', 'cpu']
        }
      }
    },
    AutoTokenizer: {
      from_pretrained: async () => () => ({
        input_ids: { dispose: () => { disposalLog.push('probe:input'); } }
      })
    },
    AutoModel: {
      from_pretrained: async (_repo: string, opts: { device: string }) => Object.assign(
        async () => makeProbeTensors('embed', disposalLog, true).outMap,
        { dispose: async () => { disposalLog.push(`embed:${opts.device}:model`); } }
      )
    },
    AutoModelForSequenceClassification: {
      from_pretrained: async (_repo: string, opts: { device: string }) => {
        rerankDevices.push(opts.device);
        if (opts.device === 'cuda') {
          return Object.assign(
            async () => { throw new Error('CUDA kernel unsupported for sequence classification'); },
            { dispose: async () => { disposalLog.push('rerank:cuda:model'); } }
          );
        }
        return Object.assign(
          async () => makeProbeTensors('rerank', disposalLog, true).outMap,
          { dispose: async () => { disposalLog.push('rerank:cpu:model'); } }
        );
      }
    }
  };

  kernel.setTransformersModuleForTest(mockMod);

  await kernel.getEmbedPipeline();
  const statusAfterEmbed = kernel.getRuntimeStatus();
  assert.strictEqual(statusAfterEmbed.executionProvider.selected, 'cuda');
  assert.strictEqual(statusAfterEmbed.executionProvider.embed.selected, 'cuda');
  assert.deepStrictEqual(statusAfterEmbed.executionProvider.embed.attempted, ['cuda']);
  assert.strictEqual(statusAfterEmbed.executionProvider.rerank.selected, null);

  await kernel.getRerankPipeline();
  assert.deepStrictEqual(rerankDevices, ['cuda', 'cpu']);
  assert.ok(disposalLog.includes('rerank:cuda:model'), 'failed rerank cuda model must be disposed');

  const status = kernel.getRuntimeStatus();
  assert.strictEqual(status.executionProvider.embed.selected, 'cuda', 'embed selected provider must remain cuda');
  assert.strictEqual(status.executionProvider.rerank.selected, 'cpu', 'rerank selected provider must fall back to cpu');
  assert.strictEqual(status.executionProvider.selected, 'mixed', 'compatibility selected must report mixed');
  assert.deepStrictEqual(status.executionProvider.embed.attempted, ['cuda']);
  assert.deepStrictEqual(status.executionProvider.rerank.attempted, ['cuda', 'cpu']);
  assert.deepStrictEqual(status.executionProvider.attempted, ['cuda', 'cpu']);
  assert.deepStrictEqual(status.executionProvider.embed.fallbackReasons, []);
  assert.strictEqual(status.executionProvider.fallbackReasons.length, 1);
  assert.deepStrictEqual(status.executionProvider.fallbackReasons[0], {
    pipeline: 'rerank',
    device: 'cuda',
    stage: 'inference',
    error: 'CUDA kernel unsupported for sequence classification'
  });
  assert.deepStrictEqual(status.executionProvider.rerank.fallbackReasons, status.executionProvider.fallbackReasons);

  console.log('  ✓ per-pipeline fallback kept embed=cuda, rerank=cpu, compatibility=mixed');
}

async function testMissingOrThrowingGetSupportedDevicesFallsBackToCpu(): Promise<void> {
  console.log('\n=== 3. Missing / Throwing getSupportedDevices() Falls Back to CPU ===');
  await kernel.resetPipelinesForTest();
  kernel.resetExecutionProviderStateForTests();

  const devicesTried: string[] = [];
  const mockMod = {
    env: {
      cacheDir: null,
      allowRemoteModels: false,
      allowLocalModels: true,
      backends: {
        onnx: {
          getSupportedDevices: () => { throw new Error('EP query unsupported'); }
        }
      }
    },
    AutoTokenizer: {
      from_pretrained: async () => () => ({})
    },
    AutoModel: {
      from_pretrained: async (_repo: string, opts: { device: string }) => {
        devicesTried.push(opts.device);
        return Object.assign(
          async () => makeProbeTensors('embed', [], true).outMap,
          { dispose: async () => {} }
        );
      }
    }
  };

  kernel.setTransformersModuleForTest(mockMod);
  await kernel.getEmbedPipeline();
  assert.deepStrictEqual(devicesTried, ['cpu']);
  assert.strictEqual(kernel.getRuntimeStatus().executionProvider.selected, 'cpu');
  assert.deepStrictEqual(kernel.getRuntimeStatus().executionProvider.supportedDevices, ['cpu']);

  console.log('  ✓ throwing getSupportedDevices() safely fell back to cpu');
}

async function testAsyncGetSupportedDevices(): Promise<void> {
  console.log('\n=== 4. Async getSupportedDevices() Support ===');
  await kernel.resetPipelinesForTest();
  kernel.resetExecutionProviderStateForTests();

  const devicesTried: string[] = [];
  const mockMod = {
    env: {
      cacheDir: null,
      allowRemoteModels: false,
      allowLocalModels: true,
      backends: {
        onnx: {
          getSupportedDevices: async () => ['cuda', 'cpu']
        }
      }
    },
    AutoTokenizer: {
      from_pretrained: async () => () => ({
        input_ids: { dispose: () => {} }
      })
    },
    AutoModel: {
      from_pretrained: async (_repo: string, opts: { device: string }) => {
        devicesTried.push(opts.device);
        return Object.assign(
          async () => makeProbeTensors('embed', [], true).outMap,
          { dispose: async () => {} }
        );
      }
    }
  };

  kernel.setTransformersModuleForTest(mockMod);
  await kernel.getEmbedPipeline();
  assert.deepStrictEqual(devicesTried, ['cuda']);
  const status = kernel.getRuntimeStatus();
  assert.strictEqual(status.executionProvider.selected, 'cuda');
  assert.deepStrictEqual(status.executionProvider.supportedDevices, ['cuda', 'cpu']);

  console.log('  ✓ async getSupportedDevices() discovered and selected cuda identically to sync');
}

async function testCiSkipsDmlAndSelectsCpu(): Promise<void> {
  console.log('\n=== 5. CI Environment Skips DirectML (dml) in Favor of CPU ===');
  const prevCI = process.env.CI;
  process.env.CI = '1';
  try {
    await kernel.resetPipelinesForTest();
    kernel.resetExecutionProviderStateForTests();

    const devicesTried: string[] = [];
    const mockMod = {
      env: {
        cacheDir: null,
        allowRemoteModels: false,
        allowLocalModels: true,
        backends: {
          onnx: {
            getSupportedDevices: () => ['dml', 'DML', 'cpu']
          }
        }
      },
      AutoTokenizer: {
        from_pretrained: async () => () => ({
          input_ids: { dispose: () => {} }
        })
      },
      AutoModel: {
        from_pretrained: async (_repo: string, opts: { device: string }) => {
          devicesTried.push(opts.device);
          return Object.assign(
            async () => makeProbeTensors('embed', [], true).outMap,
            { dispose: async () => {} }
          );
        }
      }
    };

    kernel.setTransformersModuleForTest(mockMod);
    await kernel.getEmbedPipeline();
    assert.deepStrictEqual(devicesTried, ['cpu']);
    assert.strictEqual(kernel.getRuntimeStatus().executionProvider.selected, 'cpu');
    console.log('  ✓ dml skipped in favor of cpu when process.env.CI is truthy');
  } finally {
    if (prevCI === undefined) delete process.env.CI;
    else process.env.CI = prevCI;
  }
}

async function testSlowNonCpuProbeFallsBackToCpu(): Promise<void> {
  console.log('\n=== 6. Slow Non-CPU Provider Probe (>500ms) Falls Back to CPU ===');
  await kernel.resetPipelinesForTest();
  kernel.resetExecutionProviderStateForTests();

  const devicesTried: string[] = [];
  const disposalLog: string[] = [];
  const mockMod = {
    env: {
      cacheDir: null,
      allowRemoteModels: false,
      allowLocalModels: true,
      backends: {
        onnx: {
          getSupportedDevices: () => ['cuda', 'cpu']
        }
      }
    },
    AutoTokenizer: {
      from_pretrained: async () => () => ({
        input_ids: { dispose: () => { disposalLog.push('embed:input'); } }
      })
    },
    AutoModel: {
      from_pretrained: async (_repo: string, opts: { device: string }) => {
        devicesTried.push(opts.device);
        if (opts.device === 'cuda') {
          return Object.assign(
            async () => {
              await new Promise((resolve) => setTimeout(resolve, 550));
              return makeProbeTensors('embed', disposalLog, true).outMap;
            },
            { dispose: async () => { disposalLog.push('embed:cuda:model'); } }
          );
        }
        return Object.assign(
          async () => makeProbeTensors('embed', disposalLog, true).outMap,
          { dispose: async () => { disposalLog.push('embed:cpu:model'); } }
        );
      }
    }
  };

  kernel.setTransformersModuleForTest(mockMod);
  await kernel.getEmbedPipeline();
  assert.deepStrictEqual(devicesTried, ['cuda', 'cpu']);
  assert.ok(disposalLog.includes('embed:cuda:model'), 'slow cuda model must be disposed');

  const status = kernel.getRuntimeStatus();
  assert.strictEqual(status.executionProvider.selected, 'cpu');
  assert.strictEqual(status.executionProvider.embed.selected, 'cpu');
  assert.strictEqual(status.executionProvider.fallbackReasons.length, 1);
  assert.strictEqual(status.executionProvider.fallbackReasons[0].pipeline, 'embed');
  assert.strictEqual(status.executionProvider.fallbackReasons[0].device, 'cuda');
  assert.strictEqual(status.executionProvider.fallbackReasons[0].stage, 'inference');
  assert.match(
    status.executionProvider.fallbackReasons[0].error,
    /Provider 'cuda' probe took \d+ms \(>500ms\); falling back to CPU/
  );

  console.log('  ✓ slow non-CPU probe (>500ms) disposed model and fell back to cpu');
}

async function testReverseDivergentFallbackAndDisposalReset(): Promise<void> {
  console.log('\n=== 7. Reverse Divergent Fallback, Attribution & Disposal/Reset ===');
  const prevCI = process.env.CI;
  delete process.env.CI;
  try {
    await kernel.resetPipelinesForTest();
    kernel.resetExecutionProviderStateForTests();

    const embedDevices: string[] = [];
    const rerankDevices: string[] = [];
    const disposalLog: string[] = [];
    const mockMod = {
      env: {
        cacheDir: null, allowRemoteModels: false, allowLocalModels: true,
        backends: { onnx: { getSupportedDevices: () => ['dml', 'cuda', 'cpu'] } }
      },
      AutoTokenizer: {
        from_pretrained: async () => () => ({ input_ids: { dispose: () => {} } })
      },
      AutoModelForSequenceClassification: {
        from_pretrained: async (_repo: string, opts: { device: string }) => {
          rerankDevices.push(opts.device);
          if (opts.device === 'dml') throw new Error('DirectML runtime unavailable');
          return Object.assign(
            async () => makeProbeTensors('rerank', disposalLog, true).outMap,
            { dispose: async () => { disposalLog.push(`rerank:${opts.device}:model`); } }
          );
        }
      },
      AutoModel: {
        from_pretrained: async (_repo: string, opts: { device: string }) => {
          embedDevices.push(opts.device);
          if (opts.device === 'dml') throw new Error('DirectML unsupported for embedder');
          if (opts.device === 'cuda') {
            return Object.assign(
              async () => { throw new Error('CUDA OOM for embedder'); },
              { dispose: async () => { disposalLog.push('embed:cuda:model'); } }
            );
          }
          return Object.assign(
            async () => makeProbeTensors('embed', disposalLog, true).outMap,
            { dispose: async () => { disposalLog.push('embed:cpu:model'); } }
          );
        }
      }
    };

    kernel.setTransformersModuleForTest(mockMod);
    await kernel.getRerankPipeline();
    assert.deepStrictEqual(rerankDevices, ['dml', 'cuda']);
    assert.strictEqual(kernel.getRuntimeStatus().executionProvider.selected, 'cuda');

    await kernel.getEmbedPipeline();
    assert.deepStrictEqual(embedDevices, ['cuda', 'dml', 'cpu'], 'embed should hint sibling cuda before dml');

    const mixed = kernel.getRuntimeStatus().executionProvider;
    assert.strictEqual(mixed.selected, 'mixed');
    assert.strictEqual(mixed.rerank.selected, 'cuda');
    assert.deepStrictEqual(mixed.rerank.attempted, ['dml', 'cuda']);
    assert.deepStrictEqual(mixed.rerank.fallbackReasons, [
      { pipeline: 'rerank', device: 'dml', stage: 'init', error: 'DirectML runtime unavailable' }
    ]);
    assert.strictEqual(mixed.embed.selected, 'cpu');
    assert.deepStrictEqual(mixed.embed.attempted, ['cuda', 'dml', 'cpu']);
    assert.deepStrictEqual(mixed.embed.fallbackReasons, [
      { pipeline: 'embed', device: 'cuda', stage: 'inference', error: 'CUDA OOM for embedder' },
      { pipeline: 'embed', device: 'dml', stage: 'init', error: 'DirectML unsupported for embedder' }
    ]);
    assert.deepStrictEqual(mixed.attempted, ['cuda', 'dml', 'cpu']);
    assert.deepStrictEqual(mixed.fallbackReasons.map((f: { pipeline: string; device: string }) => `${f.pipeline}:${f.device}`), [
      'rerank:dml', 'embed:cuda', 'embed:dml'
    ]);

    await kernel.disposePipelines();
    assert.strictEqual(kernel.hasLoadedPipelines(), false);
    const disposedStatus = kernel.getRuntimeStatus();
    assert.strictEqual(disposedStatus.embedModel.loaded, false);
    assert.strictEqual(disposedStatus.rerankModel.loaded, false);
    assert.strictEqual(disposedStatus.executionProvider.selected, null);
    assert.strictEqual(disposedStatus.executionProvider.embed.selected, null);
    assert.strictEqual(disposedStatus.executionProvider.rerank.selected, null);

    await kernel.disposePipelines();
    assert.strictEqual(kernel.getRuntimeStatus().executionProvider.selected, null);

    kernel.resetExecutionProviderStateForTests();
    assert.deepStrictEqual(kernel.getRuntimeStatus().executionProvider, {
      selected: null,
      supportedDevices: null,
      attempted: [],
      fallbackReasons: [],
      embed: { selected: null, attempted: [], fallbackReasons: [] },
      rerank: { selected: null, attempted: [], fallbackReasons: [] }
    });
    console.log('  ✓ reverse divergent fallback, chronological attribution, disposePipelines(), and reset verified');
  } finally {
    if (prevCI === undefined) delete process.env.CI;
    else process.env.CI = prevCI;
  }
}

async function testDoctorFormattingForPerPipelineEpStates(): Promise<void> {
  console.log('\n=== 8. Doctor ONNX Compute Mode Formatting ===');
  await kernel.resetPipelinesForTest();
  kernel.resetExecutionProviderStateForTests();

  const recordCalls: Array<{ component: string; status: string; details: string }> = [];
  const ctx = {
    record: (component: string, status: string, details: string) => recordCalls.push({ component, status, details }),
    incrementRepairs: () => {},
    markError: () => {}
  };

  checkOnnxComputeMode(ctx);
  assert.strictEqual(recordCalls.length, 1);
  assert.strictEqual(recordCalls[0].component, 'ONNX Compute Mode');
  assert.strictEqual(recordCalls[0].status, 'HEALTHY');
  assert.ok(recordCalls[0].details.includes('executionProvider=cpu (lazy runtime selection)'), recordCalls[0].details);

  const mockMod = {
    env: {
      cacheDir: null, allowRemoteModels: false, allowLocalModels: true,
      backends: { onnx: { getSupportedDevices: () => ['cuda', 'cpu'] } }
    },
    AutoTokenizer: { from_pretrained: async () => () => ({ input_ids: { dispose: () => {} } }) },
    AutoModel: {
      from_pretrained: async () => Object.assign(
        async () => makeProbeTensors('embed', [], true).outMap,
        { dispose: async () => {} }
      )
    },
    AutoModelForSequenceClassification: {
      from_pretrained: async (_repo: string, opts: { device: string }) => {
        if (opts.device === 'cuda') {
          return Object.assign(async () => { throw new Error('cuda unsupported'); }, { dispose: async () => {} });
        }
        return Object.assign(async () => makeProbeTensors('rerank', [], true).outMap, { dispose: async () => {} });
      }
    }
  };

  kernel.setTransformersModuleForTest(mockMod);
  await kernel.getEmbedPipeline();
  await kernel.getRerankPipeline();

  recordCalls.length = 0;
  checkOnnxComputeMode(ctx);
  assert.strictEqual(recordCalls.length, 1);
  assert.strictEqual(recordCalls[0].status, 'HEALTHY');
  assert.ok(recordCalls[0].details.includes('executionProvider=mixed'), recordCalls[0].details);
  assert.ok(recordCalls[0].details.includes('embed=cuda'), recordCalls[0].details);
  assert.ok(recordCalls[0].details.includes('rerank=cpu (fallback: cuda:inference)'), recordCalls[0].details);

  const cleanMatching = formatOnnxComputeModeDetail({
    semanticStatus: 'available',
    executionProvider: {
      selected: 'cuda',
      embed: { selected: 'cuda', attempted: ['cuda'], fallbackReasons: [] },
      rerank: { selected: 'cuda', attempted: ['cuda'], fallbackReasons: [] }
    },
    reason: 'ready (local bundled ONNX)'
  });
  assert.strictEqual(cleanMatching, 'semantic=available, executionProvider=cuda (ready (local bundled ONNX))');
  console.log('  ✓ doctor formatting verified for lazy, matching, and divergent/fallback EP states');
}

async function run(): Promise<void> {
  console.log('Running test_onnx_provider_selection (Issue #74 / #82)...');
  const prevBundledDir = process.env.KONOHA_BUNDLED_MODELS_DIR;
  const dummyDir = createDummyBundledModelsDir();
  process.env.KONOHA_BUNDLED_MODELS_DIR = dummyDir;

  try {
    await testEpDiscoveryAndFallbackToCpu();
    await testSharedFallbackWhenRerankFailsOnCachedAccelerator();
    await testMissingOrThrowingGetSupportedDevicesFallsBackToCpu();
    await testAsyncGetSupportedDevices();
    await testCiSkipsDmlAndSelectsCpu();
    await testSlowNonCpuProbeFallsBackToCpu();
    await testReverseDivergentFallbackAndDisposalReset();
    await testDoctorFormattingForPerPipelineEpStates();
    console.log('\nAll test_onnx_provider_selection checks passed!');
  } finally {
    await kernel.resetPipelinesForTest();
    kernel.resetExecutionProviderStateForTests();
    if (prevBundledDir === undefined) delete process.env.KONOHA_BUNDLED_MODELS_DIR;
    else process.env.KONOHA_BUNDLED_MODELS_DIR = prevBundledDir;
    rmSyncWithRetry(dummyDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
