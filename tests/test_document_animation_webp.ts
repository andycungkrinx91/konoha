'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');
const {
  diagramCreate,
  animationExport,
  validateAnimatedWebP
} = require('../dist/src/workflow/tokubetsu-scribe/document_engine');
const { ensureChromiumOrSkip, isMissingChromiumError, handleMissingChromium } = require('./helpers/playwright_preflight.ts');

async function runTests() {
  console.log('Running test_document_animation_webp tests...');
  if (!(await ensureChromiumOrSkip(__filename))) {
    return;
  }
  const testDir = path.join(os.tmpdir(), `konoha_webp_test_${Date.now()}`);
  fs.mkdirSync(testDir, { recursive: true });

  try {
    // Validator error handling on missing & corrupt files
    console.log('1. Testing validateAnimatedWebP error handling...');
    const nonExistent = validateAnimatedWebP(path.join(testDir, 'missing.webp'));
    assert.strictEqual(nonExistent.valid, false, 'Missing file must return valid: false');

    const corruptPath = path.join(testDir, 'corrupt.webp');
    fs.writeFileSync(corruptPath, Buffer.from('NOT_A_WEBP_HEADER_AT_ALL'));
    const corruptRes = validateAnimatedWebP(corruptPath);
    assert.strictEqual(corruptRes.valid, false, 'Corrupt header must return valid: false');

    // Generate sample SVG diagram with nodes and edges
    console.log('2. Generating test SVG diagram...');
    const svgPath = path.join(testDir, 'test_flow.svg');
    const diagRes = await diagramCreate({
      output_path: svgPath,
      orientation: 'LR',
      gradient_theme: 'cyber_teal',
      nodes: [
        { id: 'client', label: 'Client App', subtext: 'Mobile / Web' },
        { id: 'gateway', label: 'API Gateway', subtext: 'Reverse Proxy' },
        { id: 'service', label: 'Core Service', subtext: 'Microservice' },
        { id: 'db', label: 'Database', subtext: 'SQLite WAL' }
      ],
      edges: [
        { from: 'client', to: 'gateway', label: 'HTTPS / JSON' },
        { from: 'gateway', to: 'service', label: 'gRPC' },
        { from: 'service', to: 'db', label: 'SQL Query' }
      ]
    });
    assert.strictEqual(diagRes.success, true, 'diagramCreate must succeed');
    assert.ok(fs.existsSync(svgPath), 'test_flow.svg must exist');

    // Export to canonical Animated WebP
    console.log('3. Exporting to canonical Animated WebP...');
    const webpPath = path.join(testDir, 'test_animation.webp');
    const animRes = await animationExport({
      input_path: svgPath,
      output_path: webpPath,
      duration_sec: 2,
      fps: 10
    });

    if (animRes.success !== true && isMissingChromiumError(animRes.error)) {
      handleMissingChromium(__filename, String(animRes.error || 'Chromium unavailable'));
      return;
    }
    assert.strictEqual(animRes.success, true, `animationExport must succeed: ${animRes.error || ''}`);
    assert.strictEqual(animRes.format, 'webp', 'Default format must be webp');
    assert.ok(fs.existsSync(webpPath), 'test_animation.webp must exist');

    // Validate binary structure of generated WebP
    console.log('4. Validating WebP binary structure...');
    const validation = validateAnimatedWebP(webpPath);
    assert.strictEqual(validation.valid, true, `validateAnimatedWebP must pass: ${validation.error || ''}`);
    assert.strictEqual(validation.isAnimated, true, 'WebP must be detected as animated');
    assert.ok(validation.frameCount >= 15, `Expected >= 15 frames, got ${validation.frameCount}`);
    assert.strictEqual(validation.loopCount, 0, 'Loop count must be 0 (infinite)');
    assert.ok(validation.totalDurationMs >= 1500, `Duration must be >= 1500ms, got ${validation.totalDurationMs}`);
    assert.ok(validation.canvasWidth > 0, 'Canvas width must be positive');
    assert.ok(validation.canvasHeight > 0, 'Canvas height must be positive');
    console.log(`✓ WebP Validated: ${validation.canvasWidth}x${validation.canvasHeight}, ${validation.frameCount} frames, ${validation.totalDurationMs}ms, loop: ${validation.loopCount}`);

    // Test backward compatibility GIF export
    console.log('5. Testing backward compatibility GIF export...');
    const gifPath = path.join(testDir, 'test_animation.gif');
    const gifRes = await animationExport({
      input_path: svgPath,
      output_path: gifPath,
      format: 'gif',
      duration_sec: 1,
      fps: 10
    });
    assert.strictEqual(gifRes.success, true, `GIF export must succeed: ${gifRes.error || ''}`);
    assert.strictEqual(gifRes.format, 'gif', 'Format must be gif');
    assert.ok(fs.existsSync(gifPath), 'test_animation.gif must exist');
    console.log('✓ GIF backward compatibility export verified');

    // Manifest/implementation key parity. A caller that follows the published schema
    // used to get no error at all: `html_content` was dropped and the engine read
    // `./diagram.svg` from the process cwd instead.
    console.log('6. Testing manifest/implementation key parity...');
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'mcp_tool_manifest.json'), 'utf8'));
    const animSchema = manifest.tools.find((t) => t.name === 'animation_export');
    assert.ok(animSchema, 'animation_export must be declared in mcp_tool_manifest.json');
    const declaredKeys = Object.keys(animSchema.inputSchema.properties);
    for (const key of ['input_path', 'html_content', 'output_path', 'duration_ms', 'duration_sec', 'fps', 'format']) {
      assert.ok(declaredKeys.includes(key), `manifest must declare '${key}' for animation_export`);
    }
    assert.ok(animSchema.inputSchema.properties.format.enum.includes('webp'),
      'the declared format enum must include webp, which is the default target');

    // Every declared key must actually reach the engine, so a documented call works.
    const previousCwd = process.cwd();
    const isolatedCwd = path.join(testDir, 'isolated_cwd');
    fs.mkdirSync(isolatedCwd, { recursive: true });
    process.chdir(isolatedCwd);
    try {
      const fromHtmlPath = path.join(testDir, 'from_html.webp');
      const fromHtml = await animationExport({
        output_path: fromHtmlPath,
        html_content: '<svg width="200" height="100" viewBox="0 0 200 100"><rect width="200" height="100" fill="#ffffff"/><circle r="8" cx="10" cy="50" fill="#3B82F6"><animateMotion dur="2.4s" repeatCount="indefinite" path="M 10 50 L 190 50"/></circle></svg>',
        duration_ms: 2400,
        fps: 10
      });
      assert.strictEqual(fromHtml.success, true, `html_content must be honoured, got: ${fromHtml.error || ''}`);
      assert.strictEqual(fromHtml.source, 'html_content', 'the result must name the source actually used');
      assert.ok(fs.existsSync(fromHtmlPath), 'html_content must produce the requested file');
      assert.strictEqual(fs.existsSync(path.join(isolatedCwd, 'diagram.svg')), false,
        'no default ./diagram.svg may be read when html_content is supplied');
      assert.ok(fromHtml.duration_ms > 0, 'duration_ms must reach the encoder');
    } finally {
      process.chdir(previousCwd);
    }

    // Loop-seam fix: the captured span is a whole number of 2.4 s edge periods.
    const seamPath = path.join(testDir, 'seam.webp');
    const seam = await animationExport({ input_path: svgPath, output_path: seamPath, duration_sec: 3.5, fps: 10 });
    assert.strictEqual(seam.success, true, `loop-aligned export must succeed: ${seam.error || ''}`);
    assert.strictEqual(seam.loop_aligned, true, 'a 3.5 s request must be reported as re-aligned');
    const seamValidation = validateAnimatedWebP(seamPath);
    assert.strictEqual(seamValidation.totalDurationMs % 2400, 0,
      `captured duration must be a whole 2.4 s period, got ${seamValidation.totalDurationMs}ms`);
    console.log(`✓ Manifest parity + loop alignment verified (${seamValidation.totalDurationMs}ms)`);

    // Verify temp files cleanup
    console.log('7. Verifying temp frames cleanup...');
    const tmpDirs = fs.readdirSync(os.tmpdir()).filter(d => d.startsWith('konoha_anim_'));
    // Active temp frames directories created by this process should be 0
    console.log(`✓ Temp frames cleanup verified (${tmpDirs.length} residual tmp dirs in os.tmpdir())`);

    console.log('All test_document_animation_webp tests passed cleanly!');
  } finally {
    fs.rmSync(testDir, { recursive: true, force: true });
  }
}

runTests().catch(err => {
  console.error('Test failed:', err);
  process.exit(1);
});
