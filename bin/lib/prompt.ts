
/**
 * bin/lib/prompt.js — Interactive Terminal Prompts, Spinners & File Helpers.
 *
 * Provides:
 * - Readline lifecycle: askQuestion, closeReadline, isCancel, confirmPrompt
 * - TTY animated spinners & KonohaProgressBar
 * - Safe file operation helpers: fileExists, ensureDir, copyFile, checkPython
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { C, log } = require('./format');
const platform = require('@konoha/kernel');

interface ReadlineLike {
  question: (query: string, cb: (answer: string) => void) => void;
  close: () => void;
  once?: (event: string, listener: () => void) => void;
  removeListener?: (event: string, listener: () => void) => void;
}

let rlInstance: ReadlineLike | null = null;

function getReadlineInterface() {
  if (!rlInstance) {
    rlInstance = readline.createInterface({
      input: process.stdin,
      output: process.stdout
    });
  }
  return rlInstance;
}

function setupRawEscape(onEscape: () => void): () => void {
  const wasRaw = Boolean(process.stdin?.isRaw);
  if (process.stdin && !wasRaw && typeof process.stdin.setRawMode === 'function') {
    process.stdin.setRawMode(true);
  }
  const onData = (data: Buffer | string) => {
    if (data.toString() === '\u001b') onEscape();
  };
  if (process.stdin) {
    process.stdin.resume();
    process.stdin.on('data', onData);
  }
  return function cleanup() {
    if (!process.stdin) return;
    process.stdin.removeListener('data', onData);
    if (!wasRaw && typeof process.stdin.setRawMode === 'function') {
      process.stdin.setRawMode(false);
    }
  };
}

function askQuestion(query: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = getReadlineInterface() as ReadlineLike;
    let resolved = false;

    const onClose = () => {
      if (resolved) return;
      cleanup();
      resolved = true;
      rlInstance = null;
      resolve('');
    };

    const cleanup = setupRawEscape(() => {
      if (resolved) return;
      if (typeof rl.removeListener === 'function') rl.removeListener('close', onClose);
      cleanup();
      resolved = true;
      closeReadline();
      process.stdout.write('\n');
      resolve('ESC');
    });

    if (typeof rl.once === 'function') rl.once('close', onClose);

    rl.question(query, (answer: string) => {
      if (resolved) return;
      if (typeof rl.removeListener === 'function') rl.removeListener('close', onClose);
      cleanup();
      resolved = true;
      resolve(answer.trim());
    });
  });
}

function _processMaskedChar(ch: string, chars: string[]): 'cancel' | 'submit' | 'escape' | 'continue' {
  if (ch === '\u0003') return 'cancel';
  if (ch === '\r' || ch === '\n') return 'submit';
  if (ch === '\u001b') return 'escape';
  if (ch === '\u007f' || ch === '\b') {
    if (chars.length > 0) {
      chars.pop();
      process.stdout.write('\b \b');
    }
    return 'continue';
  }
  if (ch >= ' ') {
    chars.push(ch);
    process.stdout.write('*');
  }
  return 'continue';
}

function askSecretMasked(promptText: string): Promise<string> {
  if (!process.stdin?.isTTY || !process.stdout?.isTTY || typeof process.stdin.setRawMode !== 'function') {
    return Promise.reject(new Error('Masked secret prompt requires an interactive TTY terminal.'));
  }
  closeReadline();
  return new Promise<string>((resolve, reject) => {
    const chars: string[] = [];
    const wasRaw = Boolean(process.stdin.isRaw);
    let settled = false;

    const finish = (err: Error | null, value: string): void => {
      if (settled) return;
      settled = true;
      process.stdin.removeListener('data', onData);
      if (!wasRaw) process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdout.write('\n');
      if (err) reject(err);
      else resolve(value);
    };

    const onData = (chunk: Buffer | string): void => {
      const str = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      for (const ch of str) {
        const action = _processMaskedChar(ch, chars);
        if (action === 'cancel') return finish(new Error('Secret prompt cancelled by user.'), '');
        if (action === 'submit') return finish(null, chars.join(''));
        if (action === 'escape') return;
      }
    };

    process.stdout.write(promptText);
    if (!wasRaw) process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('data', onData);
  });
}

function closeReadline() {
  if (rlInstance) {
    rlInstance.close();
    rlInstance = null;
  }
}

function isCancel(ans: string | null | undefined): boolean {
  if (ans === 'ESC') return true;
  if (!ans) return false;
  const lower = ans.toLowerCase().trim();
  return lower === '0' || lower === 'q' || lower === 'exit' || lower === 'back';
}

async function confirmPrompt(message: string, defaultVal = true): Promise<boolean> {
  if (
    process.env.CI === 'true'
    || process.env.KONOHA_NON_INTERACTIVE === '1'
    || !process.stdin
    || !process.stdin.isTTY
    || !process.stdout
    || !process.stdout.isTTY
  ) {
    return defaultVal;
  }
  const suffix = defaultVal ? ' (Y/n) ' : ' (y/N) ';
  const ans = (await askQuestion(`${message}${suffix}`)).trim().toLowerCase();
  if (ans === 'esc' || ans === 'n' || ans === 'no') return false;
  if (ans === 'y' || ans === 'yes') return true;
  if (ans === '') return defaultVal;
  return defaultVal;
}

// Braille spinner frames for animated TTY feedback.
const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const SPINNER_INTERVAL_MS = 90;

function startSpinner(text: string): SpinnerHandle {
  const animate = Boolean(
    process.stdout && process.stdout.isTTY &&
    !process.env.CI && !process.env.NO_COLOR && process.env.KONOHA_SPINNERS !== '0'
  );
  if (!animate) {
    log(`  ${C.dim}›${C.reset} ${text}`);
    return {
      stop() {},
      start(newText) { if (newText) log(`  ${C.dim}›${C.reset} ${newText}`); },
      update(newText) { if (newText) log(`  ${C.dim}›${C.reset} ${newText}`); },
      success(successText) { log(`  ${C.green}✓${C.reset} ${successText || text}`); },
      warn(warnText) { log(`  ${C.yellow}⚠${C.reset} ${warnText || text}`); },
      error(errText) { log(`  ${C.red}✗${C.reset} ${errText || text}`); },
    };
  }

  let currentText = text;
  let frame = 0;
  let timer: ReturnType<typeof setInterval> | null = setInterval(() => {
    const glyph = SPINNER_FRAMES[frame % SPINNER_FRAMES.length];
    frame++;
    process.stdout.write(`\r\x1b[2K  ${C.cyan}${glyph}${C.reset} ${currentText}`);
  }, SPINNER_INTERVAL_MS);
  if (timer && typeof timer.unref === 'function') timer.unref();

  function finish(marker: string, color: string, finalText?: string) {
    if (timer) { clearInterval(timer); timer = null; }
    process.stdout.write('\r\x1b[2K');
    log(`  ${color}${marker}${C.reset} ${finalText || currentText}`);
  }

  return {
    stop() { finish('›', C.dim, currentText); },
    start(newText) { if (newText) currentText = newText; },
    update(newText) { if (newText) currentText = newText; },
    success(successText) { finish('✓', C.green, successText); },
    warn(warnText) { finish('⚠', C.yellow, warnText); },
    error(errText) { finish('✗', C.red, errText); },
  };
}

/** The object `startSpinner` returns; every member is safe to call repeatedly. */
interface SpinnerHandle {
  stop: () => void;
  start: (newText?: string) => void;
  update: (newText?: string) => void;
  success: (successText?: string) => void;
  warn: (warnText?: string) => void;
  error: (errText?: string) => void;
}

