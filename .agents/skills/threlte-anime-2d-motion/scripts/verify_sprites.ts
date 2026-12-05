#!/usr/bin/env node
'use strict';

/**
 * Validates sprite sheet configuration parameters and frame grid invariants.
 * Ensures power-of-two dimensions and uniform frame bounding boxes.
 */

const assert = require('node:assert');

interface SpriteSheetConfig {
  cols: number;
  rows: number;
  frameCount: number;
  fps: number;
  textureWidth?: number;
  textureHeight?: number;
}

interface SpriteValidationResult {
  totalFrames: number;
  isPOT: boolean;
  frameWidth?: number;
  frameHeight?: number;
}

function isPowerOfTwo(val: number): boolean {
  return (val & (val - 1)) === 0 && val > 0;
}

function validateSpriteSheetConfig(config: SpriteSheetConfig): SpriteValidationResult {
  assert.ok(config.cols > 0, 'Sprite columns must be greater than 0');
  assert.ok(config.rows > 0, 'Sprite rows must be greater than 0');
  assert.ok(config.fps > 0 && config.fps <= 120, 'Sprite FPS must be between 1 and 120');

  const totalFrames = config.cols * config.rows;
  assert.ok(config.frameCount <= totalFrames, 'Frame count cannot exceed total cells in grid');

  if (config.textureWidth && config.textureHeight) {
    const potWidth = isPowerOfTwo(config.textureWidth);
    const potHeight = isPowerOfTwo(config.textureHeight);
    return {
      totalFrames,
      isPOT: potWidth && potHeight,
      frameWidth: config.textureWidth / config.cols,
      frameHeight: config.textureHeight / config.rows
    };
  }

  return { totalFrames, isPOT: false };
}

function runVerification(): void {
  const sampleConfig: SpriteSheetConfig = {
    cols: 8,
    rows: 4,
    frameCount: 30,
    fps: 24,
    textureWidth: 2048,
    textureHeight: 1024
  };

  const result = validateSpriteSheetConfig(sampleConfig);
  assert.strictEqual(result.totalFrames, 32);
  assert.strictEqual(result.isPOT, true);
  assert.strictEqual(result.frameWidth, 256);
  assert.strictEqual(result.frameHeight, 256);

  console.log('✓ Threlte 2D sprite configuration verified successfully.');
}

if (require.main === module) {
  runVerification();
}

module.exports = { validateSpriteSheetConfig, isPowerOfTwo };
