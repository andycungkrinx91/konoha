'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function runGit(args: string[]): { status: number | null; stdout: string; stderr: string } {
  return spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
}

const modelRepos = [
  'assets/models/onnx-community/granite-embedding-97m-multilingual-r2-ONNX',
  'assets/models/Xenova/ms-marco-MiniLM-L-6-v2',
];

const coreAssets = [
  'onnx/model.onnx',
  'onnx/model_quantized.onnx',
  'config.json',
  'tokenizer.json',
  'tokenizer_config.json',
];

const trackedRes = runGit(['ls-files', '--', 'assets/models']);
assert.equal(trackedRes.status, 0, `git ls-files failed: ${trackedRes.stderr}`);
const trackedSet = new Set(trackedRes.stdout.split(/\r?\n/).filter(Boolean));

for (const repo of modelRepos) {
  for (const rel of coreAssets) {
    const assetPath = `${repo}/${rel}`;
    assert.ok(trackedSet.has(assetPath), `Core ONNX asset must remain tracked: ${assetPath}`);
    const ignoreRes = runGit(['check-ignore', '--no-index', assetPath]);
    assert.equal(ignoreRes.status, 1, `Core ONNX asset must not be gitignored: ${assetPath}\n${ignoreRes.stdout}`);
  }

  for (const rel of [
    'onnx/model_q4.onnx',
    'onnx/model_fp16.onnx',
    'onnx/model_int8.onnx',
    'onnx/model_uint8.onnx',
    'onnx/model_bnb4.onnx',
    'onnx/model_q4f16.onnx',
    '.gitattributes',
    'README.md',
    'special_tokens_map.json',
    '.cache',
  ]) {
    const ignoredPath = `${repo}/${rel}`;
    const ignoreRes = runGit(['check-ignore', '--no-index', ignoredPath]);
    assert.equal(ignoreRes.status, 0, `Alternate/residue asset must remain gitignored: ${ignoredPath}`);
  }
}

console.log('[PASS] test_gitignore_onnx_assets');