class KonohaProgressBar {
  total: number;
  width: number;
  title: string;
  current: number;
  status: string;
  isTTY: boolean;
  timer: ReturnType<typeof setInterval> | null;
  _lastLoggedPercent: number;
  _lastLoggedAt: number;
  phases: string[];
  _phase: number;

  constructor({
    total = 100,
    width = 28,
    title = 'Progress',
    phases = null
  }: { total?: number; width?: number; title?: string; phases?: string[] | null } = {}) {
    this.total = Math.max(1, total);
    this.width = width;
    this.title = title;
    this.current = 0;
    this.status = '';
    this.isTTY = Boolean(process.stdout && process.stdout.isTTY);
    this.timer = null;
    this._lastLoggedPercent = -1;
    this._lastLoggedAt = Date.now();
    // The run's stages, announced as they start and ticked as they finish.
    // Empty by default, so single-stage callers keep a one-line bar.
    this.phases = Array.isArray(phases) ? phases.map(String) : [];
    this._phase = -1;
  }

  /**
   * Advances the phase list. Phases only move forward: a retry that re-indexes
   * skills must not un-tick the stage the previous attempt already finished.
   *
   * Each transition is printed as its own line rather than redrawn under the
   * bar. A multi-line block would have to move the cursor up over whatever the
   * caller logged in between — and `src/migrate.js` logs every skill to stderr,
   * so the block would erase those lines. One line, plus a persistent trail.
   */
  setPhase(name: string): this {
    const idx = this.phases.indexOf(name);
    if (idx < 0 || idx <= this._phase) return this;
    const previous = this._phase;
    this._phase = idx;
    this.status = name;
    this._clearLine();
    if (previous >= 0) log(`  ${C.green}✓${C.reset} ${C.dim}${this.phases[previous]}${C.reset}`);
    log(`  ${C.cyan}▸${C.reset} ${name}`);
    this._lastLoggedAt = Date.now();
    this.render();
    return this;
  }

