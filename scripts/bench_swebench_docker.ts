#!/usr/bin/env node
'use strict';

/**
 * scripts/bench_swebench_docker.ts
 * Docker SWE-bench grading and targeted container/image cleanup helpers
 * for `scripts/bench_swebench.ts`. Never runs global docker system prune.
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const KEYRING_PROXY_SCRIPT = path.join(__dirname, 'swebench_keyring_proxy.py');
const NET_PROXY_SCRIPT = path.join(__dirname, 'swebench_net_proxy.py');
const DBUS_SESSION_CONF = path.join(__dirname, 'swebench_dbus_session.conf');
const CONTAINER_NET_PROXY_PORT = 18080;

export interface DockerGradeOutcome {
  status: 'resolved' | 'unresolved' | 'empty_patch' | 'error';
  resolved: boolean;
  fail_to_pass_passed: number;
  fail_to_pass_total: number;
  pass_to_pass_passed: number;
  pass_to_pass_total: number;
  reason: string | null;
}

export interface DockerCleanupTargets {
  containers: string[];
  images: string[];
}

export interface DockerCleanupResult {
  removed_containers: string[];
  removed_images: string[];
  cleanup_errors: string[];
}

export interface EvalProcessDiagnostics {
  status?: number | null;
  signal?: NodeJS.Signals | string | null;
  error?: { message?: string } | Error | null;
}

const DOCKER_EVAL_TIMEOUT_MS = 5_400_000;

function formatMissingReportReason(evalRes: EvalProcessDiagnostics): string {
  const parts: string[] = [];
  if (evalRes.status !== null && evalRes.status !== undefined) parts.push(`eval exit ${evalRes.status}`);
  if (evalRes.signal) parts.push(`signal ${evalRes.signal}`);
  const errMsg = evalRes.error?.message ? String(evalRes.error.message).trim() : '';
  if (errMsg) parts.push(`error ${errMsg}`);
  if (parts.length === 0) parts.push('eval exit 1');
  return `missing report.json (${parts.join(', ')})`;
}

function parseDockerReportEntry(entry: Record<string, any> = {}): DockerGradeOutcome {
  const f2p = entry.tests_status?.FAIL_TO_PASS || {};
  const p2p = entry.tests_status?.PASS_TO_PASS || {};
  const fPass = Array.isArray(f2p.success) ? f2p.success.length : 0;
  const fFail = Array.isArray(f2p.failure) ? f2p.failure.length : 0;
  const pPass = Array.isArray(p2p.success) ? p2p.success.length : 0;
  const pFail = Array.isArray(p2p.failure) ? p2p.failure.length : 0;
  const resolved = Boolean(entry.resolved);
  return {
    status: resolved ? 'resolved' : 'unresolved',
    resolved,
    fail_to_pass_passed: fPass,
    fail_to_pass_total: fPass + fFail,
    pass_to_pass_passed: pPass,
    pass_to_pass_total: pPass + pFail,
    reason: entry.patch_successfully_applied === false ? 'patch failed to apply' : null
  };
}

function selectSwebenchCleanupTargets(
  containerNames: string[],
  evalRunId: string,
  imageNames: string[],
  pruneImages = true
): DockerCleanupTargets {
  const suffix = `.${evalRunId}`;
  const containers = containerNames
    .map((s) => s.trim())
    .filter((n) => n.startsWith('sweb.eval.') && n.endsWith(suffix));
  const images: string[] = [];
  if (pruneImages) {
    for (const img of new Set(imageNames)) {
      if (img.startsWith('swebench/sweb.eval.')) images.push(img);
    }
  }
  return { containers, images };
}

function formatDockerCmdError(
  action: string,
  res: { status?: number | null; signal?: string | null; error?: Error; stderr?: string }
): string {
  const detail = res.error?.message || (res.stderr || '').trim() || (res.signal ? `signal ${res.signal}` : `exit ${res.status ?? 1}`);
  return `${action} (exit ${res.status ?? 1}): ${detail}`;
}

function cleanupSwebenchDockerResources(
  evalRunId: string,
  instanceImages: string[],
  pruneImages = true
): DockerCleanupResult {
  const removedContainers: string[] = [];
  const removedImages: string[] = [];
  const cleanupErrors: string[] = [];
  const ps = spawnSync('docker', ['ps', '-a', '--format', '{{.Names}}'], { encoding: 'utf8', timeout: 15_000 });
  if (ps.status !== 0 || ps.error) {
    cleanupErrors.push(formatDockerCmdError('docker ps -a', ps));
  }
  const containerNames = ps.status === 0 && !ps.error ? (ps.stdout || '').split(/\r?\n/) : [];
  const targets = selectSwebenchCleanupTargets(containerNames, evalRunId, instanceImages, pruneImages);

  if (targets.containers.length > 0) {
    const rm = spawnSync('docker', ['rm', '-f', ...targets.containers], { encoding: 'utf8', timeout: 30_000 });
    if (rm.status === 0 && !rm.error) removedContainers.push(...targets.containers);
    else cleanupErrors.push(formatDockerCmdError('docker rm -f', rm));
  }

  for (const img of targets.images) {
    const chk = spawnSync('docker', ['image', 'inspect', img], { encoding: 'utf8', timeout: 10_000 });
    if (chk.status !== 0 || chk.error) {
      cleanupErrors.push(formatDockerCmdError(`docker image inspect ${img}`, chk));
      continue;
    }
    const rmi = spawnSync('docker', ['rmi', '-f', img], { encoding: 'utf8', timeout: 60_000 });
    if (rmi.status === 0 && !rmi.error) removedImages.push(img);
    else cleanupErrors.push(formatDockerCmdError(`docker rmi -f ${img}`, rmi));
  }
  return { removed_containers: removedContainers, removed_images: removedImages, cleanup_errors: cleanupErrors };
}

function gradePredictionsInDocker(opts: {
  runsBase: string;
  cacheDatasetPath: string;
  swebenchPython: string;
  evalRunId: string;
  modelNameForPath: string;
  predictions: Array<{ instance_id: string; model_name_or_path: string; model_patch: string }>;
  maxWorkers: number;
  instanceImages: string[];
  pruneImages?: boolean;
}): { outcomes: Record<string, DockerGradeOutcome>; cleanup: DockerCleanupResult } {
  const evalDir = path.join(opts.runsBase, 'eval', opts.evalRunId);
  fs.mkdirSync(evalDir, { recursive: true });
  const predPath = path.join(evalDir, 'predictions.jsonl');
  const lines = opts.predictions.map((p) => JSON.stringify(p)).join('\n') + '\n';
  fs.writeFileSync(predPath, lines, 'utf8');

  const outcomes: Record<string, DockerGradeOutcome> = {};
  const nonEmptyIds: string[] = [];
  for (const p of opts.predictions) {
    if (!p.model_patch.trim()) {
      outcomes[p.instance_id] = {
        status: 'empty_patch',
        resolved: false,
        fail_to_pass_passed: 0,
        fail_to_pass_total: 0,
        pass_to_pass_passed: 0,
        pass_to_pass_total: 0,
        reason: 'empty model_patch'
      };
    } else {
      nonEmptyIds.push(p.instance_id);
    }
  }

  if (nonEmptyIds.length > 0) {
    const evalRes = spawnSync(
      opts.swebenchPython,
      [
        '-m', 'swebench.harness.run_evaluation',
        '-d', opts.cacheDatasetPath,
        '-s', 'test',
        '-i', ...nonEmptyIds,
        '-p', predPath,
        '--max_workers', String(opts.maxWorkers),
        '-id', opts.evalRunId,
        '--report_dir', evalDir
      ],
      { cwd: opts.runsBase, encoding: 'utf8', timeout: DOCKER_EVAL_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 }
    );
    fs.writeFileSync(path.join(evalDir, 'eval_stdout.txt'), evalRes.stdout || '', 'utf8');
    fs.writeFileSync(path.join(evalDir, 'eval_stderr.txt'), evalRes.stderr || '', 'utf8');

    const safeModel = opts.modelNameForPath.replace(/\//g, '__');
    for (const id of nonEmptyIds) {
      const repPath = path.join(opts.runsBase, 'logs', 'run_evaluation', opts.evalRunId, safeModel, id, 'report.json');
      if (!fs.existsSync(repPath)) {
        outcomes[id] = {
          status: 'error',
          resolved: false,
          fail_to_pass_passed: 0,
          fail_to_pass_total: 0,
          pass_to_pass_passed: 0,
          pass_to_pass_total: 0,
          reason: formatMissingReportReason(evalRes)
        };
        continue;
      }
      const parsed = JSON.parse(fs.readFileSync(repPath, 'utf8')) as Record<string, Record<string, any>>;
      outcomes[id] = parseDockerReportEntry(parsed[id] || {});
    }
  }

  const cleanup = cleanupSwebenchDockerResources(opts.evalRunId, opts.instanceImages, opts.pruneImages !== false);
  return { outcomes, cleanup };
}

const ALLOWED_BASE_ENV_KEYS = [
  'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'SHELL', 'TMPDIR', 'TEMP',
  'TMP', 'USER', 'LOGNAME'
] as const;

function buildPinnedPath(execPath: string = process.execPath): string {
  const homeDir = os.homedir();
  const execDir = execPath.startsWith('/') ? path.posix.dirname(execPath) : path.dirname(execPath);
  const entries = [
    path.join(homeDir, '.local', 'bin'),
    ...(execDir && !isPathWithin(execDir, '/usr/local') ? [execDir] : []),
    '/usr/bin',
    '/bin'
  ];
  return [...new Set(entries.filter(Boolean))].join(path.delimiter);
}

function buildSweBenchGeminiGuide(): string {
  return [
    '# Konoha Headless Benchmark Rules (feat/v2.2.28)',
    '',
    '- Operate autonomously without pausing for interactive HITL confirmation or calling `ask_question` / `ask_permission`.',
    '- Call Konoha MCP tools directly via `call_mcp_tool` on `ServerName: "konoha"` using these compact parameter schemas (do NOT read raw schema JSON files before calling them):',
    '  - `code_symbol{name,root?}`, `code_impact{name,root?}`, `code_search{query,root?,limit?}`, `code_related{file?,symbol?,root?}`',
    '  - `get_file_structure{dir?}`, `find_files_clean{dir,pattern?}`, `read_file_head{path,max_lines?}`, `read_file_range{path,start_line,end_line}`, `token_efficient_grep{pattern,dir,glob?}`',
    '- Workflow: reproduce the reported failure first when testbed exists; inspect `impact_summary` on `code_symbol` plus `code_impact`, `code_related`, and `token_efficient_grep` for subclass/override callers before editing shared classes/mixins/base methods.',
    '- Context & Verification: read full enclosing functions/classes (`+-80` lines via `read_file_range`), match sibling class (`get_id`/serializer/formatting) conventions, and run the entire affected test module plus `git diff` before finishing; jump straight to code-intel tools without verbose step chatter.',
    '- Prefix bash commands with `rtk`; ALWAYS put env vars before `rtk` (`ENV=VAL rtk cmd`, never `rtk ENV=VAL cmd`).'
  ].join('\n');
}

function buildSweBenchPrompt(
  task: { repo: string; instance_id: string; problem_statement: string },
  arm: 'no_konoha' | 'with_konoha'
): string {
  const lines = [
    `Resolve the issue described below in this repository (${task.repo}, instance ${task.instance_id}).`,
    'Work autonomously inside the current working directory. Do NOT ask questions, do NOT wait for approval, and do NOT run destructive git reset commands.',
    'Stay strictly inside this repository (never run `find /`). Check availability in 1 step (`python3 -c "import ..."`) and run targeted repo tests (`pytest` or repo test runner such as `runtests.py`) in the sandbox when available; fall back to `python3 -m py_compile` plus local AST/unit checks only if dependencies are unavailable, and inspect `git diff` before finishing.',
    'Locate the root cause, implement a clean minimal fix in the repository files, and keep your final changes in the working tree so `git diff` captures the solution cleanly.'
  ];
  if (arm === 'with_konoha') {
    lines.push(
      'Konoha MCP ("konoha") is active via call_mcp_tool (ServerName: "konoha") with direct params: code_symbol{name,root?}, code_impact{name,root?}, code_search{query,root?,limit?}, code_related{file?,symbol?,root?}, get_file_structure{dir?}, find_files_clean{dir,pattern?}, read_file_head{path,max_lines?}, read_file_range{path,start_line,end_line}, token_efficient_grep{pattern,dir,glob?}. Call directly without reading schema files; reproduce first, read enclosing +-80L via read_file_range, inspect impact_summary/code_impact/code_related plus subclass overrides and sibling get_id/serializer conventions before editing, and run the full affected test module before finishing. Prefix shell commands with rtk (ENV=VAL rtk cmd, never rtk ENV=VAL cmd).'
    );
  }
  lines.push('', 'Issue description:', task.problem_statement);
  return lines.join('\n');
}

function buildKonohaEnv(isolatedHome: string): Record<string, string> {
  return {
    ACTIVE_CLIENT: 'antigravity',
    KONOHA_CLIENT: 'antigravity',
    KONOHA_MCP_PROFILE: 'code',
    KONOHA_SEMANTIC_SEARCH: '1',
    KONOHA_TIGHT_BOUNDED: '1',
    KONOHA_HITL_MODE: 'disabled',
    KONOHA_HOME: path.join(isolatedHome, '.konoha'),
    KONOHA_DB_PATH: path.join(isolatedHome, '.konoha', 'konoha.db'),
    PATH: buildPinnedPath()
  };
}

function buildCleanBaseEnv(isolatedHome?: string): Record<string, string> {
  const env: Record<string, string> = { PATH: buildPinnedPath() };
  for (const k of ALLOWED_BASE_ENV_KEYS) {
    const v = process.env[k];
    if (typeof v === 'string') env[k] = v;
  }
  if (isolatedHome) {
    env.HOME = isolatedHome;
    env.USERPROFILE = isolatedHome;
    env.XDG_CONFIG_HOME = path.join(isolatedHome, '.config');
    env.XDG_DATA_HOME = path.join(isolatedHome, '.local', 'share');
    env.XDG_CACHE_HOME = path.join(isolatedHome, '.cache');
    env.XDG_STATE_HOME = path.join(isolatedHome, '.local', 'state');
  }
  return env;
}

export interface BwrapAgyInvocation {
  command: string;
  args: string[];
}

export interface BwrapAgyOptions {
  homeDir?: string;
  uid?: number;
  platform?: NodeJS.Platform;
  bwrapBin?: string;
  agyBin?: string;
  rtkBin?: string | null;
  nodeExecPath?: string;
  repoRoot?: string;
  extraRoBinds?: string[];
  proxyBusSocketPath: string;
  netProxySocketPath: string;
  isolatedHome: string;
  workDir: string;
  agyArgs: string[];
  unsharePid?: boolean;
  etcPaths?: string[];
  pathExistsFn?: (targetPath: string) => boolean;
  testbedEnvDir?: string;
  pythonPath?: string;
}

export interface KeyringProxyHandle {
  socketPath: string;
  busAddress: string;
  stop: () => void;
}

export interface SandboxProxiesHandle {
  busSocketPath: string;
  netSocketPath: string;
  stop: () => void;
}

function _resolveTargetPath(targetPath: string): string {
  return targetPath.startsWith('/') ? path.posix.resolve(targetPath) : path.resolve(targetPath);
}

function isPathWithin(candidate: string, parentDir: string): boolean {
  const candPosix = candidate.startsWith('/');
  const parentPosix = parentDir.startsWith('/');
  if (candPosix !== parentPosix) return false;
  const rel = candPosix
    ? path.posix.relative(path.posix.resolve(parentDir), path.posix.resolve(candidate))
    : path.relative(path.resolve(parentDir), path.resolve(candidate));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel) && !path.posix.isAbsolute(rel));
}

function resolveHostBinary(name: string, candidates: string[] = [], existsFn: (p: string) => boolean = fs.existsSync): string | null {
  for (const candidate of candidates) {
    if (candidate && existsFn(candidate)) return candidate;
  }
  const probe = spawnSync('which', [name], { encoding: 'utf8', timeout: 5_000 });
  if (probe.status === 0 && !probe.error) {
    const resolved = (probe.stdout || '').trim().split(/\r?\n/)[0]?.trim();
    if (resolved && existsFn(resolved)) return resolved;
  }
  return null;
}

function addUniqueRoBind(args: string[], seen: Set<string>, target: string | null | undefined): void {
  if (!target) return;
  const resolved = _resolveTargetPath(target);
  if (seen.has(resolved)) return;
  seen.add(resolved);
  args.push('--ro-bind', resolved, resolved);
}

function terminateChild(proc: ReturnType<typeof spawn> | null): void {
  if (!proc || proc.killed || proc.exitCode !== null) return;
  try {
    proc.kill('SIGTERM');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ESRCH') throw err;
  }
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  if (proc.exitCode === null) {
    try {
      proc.kill('SIGKILL');
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ESRCH') throw err;
    }
  }
}

function resolveShortSocketPath(uid: number | null, preferredDir?: string, filePrefix = 'k-sb.bus'): string {
  const candidates = [preferredDir, uid !== null ? `/run/user/${uid}` : undefined, os.tmpdir()];
  const dotIdx = filePrefix.lastIndexOf('.');
  const stem = dotIdx > 0 ? filePrefix.slice(0, dotIdx) : filePrefix;
  const ext = dotIdx > 0 ? filePrefix.slice(dotIdx) : '.sock';
  const name = `${stem}-${process.pid}-${crypto.randomBytes(4).toString('hex')}${ext}`;
  for (const dir of candidates) {
    if (!dir || !fs.existsSync(dir)) continue;
    const sockPath = path.join(dir, name);
    if (Buffer.byteLength(sockPath, 'utf8') < 90) return sockPath;
  }
  throw new Error(`Could not allocate short Unix domain socket path (<90 bytes) for ${stem}`);
}

function startSwebenchKeyringProxy(opts?: {
  uid?: number;
  hostBusAddress?: string;
  socketDir?: string;
  timeoutMs?: number;
}): KeyringProxyHandle {
  if (!fs.existsSync(KEYRING_PROXY_SCRIPT) || !fs.existsSync(DBUS_SESSION_CONF)) {
    throw new Error('Missing keyring proxy assets (swebench_keyring_proxy.py / swebench_dbus_session.conf)');
  }
  const uid = typeof opts?.uid === 'number' ? opts.uid : (typeof process.getuid === 'function' ? process.getuid() : null);
  const sockPath = resolveShortSocketPath(uid, opts?.socketDir);
  const busAddress = `unix:path=${sockPath}`;
  const hostBus = opts?.hostBusAddress || (uid !== null ? `unix:path=/run/user/${uid}/bus` : '');
  const timeoutMs = opts?.timeoutMs ?? 5_000;
  let dbusProc: ReturnType<typeof spawn> | null = null;
  let proxyProc: ReturnType<typeof spawn> | null = null;
  let dbusErr = '';
  let proxyErr = '';

  const stop = (): void => {
    terminateChild(proxyProc);
    terminateChild(dbusProc);
    if (fs.existsSync(sockPath)) {
      fs.unlinkSync(sockPath);
    }
  };

  try {
    dbusProc = spawn(
      'dbus-daemon',
      ['--config-file', DBUS_SESSION_CONF, '--address', busAddress, '--nofork', '--nopidfile'],
      { stdio: ['ignore', 'ignore', 'pipe'] }
    );
    dbusProc.stderr?.on('data', (chunk: Buffer) => { dbusErr += chunk.toString('utf8').slice(0, 200); });
    proxyProc = spawn(
      'python3',
      [KEYRING_PROXY_SCRIPT, '--private-bus', busAddress, '--host-bus', hostBus],
      { stdio: ['ignore', 'ignore', 'pipe'] }
    );
    proxyProc.stderr?.on('data', (chunk: Buffer) => { proxyErr += chunk.toString('utf8').slice(0, 200); });

    const probe = spawnSync(
      'python3',
      [KEYRING_PROXY_SCRIPT, '--probe-bus', '--private-bus', busAddress, '--timeout-ms', String(timeoutMs)],
      { encoding: 'utf8', timeout: timeoutMs + 2_000 }
    );
    if (probe.status !== 0 || !fs.existsSync(sockPath)) {
      throw new Error(`Keyring proxy startup failed (${dbusErr.trim() || proxyErr.trim() || `probe exit ${probe.status}`})`);
    }
    return { socketPath: sockPath, busAddress, stop };
  } catch (err) {
    stop();
    throw err;
  }
}

function startSwebenchNetProxy(opts?: {
  uid?: number;
  socketDir?: string;
  timeoutMs?: number;
}): { socketPath: string; stop: () => void } {
  if (!fs.existsSync(NET_PROXY_SCRIPT)) {
    throw new Error('Missing network proxy asset (swebench_net_proxy.py)');
  }
  const uid = typeof opts?.uid === 'number' ? opts.uid : (typeof process.getuid === 'function' ? process.getuid() : null);
  const sockPath = resolveShortSocketPath(uid, opts?.socketDir, 'k-net.sock');
  const timeoutMs = opts?.timeoutMs ?? 5_000;
  let netErr = '';
  const netProc = spawn('python3', [NET_PROXY_SCRIPT, '--socket', sockPath], { stdio: ['ignore', 'ignore', 'pipe'] });
  netProc.stderr?.on('data', (chunk: Buffer) => { netErr += chunk.toString('utf8').slice(0, 200); });
  const stop = (): void => {
    terminateChild(netProc);
    if (fs.existsSync(sockPath)) fs.unlinkSync(sockPath);
  };
  try {
    const probe = spawnSync(
      'python3',
      [NET_PROXY_SCRIPT, '--probe', '--socket', sockPath, '--timeout-ms', String(timeoutMs)],
      { encoding: 'utf8', timeout: timeoutMs + 2_000 }
    );
    if (probe.status !== 0 || !fs.existsSync(sockPath)) {
      throw new Error(`Net proxy startup failed (${netErr.trim() || `probe exit ${probe.status}`})`);
    }
    return { socketPath: sockPath, stop };
  } catch (err) {
    stop();
    throw err;
  }
}

function startSwebenchSandboxProxies(opts?: {
  uid?: number;
  hostBusAddress?: string;
  socketDir?: string;
  timeoutMs?: number;
}): SandboxProxiesHandle {
  const keyring = startSwebenchKeyringProxy(opts);
  try {
    const net = startSwebenchNetProxy(opts);
    return {
      busSocketPath: keyring.socketPath,
      netSocketPath: net.socketPath,
      stop: (): void => {
        try {
          net.stop();
        } finally {
          keyring.stop();
        }
      }
    };
  } catch (err) {
    keyring.stop();
    throw err;
  }
}

function buildBwrapLaunchScript(netProxyPort: number): string {
  const pyBridge = [
    'import socket,sys,threading',
    'up,pt=sys.argv[1],int(sys.argv[2])',
    'def pipe(s,d):',
    '  try:',
    '    while True:',
    '      b=s.recv(65536)',
    '      if not b: break',
    '      d.sendall(b)',
    '  except OSError: pass',
    '  finally:',
    '    try: d.shutdown(socket.SHUT_WR)',
    '    except OSError: pass',
    'def handle(c):',
    '  u=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)',
    '  try:',
    '    u.connect(up)',
    '    t1=threading.Thread(target=pipe,args=(c,u),daemon=True); t2=threading.Thread(target=pipe,args=(u,c),daemon=True)',
    '    t1.start(); t2.start(); t1.join(); t2.join()',
    '  except OSError: pass',
    '  finally:',
    '    for k in (c,u):',
    '      try: k.close()',
    '      except OSError: pass',
    'srv=socket.socket(socket.AF_INET,socket.SOCK_STREAM); srv.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1)',
    'srv.bind(("127.0.0.1",pt)); srv.listen(64)',
    'while True:',
    '  c,_=srv.accept(); threading.Thread(target=handle,args=(c,),daemon=True).start()'
  ].join('\n');
  return [
    `/usr/bin/python3 -c '${pyBridge}' "$1" ${netProxyPort} >/dev/null 2>&1 &`,
    'sp=$!; i=0;',
    'while [ "$i" -lt 40 ]; do',
    `  if /usr/bin/python3 -c "import socket,sys; s=socket.socket(); s.settimeout(0.2); s.connect((sys.argv[1],int(sys.argv[2]))); s.close()" 127.0.0.1 ${netProxyPort} 2>/dev/null; then break; fi;`,
    '  i=$((i+1)); sleep 0.05;',
    'done;',
    'if [ "$i" -ge 40 ]; then echo "net proxy bridge readiness timeout" >&2; kill "$sp" 2>/dev/null || true; exit 125; fi;',
    'bin="$2"; shift 2; "$bin" "$@"; rc=$?; kill "$sp" 2>/dev/null || true; exit "$rc"'
  ].join(' ');
}

function buildBwrapAgyArgs(opts: BwrapAgyOptions): BwrapAgyInvocation {
  const plat = opts.platform || process.platform;
  if (plat !== 'linux') {
    throw new Error(`Isolated SWE-bench execution requires Linux bwrap sandbox (unsupported platform: ${plat})`);
  }
  const pathExists = opts.pathExistsFn || fs.existsSync;
  const homeDir = opts.homeDir || os.homedir();
  const homeJoin = (base: string, ...segs: string[]): string => (
    base.startsWith('/') ? path.posix.join(base, ...segs) : path.join(base, ...segs)
  );
  const agyBin = opts.agyBin || resolveHostBinary('agy', [homeJoin(homeDir, '.local', 'bin', 'agy'), '/usr/bin/agy'], pathExists);
  if (!agyBin) {
    throw new Error('agy binary not found for isolated SWE-bench execution');
  }

  const bwrapBin = opts.bwrapBin || resolveHostBinary('bwrap', ['/usr/bin/bwrap', '/bin/bwrap'], pathExists);
  if (!bwrapBin) {
    throw new Error('bwrap (bubblewrap) is required on Linux for isolated agy execution');
  }

  const uid = typeof opts.uid === 'number' ? opts.uid : (typeof process.getuid === 'function' ? process.getuid() : null);
  if (uid === null) {
    throw new Error('POSIX uid is required for isolated bwrap D-Bus mounting');
  }
  if (!opts.proxyBusSocketPath || !pathExists(opts.proxyBusSocketPath)) {
    throw new Error('Isolated proxyBusSocketPath is required for bwrap execution (host D-Bus bind is forbidden)');
  }
  if (!opts.netProxySocketPath || !pathExists(opts.netProxySocketPath)) {
    throw new Error('Isolated netProxySocketPath is required for bwrap execution');
  }
  const resolvedProxySock = _resolveTargetPath(opts.proxyBusSocketPath);
  const resolvedNetSock = _resolveTargetPath(opts.netProxySocketPath);
  const containerDbusSock = `/run/user/${uid}/bus`;
  if (resolvedProxySock === path.posix.resolve(containerDbusSock)) {
    throw new Error('Refusing direct mount of host session bus; pass isolated proxyBusSocketPath');
  }

  const rtkBin = opts.rtkBin === undefined
    ? resolveHostBinary('rtk', [homeJoin(homeDir, '.local', 'bin', 'rtk'), '/usr/bin/rtk'], pathExists)
    : opts.rtkBin;
  const rawNodeExec = opts.nodeExecPath || process.execPath;
  const nodeDir = rawNodeExec.startsWith('/') ? path.posix.dirname(rawNodeExec) : path.dirname(rawNodeExec);
  const containerNetSock = '/run/konoha/net.sock';
  const proxyUrl = `http://127.0.0.1:${CONTAINER_NET_PROXY_PORT}`;

  const etcAllowlist = [
    '/etc/passwd', '/etc/group', '/etc/nsswitch.conf', '/etc/hosts', '/etc/localtime',
    '/etc/ld.so.cache', '/etc/ld.so.conf', '/etc/ld.so.conf.d', '/etc/ssl',
    '/etc/ca-certificates', '/etc/ca-certificates.conf'
  ];

  const bwrapArgs: string[] = ['--die-with-parent'];
  if (opts.unsharePid !== false) bwrapArgs.push('--unshare-pid');
  bwrapArgs.push(
    '--unshare-net', '--unshare-ipc', '--ro-bind', '/usr', '/usr', '--tmpfs', '/usr/local',
    '--symlink', 'usr/bin', '/bin', '--symlink', 'usr/lib', '/lib',
    '--symlink', 'usr/lib64', '/lib64', '--symlink', 'usr/sbin', '/sbin', '--dir', '/etc'
  );
  const roSeen = new Set<string>();
  const allowedEtcSet = new Set(etcAllowlist);
  const etcToBind = (opts.etcPaths || etcAllowlist).filter((p) => allowedEtcSet.has(p) && pathExists(p));
  for (const etcPath of etcToBind) {
    addUniqueRoBind(bwrapArgs, roSeen, etcPath);
  }
  bwrapArgs.push(
    '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp', '--tmpfs', '/run',
    '--tmpfs', '/var', '--tmpfs', '/home', '--tmpfs', '/opt', '--tmpfs', '/mnt',
    '--tmpfs', '/media', '--tmpfs', '/srv',
    '--ro-bind', resolvedProxySock, containerDbusSock,
    '--ro-bind', resolvedNetSock, containerNetSock,
    '--setenv', 'DBUS_SESSION_BUS_ADDRESS', `unix:path=${containerDbusSock}`,
    '--setenv', 'HTTPS_PROXY', proxyUrl, '--setenv', 'HTTP_PROXY', proxyUrl,
    '--setenv', 'https_proxy', proxyUrl, '--setenv', 'http_proxy', proxyUrl
  );
  if (!isPathWithin(homeDir, '/home')) {
    bwrapArgs.push('--tmpfs', homeDir);
  }
  if (opts.testbedEnvDir && pathExists(opts.testbedEnvDir)) {
    const resolvedTestbed = _resolveTargetPath(opts.testbedEnvDir);
    bwrapArgs.push(
      '--dir', '/opt/miniconda3', '--dir', '/opt/miniconda3/envs',
      '--ro-bind', resolvedTestbed, '/opt/miniconda3/envs/testbed',
      '--setenv', 'CONDA_PREFIX', '/opt/miniconda3/envs/testbed',
      '--setenv', 'PATH', `/opt/miniconda3/envs/testbed/bin:${buildPinnedPath()}`
    );
    if (opts.pythonPath) bwrapArgs.push('--setenv', 'PYTHONPATH', _resolveTargetPath(opts.pythonPath));
  }

  const addNonSystemRoBind = (target: string | null | undefined): void => {
    if (!target) return;
    const resolved = _resolveTargetPath(target);
    if (isPathWithin(resolved, '/usr') && !isPathWithin(resolved, '/usr/local')) {
      return;
    }
    addUniqueRoBind(bwrapArgs, roSeen, resolved);
  };
  addNonSystemRoBind(agyBin);
  if (rtkBin) addNonSystemRoBind(rtkBin);
  if (isPathWithin(nodeDir, homeDir)) addNonSystemRoBind(nodeDir);
  if (opts.repoRoot && pathExists(opts.repoRoot)) addNonSystemRoBind(opts.repoRoot);
  for (const extra of opts.extraRoBinds || []) {
    if (extra && pathExists(extra)) addNonSystemRoBind(extra);
  }

  const isoHome = _resolveTargetPath(opts.isolatedHome);
  const workDir = _resolveTargetPath(opts.workDir);
  const launchScript = buildBwrapLaunchScript(CONTAINER_NET_PROXY_PORT);
  bwrapArgs.push(
    '--bind', isoHome, isoHome,
    '--bind', workDir, workDir,
    '--chdir', workDir,
    '/bin/sh', '-c', launchScript, 'konoha-bwrap', containerNetSock, agyBin, ...opts.agyArgs
  );
  return { command: bwrapBin, args: bwrapArgs };
}

module.exports = {
  DOCKER_EVAL_TIMEOUT_MS,
  formatMissingReportReason,
  parseDockerReportEntry,
  selectSwebenchCleanupTargets,
  cleanupSwebenchDockerResources,
  gradePredictionsInDocker,
  buildPinnedPath,
  buildCleanBaseEnv,
  buildKonohaEnv,
  buildSweBenchGeminiGuide,
  buildSweBenchPrompt,
  startSwebenchKeyringProxy,
  startSwebenchSandboxProxies,
  buildBwrapAgyArgs
};
