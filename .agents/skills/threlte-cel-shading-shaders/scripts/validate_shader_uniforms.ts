/**
 * validate_shader_uniforms.ts
 * Validates uniform declarations and syntax balance in GLSL shader definitions.
 */

const REQUIRED_TOON_UNIFORMS = [
  'uOutlineWidth',
  'uOutlineColor',
  'uBands',
  'uLightDirection'
] as const;

function validateShaderText(shaderCode: string): string[] {
  const issues: string[] = [];

  // Check brace balance
  let openBraces = 0;
  let openParens = 0;
  for (let i = 0; i < shaderCode.length; i++) {
    const ch = shaderCode[i];
    if (ch === '{') openBraces++;
    else if (ch === '}') openBraces--;
    else if (ch === '(') openParens++;
    else if (ch === ')') openParens--;

    if (openBraces < 0) {
      issues.push(`Closing brace without matching opening brace at offset ${i}`);
      break;
    }
    if (openParens < 0) {
      issues.push(`Closing parenthesis without matching opening paren at offset ${i}`);
      break;
    }
  }

  if (openBraces !== 0) {
    issues.push(`Mismatched curly braces: balance delta = ${openBraces}`);
  }
  if (openParens !== 0) {
    issues.push(`Mismatched parentheses: balance delta = ${openParens}`);
  }

  return issues;
}

function verifyUniforms(shaderCode: string, expectedUniforms: readonly string[]): string[] {
  const missing: string[] = [];
  for (const uniform of expectedUniforms) {
    const regex = new RegExp(`uniform\\s+\\w+\\s+${uniform}\\b`);
    if (!regex.test(shaderCode)) {
      missing.push(uniform);
    }
  }
  return missing;
}

function runSelfTest(): void {
  const sampleVertexShader = `
    uniform float uOutlineWidth;
    uniform vec3 uOutlineColor;
    void main() {
      vec3 pos = position + normal * uOutlineWidth;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
    }
  `;

  const sampleFragmentShader = `
    uniform float uBands;
    uniform vec3 uLightDirection;
    void main() {
      gl_FragColor = vec4(1.0);
    }
  `;

  const vIssues = validateShaderText(sampleVertexShader);
  const fIssues = validateShaderText(sampleFragmentShader);

  if (vIssues.length > 0 || fIssues.length > 0) {
    console.error('Shader syntax validation failed:', [...vIssues, ...fIssues]);
    process.exit(1);
  }

  const combinedCode = sampleVertexShader + '\n' + sampleFragmentShader;
  const missingUniforms = verifyUniforms(combinedCode, REQUIRED_TOON_UNIFORMS);

  if (missingUniforms.length > 0) {
    console.error('Missing expected uniforms:', missingUniforms);
    process.exit(1);
  }

  console.log('Shader uniform validation self-test passed: 0 errors.');
}

if (require.main === module) {
  runSelfTest();
}

module.exports = { validateShaderText, verifyUniforms, runSelfTest };
