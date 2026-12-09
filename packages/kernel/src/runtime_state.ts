/**
 * src/mcp/runtime_state.js — Shared runtime state and path visibility utilities.
 * 
 * CRITICAL INVARIANT (PLAN_REFACTOR.md Section 2):
 * No module may ever export a mutable primitive by value.
 * WORKSPACE_ROOT and ACTIVE_CLIENT are kept strictly private inside this module closure.
 * Access is permitted ONLY via getWorkspaceRoot/setWorkspaceRoot and getActiveClient/setActiveClient.
 */

import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { AsyncLocalStorage } from "node:async_hooks";
import { resolveKernelRepoRoot } from "./host_module_loader.js";

const HOME = process.env.HOME || process.env.USERPROFILE || os.homedir();
const KONOHA_DIR = path.join(HOME, ".konoha");
const AGENTS_DIR = path.join(HOME, ".agents");
const GEMINI_DIR = path.join(HOME, ".gemini");
const CURSOR_DIR = path.join(HOME, ".cursor");
const CLAUDE_DIR = path.join(HOME, ".claude");

function isIdeInstallationDir(dirPath: unknown): boolean {
  if (!dirPath) return false;
  const raw = String(dirPath);
  const norm = raw.replace(/\\/g, "/").toLowerCase();
  const forbidden = [
    "/appdata/local/programs/antigravity",
    "/program files/antigravity",
    "/program files (x86)/antigravity",
    "/antigravity ide",
    "/antigravity-ide"
  ];
  if (forbidden.some(x => norm.includes(x))) return true;
  try {
    if (fs.existsSync(raw) && fs.statSync(raw).isDirectory()) {
      const entries = fs.readdirSync(raw).map((e) => e.toLowerCase());
      const hasIdeBin = entries.some(e => [
        "antigravity ide.exe",
        "antigravity.exe",
        "antigravity ide.visualelementsmanifest.xml",
        "dxcompiler.dll"
      ].includes(e)) || (entries.includes("resources.pak") && entries.includes("v8_context_snapshot.bin"));
      if (hasIdeBin) return true;
    }
  } catch (_) { /* ignore */ }
  return false;
}

export interface McpRequestContext {
  client?: string | null;
  sessionId?: string | null;
  workspaceRoot?: string | null;
}

const _mcpContextAls = new AsyncLocalStorage<McpRequestContext>();

function runWithMcpContext<T>(ctx: McpRequestContext, fn: () => T): T {
  return _mcpContextAls.run({
    client: ctx.client !== undefined ? ctx.client : getActiveClient(),
    sessionId: ctx.sessionId !== undefined ? ctx.sessionId : getActiveSessionId(),
    workspaceRoot: ctx.workspaceRoot !== undefined ? ctx.workspaceRoot : getWorkspaceRoot()
  }, fn);
}

function getMcpContext(): McpRequestContext | undefined {
  return _mcpContextAls.getStore();
}

const _rawWs: string | null = process.env.WORKSPACE_ROOT || process.env.KONOHA_WORKSPACE || null;
let _WORKSPACE_ROOT: string | null = (!_rawWs || isIdeInstallationDir(_rawWs))
  ? (!isIdeInstallationDir(process.cwd()) ? process.cwd() : null)
  : _rawWs;
let _ACTIVE_CLIENT: string | null = null;
let _ACTIVE_SESSION_ID: string | null = null;

function getWorkspaceRoot(): string | null {
  const store = _mcpContextAls.getStore();
  if (store && store.workspaceRoot !== undefined) return store.workspaceRoot;
  return _WORKSPACE_ROOT;
}

function setWorkspaceRoot(val: string | null): void {
  const store = _mcpContextAls.getStore();
  if (store) {
    store.workspaceRoot = val;
    return;
  }
  _WORKSPACE_ROOT = val;
}

function getActiveClient(): string | null {
  const store = _mcpContextAls.getStore();
  if (store && store.client !== undefined) return store.client;
  return _ACTIVE_CLIENT;
}

function setActiveClient(val: string | null): void {
  const store = _mcpContextAls.getStore();
  if (store) {
    store.client = val;
    return;
  }
  _ACTIVE_CLIENT = val;
}

function getActiveSessionId(): string | null {
  const store = _mcpContextAls.getStore();
  if (store && store.sessionId !== undefined) return store.sessionId;
  return _ACTIVE_SESSION_ID;
}

