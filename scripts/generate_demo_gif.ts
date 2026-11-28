#!/usr/bin/env node
/** Redirect wrapper to the authentic demo WebP/GIF generator (defaults to .webp; pass --gif for GIF). */
'use strict';

const path = require('path');
const { spawn } = require('child_process');

const target = path.join(__dirname, 'generate_real_demo_gifs.ts');
const child = spawn(process.execPath, [target, ...process.argv.slice(2)], {
  stdio: 'inherit',
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
  } else {
    process.exit(code == null ? 1 : code);
  }
});