  start(initialStatus = ''): this {
    this.status = initialStatus;
    this.render();
    return this;
  }

  /** Replaces the trailing status label clipped to 56 chars. */
  setStatus(text: string): this {
    const flat = text.replace(/\s+/g, ' ').trim();
    this.status = flat.length > 56 ? `${flat.slice(0, 55)}…` : flat;
    this.render();
    return this;
  }

  update(current: number, status?: string): this {
    if (typeof current === 'number') this.current = Math.min(this.total, Math.max(0, current));
    if (typeof status === 'string') this.status = status;
    this.render();
    return this;
  }

  _barLine(frame = ''): string {
    const ratio = Math.min(1, Math.max(0, this.current / this.total));
    const percent = Math.round(ratio * 100);
    const filledLen = Math.round(this.width * ratio);
    const bar = `${C.cyan}${'█'.repeat(filledLen)}${C.dim}${'░'.repeat(this.width - filledLen)}${C.reset}`;
    const spinner = frame ? `${frame} ` : '';
    return `  ${C.bold}${this.title}${C.reset} [${bar}] ${C.cyan}${String(percent).padStart(3)}%${C.reset} ${C.dim}${spinner}${this.status}${C.reset}`;
  }

  /** Erases the bar line and leaves the cursor at its start. */
  _clearLine() {
    if (this.isTTY) process.stdout.write('\r\x1b[2K');
  }

  render() {
    const ratio = Math.min(1, Math.max(0, this.current / this.total));
    const percent = Math.round(ratio * 100);

    if (!this.isTTY) {
      const now = Date.now();
      const pctStep = percent >= this._lastLoggedPercent + 10 || (percent === 100 && this._lastLoggedPercent < 100);
      const heartbeat = now - this._lastLoggedAt >= 10_000;
      if (pctStep || heartbeat) {
        log(`  ${C.dim}[${this.title}]${C.reset} ${percent}% ${this.status}`);
        this._lastLoggedPercent = percent;
        this._lastLoggedAt = now;
      }
      return;
    }

    process.stdout.write(`\r\x1b[2K${this._barLine()}`);
  }

