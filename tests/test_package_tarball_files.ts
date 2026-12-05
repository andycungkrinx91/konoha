const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

function packWithoutLeavingBridge(root, pack) {
  const bridgePath = path.join(root, "bin", "cli.js");
  const previousBridge = fs.existsSync(bridgePath)
    ? { content: fs.readFileSync(bridgePath), mode: fs.statSync(bridgePath).mode & 0o777 }
    : null;
  try {
    return pack();
  } finally {
    if (previousBridge) {
      fs.writeFileSync(bridgePath, previousBridge.content, { mode: previousBridge.mode });
    } else {
      const { cleanupPackBridge } = require("../scripts/pack_v25_bridge.ts");
      cleanupPackBridge(root);
    }
  }
}

// `pnpm pack` is what publishes (see .github/workflows/publish.yml), and it is
// also the only packer that reads a pnpm symlink tree once bundleDependencies is
// set: `npm pack` aborts there with "Exit handler never called", which is an npm
// defect, not a packaging failure. Assert against the tool that ships.
test("pnpm pack excludes docs/ and preserves dist/bin/cli.js, apps/web/build, src/templates/skills, bundled cfb", () => {
  const root = path.resolve(__dirname, "..");
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

  assert.ok(Array.isArray(pkg.files), "package.json must have files array");
  assert.strictEqual(pkg.files.includes("docs/"), false, "package.json files array must not include docs/");
  assert.ok(pkg.repository && pkg.repository.url, "repository.url must be set");

  const bridgePath = path.join(root, "bin", "cli.js");
  const bridgeExisted = fs.existsSync(bridgePath);
  const out = packWithoutLeavingBridge(root, () => execSync("pnpm pack --dry-run --json", {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  }));
  if (!bridgeExisted) {
    assert.strictEqual(fs.existsSync(bridgePath), false, "pack dry-run must not leave its generated bin/cli.js bridge");
  }
  // `prepack` runs the TypeScript build, and npm prints a `> pkg@ver script`
  // banner for every lifecycle hook before the JSON. Slice from the first `{`
  // so the assertion is about the tarball, not about npm's logging.
  const jsonStart = out.indexOf('{');
  assert.notStrictEqual(jsonStart, -1, `pnpm pack --json produced no JSON:\n${out.slice(0, 400)}`);
  const packed = JSON.parse(out.slice(jsonStart));
  const paths = packed.files.map((f) => f.path);

  // Ship only the 8 required quantized ONNX files (config, tokenizer,
  // tokenizer_config, and onnx/model_quantized.onnx for both models) so users
  // run offline without Hugging Face downloads while keeping the tarball well
  // below the ~200 MB npm registry 413 limit (model.onnx duplicates and
  // model_q4/fp16/int8/uint8/bnb4/q4f16 exports stay excluded).
  const expectedModelFiles = [
    "assets/models/Xenova/ms-marco-MiniLM-L-6-v2/config.json",
    "assets/models/Xenova/ms-marco-MiniLM-L-6-v2/onnx/model_quantized.onnx",
    "assets/models/Xenova/ms-marco-MiniLM-L-6-v2/tokenizer.json",
    "assets/models/Xenova/ms-marco-MiniLM-L-6-v2/tokenizer_config.json",
    "assets/models/onnx-community/granite-embedding-97m-multilingual-r2-ONNX/config.json",
    "assets/models/onnx-community/granite-embedding-97m-multilingual-r2-ONNX/onnx/model_quantized.onnx",
    "assets/models/onnx-community/granite-embedding-97m-multilingual-r2-ONNX/tokenizer.json",
    "assets/models/onnx-community/granite-embedding-97m-multilingual-r2-ONNX/tokenizer_config.json",
  ];
  const packedModels = paths.filter((p) => p.startsWith("assets/models/")).sort();
  for (const requiredModelFile of expectedModelFiles) {
    assert.ok(packedModels.includes(requiredModelFile), `tarball must include ${requiredModelFile}`);
  }
  const disallowedModels = packedModels.filter(
    (p) => !expectedModelFiles.includes(p) && !p.endsWith("/README.md")
  );
  assert.deepStrictEqual(
    disallowedModels,
    [],
    "tarball must not ship duplicate model.onnx, alternate ONNX exports, or HF cache/gitattributes"
  );

  assert.strictEqual(
    paths.filter((p) => p.startsWith("docs/")).length,
    0,
    "tarball must contain 0 docs/ paths"
  );

  for (const required of ["dist/bin/cli.js", "apps/web/build", "src/templates/skills"]) {
    assert.ok(paths.some((p) => p.startsWith(required)), `tarball must preserve ${required}`);
  }

  // The patched cfb only reaches users inside the tarball: without it, or with
  // the upstream Sh33tJ5 payload, XLSX output regresses on every install.
  assert.ok(paths.some((p) => p.startsWith("node_modules/cfb/")), "tarball must bundle cfb");
  assert.strictEqual(
    paths.some((p) => p.includes("Sh33tJ5")),
    false,
    "bundled cfb must be the patched build"
  );

  // No patched package may ship a browser bundle. `pptxgenjs/dist/pptxgen.bundle.js` and
  // `jszip/dist/*.js` are webpack/Browserify builds whose `setImmediate` polyfill is
  // `new Function(""+e)`; Konoha loads `dist/pptxgen.cjs.js` and `jszip/lib/index.js`
  // only. A stale node_modules after a patch edit re-ships them, so assert the packed
  // artifact rather than trusting the patch file.
  for (const dead of [
    "node_modules/pptxgenjs/dist/pptxgen.bundle.js",
    "node_modules/pptxgenjs/dist/pptxgen.bundle.js.map",
    "node_modules/xlsx-populate/browser/",
    "node_modules/xlsx-populate/examples/",
    "node_modules/jszip/dist/",
  ]) {
    assert.strictEqual(
      paths.filter((p) => p.startsWith(dead)).length,
      0,
      `tarball must not ship ${dead}: dead weight carrying an eval sink`
    );
  }

  // Bundled dependencies include Apache-2.0 packages (adler-32, cfb, crc-32), so NOTICE
  // must ship with every distribution. The tarball redistributes every bundleDependency plus
  // its transitive closure, so NOTICE must attribute each one and each must carry its own
  // license file, or the distribution reads as relicensing them under Konoha's MIT license.
  assert.ok(paths.includes("NOTICE"), "tarball must ship NOTICE");
  assert.ok(paths.includes("LICENSE"), "tarball must ship LICENSE");
  const notice = fs.readFileSync(path.join(root, "NOTICE"), "utf8");
  const redistributed = [
    "@types/node", "adler-32", "cfb", "crc-32", "image-size", "immediate",
    "inherits", "jszip", "lie", "pako", "pptxgenjs", "readable-stream",
    "safe-buffer", "sax", "setimmediate", "string_decoder", "undici-types",
    "util-deprecate", "xlsx-populate",
  ];
  for (const pkg of redistributed) {
    assert.ok(notice.includes(pkg), `NOTICE must attribute redistributed package ${pkg}`);
    assert.ok(
      paths.some((p) => p.startsWith(`node_modules/${pkg}/`) && /^licen[cs]e/i.test(p.slice(p.lastIndexOf("/") + 1))),
      `node_modules/${pkg} must ship its own license file`
    );
  }
  for (const license of ["Apache-2.0", "MIT", "ISC", "BlueOak-1.0.0"]) {
    assert.ok(notice.includes(license), `NOTICE must name the ${license} license it redistributes under`);
  }
  assert.strictEqual(
    /\b(LGPL-3\.0-or-later|MPL-2\.0|AGPL-3\.0)\b/.test(notice),
    false,
    "NOTICE ships in the published tarball and must not list non-redistributed copyleft SPDX identifiers (causes Socket/SPDX scanners to misclassify konoha-mcp itself)"
  );
});
