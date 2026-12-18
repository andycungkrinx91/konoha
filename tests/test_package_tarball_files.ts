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
test("pnpm pack excludes docs/ and preserves dist/bin/cli.js, apps/web/build, src/templates/skills, and bundles only gpt-tokenizer", () => {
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

  // Issue #73: only the patched `gpt-tokenizer` package is bundled so consumers
  // across npm/pnpm/npx receive it with `src/scraper` already removed.
  assert.deepStrictEqual(
    pkg.bundleDependencies,
    ["gpt-tokenizer"],
    "package.json must bundle only gpt-tokenizer"
  );
  const bundledRootPkgs = [...new Set(
    paths
      .filter((p) => p.startsWith("node_modules/"))
      .map((p) => p.split("/")[1])
      .filter(Boolean)
  )];
  assert.deepStrictEqual(
    bundledRootPkgs,
    ["gpt-tokenizer"],
    `tarball must only bundle gpt-tokenizer under node_modules/, found: ${bundledRootPkgs.join(", ")}`
  );
  assert.strictEqual(
    paths.some((p) => p.startsWith("node_modules/gpt-tokenizer/src/scraper")),
    false,
    "tarball must not ship gpt-tokenizer/src/scraper"
  );
  assert.strictEqual(
    paths.some((p) => p.includes("Sh33tJ5")),
    false,
    "tarball must not carry the cfb seed artifact"
  );

  // The OOXML writers are native, so no workbook or deck library may reach the tarball:
  // their browser bundles carry a `setImmediate` polyfill that is `new Function(""+e)`.
  for (const dead of [
    "node_modules/pptxgenjs/",
    "node_modules/xlsx-populate/",
    "node_modules/jszip/",
    "node_modules/image-size/",
  ]) {
    assert.strictEqual(
      paths.filter((p) => p.startsWith(dead)).length,
      0,
      `tarball must not ship ${dead}: dead weight carrying an eval sink`
    );
  }

  // Only gpt-tokenizer is redistributed (patched via patches/gpt-tokenizer@4.1.0.patch),
  // so NOTICE must attribute gpt-tokenizer accurately and must not name retired packages.
  assert.ok(paths.includes("NOTICE"), "tarball must ship NOTICE");
  assert.ok(paths.includes("LICENSE"), "tarball must ship LICENSE");
  const notice = fs.readFileSync(path.join(root, "NOTICE"), "utf8");
  for (const retired of ["adler-32", "cfb", "crc-32"]) {
    assert.strictEqual(
      new RegExp(`^\\s*${retired}\\s`, "m").test(notice),
      false,
      `NOTICE must not attribute ${retired}: it is no longer redistributed`
    );
  }
  assert.ok(notice.includes("gpt-tokenizer 4.1.0"), "NOTICE must attribute bundled gpt-tokenizer 4.1.0");
  assert.ok(notice.includes("Bazyli Brzoska"), "NOTICE must preserve gpt-tokenizer copyright holder");
  assert.ok(/No other third-party package is bundled/i.test(notice), "NOTICE must state no other third-party package is redistributed");
  assert.ok(notice.includes("MIT"), "NOTICE must name the MIT license Konoha itself ships under");
  assert.strictEqual(
    /\b(LGPL-3\.0-or-later|LGPL-2\.1|GPL-2\.0|GPL-3\.0|MPL-2\.0|AGPL-3\.0|SSPL-1\.0)\b/.test(notice),
    false,
    "NOTICE ships in the published tarball and must not list non-redistributed copyleft SPDX identifiers (causes Socket/SPDX scanners to misclassify konoha-mcp itself)"
  );
});