function setActiveSessionId(val: string | null): void {
  const store = _mcpContextAls.getStore();
  if (store) {
    store.sessionId = val;
    return;
  }
  _ACTIVE_SESSION_ID = val;
}

function konohaTmp(
  client: string = 'universal',
  arg2: string = 'global',
  arg3: string | null = null
): string {
  if (arg3 !== null) {
    return path.join(KONOHA_DIR, "tmp", client || 'universal', arg2 || 'global', arg3 || 'default');
  }
  return path.join(KONOHA_DIR, "tmp", client || 'universal', arg2 || 'default');
}

function uriToPath(uri: unknown): string | null {
  if (!uri) return null;
  try {
    let p = String(uri);
    if (p.startsWith("file://")) {
      try {
        const url = new URL(p);
        const decodedPath = decodeURIComponent(url.pathname);
        // Preserve UNC hosts: file://server/share → \\server\share (Windows)
        p = url.host ? `//${url.host}${decodedPath}` : decodedPath;
      } catch (_) {
        p = decodeURIComponent(p.substring(7));
      }
    } else if (p.startsWith("file:/")) {
      p = decodeURIComponent(p.substring(5));
    } else {
      p = decodeURIComponent(p);
    }
    if (process.platform === "win32" && p.startsWith("/") && p.length > 2 && p[2] === ":") {
      p = p.substring(1);
    }
    return path.normalize(p);
  } catch {
    return String(uri);
  }
}

function normCase(p: unknown): string {
  if (!p) return "";
  let res = path.resolve(String(p));
  if (process.platform === "win32") res = res.toLowerCase();
  return res;
}

function isPathVisible(filePath: unknown, explicitWorkspace: string | null = null): boolean {
  if (!filePath) return true;
  const normFp = normCase(filePath);
  if (isIdeInstallationDir(normFp)) return false;

  const currentHome = process.env.HOME || process.env.USERPROFILE || HOME;
  const homeDir = normCase(currentHome);
  const sep = path.sep;

  const repoRoot = resolveKernelRepoRoot(__dirname);
  const globalAllowedRoots = [
    normCase(path.join(currentHome, ".agents")),
    normCase(path.join(currentHome, ".konoha")),
    normCase(path.join(currentHome, ".gemini")),
    normCase(path.join(currentHome, ".cursor")),
    normCase(path.join(currentHome, ".claude")),
    normCase(path.join(currentHome, ".commandcode")),
    normCase(path.join(currentHome, ".codex")),
    normCase(path.join(currentHome, ".config", "opencode")),
    normCase(path.join(currentHome, ".opencode")),
    normCase(path.join(currentHome, ".pi")),
    normCase(path.join(currentHome, ".omp")),
    normCase(AGENTS_DIR),
    normCase(GEMINI_DIR),
    normCase(KONOHA_DIR),
    normCase(path.resolve(__dirname, "templates")),
    normCase(path.resolve(repoRoot, "src", "templates")),
    normCase(path.resolve(repoRoot, "templates")),
    normCase(path.resolve(repoRoot, "docs")),
    normCase(path.resolve(__dirname, "docs"))
  ];

  for (const gRoot of globalAllowedRoots) {
    if (gRoot && (normFp === gRoot || normFp.startsWith(gRoot + sep))) {
      return true;
    }
  }

  const workspace = explicitWorkspace || getWorkspaceRoot() || process.env.KONOHA_WORKSPACE || process.env.WORKSPACE_ROOT || process.cwd();
  const currentWorkspace = normCase(workspace);

  const isGenericWorkspace = (
    currentWorkspace === homeDir ||
    currentWorkspace === normCase("/") ||
    (process.platform === "win32" && currentWorkspace.length <= 3)
  );

  if (!isGenericWorkspace) {
    if (normFp === currentWorkspace || normFp.startsWith(currentWorkspace + sep)) {
      return true;
    }
  }

  return false;
}

export {
  runWithMcpContext,
  getMcpContext,
  getWorkspaceRoot,
  setWorkspaceRoot,
  getActiveClient,
  setActiveClient,
  getActiveSessionId,
  setActiveSessionId,
  konohaTmp,
  uriToPath,
  isIdeInstallationDir,
  normCase,
  isPathVisible,
  HOME,
  KONOHA_DIR,
  AGENTS_DIR,
  GEMINI_DIR,
  CURSOR_DIR,
  CLAUDE_DIR
};
