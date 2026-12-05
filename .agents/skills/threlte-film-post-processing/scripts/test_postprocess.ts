/**
 * test_postprocess.ts
 * Validates post-processing pass sequence dependencies and ensures terminal OutputPass.
 */

const EXPECTED_PASS_SEQUENCE = [
  'RenderPass',
  'SelectiveBloomPass',
  'ChromaticAberrationPass',
  'FilmGrainPass',
  'LUTPass',
  'OutputPass'
] as const;

function validatePassOrder(passes: readonly string[]): string[] {
  const issues: string[] = [];

  if (passes.length === 0) {
    issues.push('Pass chain is empty');
    return issues;
  }

  if (passes[0] !== 'RenderPass') {
    issues.push(`Initial pass must be RenderPass, received: ${passes[0]}`);
  }

  if (passes[passes.length - 1] !== 'OutputPass') {
    issues.push(`Terminal pass must be OutputPass for sRGB conversion, received: ${passes[passes.length - 1]}`);
  }

  // Ensure Bloom precedes ChromaticAberration
  const bloomIdx = passes.indexOf('SelectiveBloomPass');
  const chromaIdx = passes.indexOf('ChromaticAberrationPass');
  if (bloomIdx !== -1 && chromaIdx !== -1 && bloomIdx > chromaIdx) {
    issues.push('SelectiveBloomPass must precede optical ChromaticAberrationPass');
  }

  return issues;
}

function runSelfTest(): void {
  const issues = validatePassOrder(EXPECTED_PASS_SEQUENCE);
  if (issues.length > 0) {
    console.error('Pass order validation failed:', issues);
    process.exit(1);
  }

  console.log('Post-processing pass order verification passed: 0 errors.');
}

if (require.main === module) {
  runSelfTest();
}

module.exports = { validatePassOrder, runSelfTest };