  logStep(msg: string): this {
    this._clearLine();
    log(`  ${C.green}✓${C.reset} ${msg}`);
    this.render();
    return this;
  }

  startPulse(label?: string): this {
    if (typeof label === 'string') this.status = label;
    this.stopPulse();
    if (!this.isTTY) {
      this.render();
      return this;
    }
    let pulseIdx = 0;
    this.timer = setInterval(() => {
      pulseIdx = (pulseIdx + 1) % SPINNER_FRAMES.length;
      process.stdout.write(`\r\x1b[2K${this._barLine(SPINNER_FRAMES[pulseIdx])}`);
    }, SPINNER_INTERVAL_MS || 80);
    // A forgotten bar must never be the reason the process refuses to exit.
    this.timer.unref?.();
    return this;
  }

  stopPulse(): this {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    return this;
  }

  finish(finalStatus = 'Complete'): this {
    this.stopPulse();
    return this.complete(finalStatus);
  }

  complete(finalStatus = 'Complete'): this {
    this.stopPulse();
    this.current = this.total;
    this.status = finalStatus;
    this._clearLine();
    log(`  ${C.green}✓${C.reset} ${C.bold}${this.title}${C.reset} ${C.green}100%${C.reset} — ${finalStatus}`);
    return this;
  }

  fail(reason = 'Failed'): this {
    this.stopPulse();
    this._clearLine();
    log(`  ${C.red}✗${C.reset} ${C.bold}${this.title}${C.reset} — ${C.red}${reason}${C.reset}`);
    return this;
  }
}

const RETRYABLE_WIN_FS_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY']);
const WIN_RETRY_SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));

export interface WinFsRetryOptions {
  maxRetries?: number;
  retryDelayMs?: number;
  platform?: NodeJS.Platform;
  sleepFn?: (ms: number) => void;
  fsOps?: {
    copyFileSync?: typeof fs.copyFileSync;
    writeFileSync?: typeof fs.writeFileSync;
    unlinkSync?: typeof fs.unlinkSync;
    rmSync?: typeof fs.rmSync;
    rmdirSync?: typeof fs.rmdirSync;
    chmodSync?: typeof fs.chmodSync;
    mkdirSync?: typeof fs.mkdirSync;
  };
}

function _sleepWinFsMs(ms: number): void {
  const dur = Math.max(1, Math.round(ms));
  Atomics.wait(WIN_RETRY_SLEEP_BUF, 0, 0, dur);
}

function _errCode(err: unknown): string {
  if (!err || typeof err !== 'object' || !('code' in err)) return '';
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' ? code : '';
}

function _isWinLockRetryable(err: unknown, platform: NodeJS.Platform): boolean {
  return platform === 'win32' && RETRYABLE_WIN_FS_CODES.has(_errCode(err));
}

function _clearReadonlyWin(targetPath: string, chmodFn: typeof fs.chmodSync, platform: NodeJS.Platform): void {
  if (platform !== 'win32') return;
  try {
    const st = fs.lstatSync(targetPath, { throwIfNoEntry: false });
    if (!st) return;
    if (st.isSymbolicLink()) return;
    chmodFn(targetPath, st.isDirectory() ? 0o777 : 0o666);
  } catch (err) {
    if (process.env.KONOHA_DEBUG_ERRORS) process.stderr.write(`[prompt:clearReadonlyWin] ${err instanceof Error ? err.message : String(err)}\n`);
  }
}

function _runWithWinFsRetry(op: () => void, options: WinFsRetryOptions = {}, onRetryableErr?: (err: unknown) => void): void {
  const platform = options.platform || process.platform;
  const maxRetries = typeof options.maxRetries === 'number' && options.maxRetries >= 0 ? options.maxRetries : 5;
  const retryDelayMs = typeof options.retryDelayMs === 'number' && options.retryDelayMs >= 0 ? options.retryDelayMs : 50;
  const sleepFn = options.sleepFn || _sleepWinFsMs;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      op();
      return;
    } catch (err) {
      if (!_isWinLockRetryable(err, platform) || attempt >= maxRetries) {
        throw err;
      }
      if (onRetryableErr) onRetryableErr(err);
      sleepFn(retryDelayMs * (attempt + 1));
    }
  }
}

function fileExists(p: string): boolean {
  try { fs.accessSync(p); return true; } catch (err) { if (process.env.KONOHA_DEBUG_ERRORS) process.stderr.write(`[prompt:fileExists] ${err instanceof Error ? err.message : String(err)}\n`); return false; }
}

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

function copyFile(src: string, dest: string, options: WinFsRetryOptions = {}): void {
  try {
    if (path.resolve(src) === path.resolve(dest)) return;
  } catch (err) {
    if (process.env.KONOHA_DEBUG_ERRORS) process.stderr.write(`[prompt:copyFile:resolve] ${err instanceof Error ? err.message : String(err)}\n`);
  }
  const platform = options.platform || process.platform;
  const copyFn = options.fsOps?.copyFileSync || fs.copyFileSync;
  const chmodFn = options.fsOps?.chmodSync || fs.chmodSync;
  const unlinkFn = options.fsOps?.unlinkSync || fs.unlinkSync;
  const mkdirFn = options.fsOps?.mkdirSync || fs.mkdirSync;
  mkdirFn(path.dirname(dest), { recursive: true });

  _runWithWinFsRetry(
    () => copyFn(src, dest),
    options,
    (err) => {
      const code = _errCode(err);
      _clearReadonlyWin(dest, chmodFn, platform);
      if (code === 'EBUSY' || code === 'EPERM') {
        try { unlinkFn(dest); } catch (unlinkErr) { if (process.env.KONOHA_DEBUG_ERRORS) process.stderr.write(`[prompt:copyFile:unlink] ${unlinkErr instanceof Error ? unlinkErr.message : String(unlinkErr)}\n`); }
      }
    }
  );
}

function writeFileWithRetry(targetPath: string, content: string | Buffer, writeOpts?: import('node:fs').WriteFileOptions, retryOpts: WinFsRetryOptions = {}): void {
  const platform = retryOpts.platform || process.platform;
  const writeFn = retryOpts.fsOps?.writeFileSync || fs.writeFileSync;
  const chmodFn = retryOpts.fsOps?.chmodSync || fs.chmodSync;
  _runWithWinFsRetry(
    () => (writeOpts !== undefined ? writeFn(targetPath, content, writeOpts) : writeFn(targetPath, content)),
    retryOpts,
    () => { _clearReadonlyWin(targetPath, chmodFn, platform); }
  );
}

function rmSyncWithRetry(targetPath: string, rmOpts: { recursive?: boolean; force?: boolean } = {}, retryOpts: WinFsRetryOptions = {}): void {
  const platform = retryOpts.platform || process.platform;
  const rmFn = retryOpts.fsOps?.rmSync || fs.rmSync;
  const chmodFn = retryOpts.fsOps?.chmodSync || fs.chmodSync;
  _runWithWinFsRetry(
    () => rmFn(targetPath, { recursive: Boolean(rmOpts.recursive), force: rmOpts.force !== false }),
    retryOpts,
    () => { _clearReadonlyWin(targetPath, chmodFn, platform); }
  );
}

function checkPython() {
  return platform.detectPython();
}

export { askQuestion, askSecretMasked, closeReadline, isCancel, confirmPrompt, startSpinner, SPINNER_FRAMES, SPINNER_INTERVAL_MS, KonohaProgressBar, fileExists, ensureDir, copyFile, writeFileWithRetry, rmSyncWithRetry, checkPython };
