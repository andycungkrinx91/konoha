import * as fs from 'node:fs';
import * as path from 'node:path';
import { extractText } from './images';
import { BridgeUiContext, log } from './utils';

export interface WorkspaceFolderLike {
  uri: {
    scheme: string;
    fsPath: string;
  };
}

interface VscodeWorkspaceLike {
  workspace: {
    workspaceFolders?: WorkspaceFolderLike[] | null;
  };
}

export interface BridgeMessageLike {
  role?: string;
  content?: unknown;
}

export interface WorkspacePayloadLike {
  workspace_dir?: string;
}

export interface WorkspaceRequestLike {
  headers?: Record<string, string | string[] | undefined>;
}

export interface ResolvedWorkspace {
  workspaceDir: string | null;
  workspaceUri: string | null;
}

let vscode: VscodeWorkspaceLike | undefined;
try {
  vscode = require('vscode') as VscodeWorkspaceLike;
} catch {
  try {
    vscode = require('./vscode-mock') as VscodeWorkspaceLike;
  } catch {
    /* intentional best-effort fallback: failure here must never crash tests outside VS Code */
  }
}

// Workspace Detection
// Resolves the workspace directory from the request
// payload, headers, or VS Code workspace folders.

function _detectWorkspaceFromPromptText(allText: string): string | null {
  const explicitMatch = allText.match(
    /(?:working in.*?directory|current workspace|workspace directory).*?([a-zA-Z]:\\[^\s"'>]+)/i,
  );
  if (explicitMatch) {
    const candidate = explicitMatch[1].trim();
    if (fs.existsSync(candidate)) return candidate;
  }
  const slnMatch = allText.match(/([a-zA-Z]:\\[^\s"'>]+\.sln)/i);
  if (slnMatch && fs.existsSync(slnMatch[1])) {
    return path.dirname(slnMatch[1]);
  }
  return null;
}

function _scoreSiblingDirectories(
  folders: readonly WorkspaceFolderLike[] | null | undefined,
  allText: string
): string | null {
  if (!folders || folders.length === 0 || folders[0].uri.scheme !== 'file') return null;
  const currentRoot = folders[0].uri.fsPath;
  const parentDir = path.dirname(currentRoot);
  if (!fs.existsSync(parentDir)) return null;

  const siblings = fs
    .readdirSync(parentDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => ({ path: path.join(parentDir, d.name), name: d.name }));

  let bestMatch: string | null = null;
  let bestScore = 0;
  for (const { path: p, name } of siblings) {
    if (name.length < 4) continue;
    const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const score = (allText.match(new RegExp(`\\b${escapedName}\\b`, 'gi')) || []).length;
    if (score > bestScore) {
      bestScore = score;
      bestMatch = p;
    }
  }
  return bestScore > 0 ? bestMatch : null;
}

function _inferWorkspaceFromMessages(
  ctx: BridgeUiContext,
  messages: readonly BridgeMessageLike[]
): string | null {
  try {
    const sysMsgs = messages
      .filter((m) => m.role === 'system')
      .map((m) => extractText(m.content))
      .join('\n');
    const usrMsgs = messages
      .filter((m) => m.role === 'user')
      .map((m) => extractText(m.content))
      .join('\n');
    const allText = `${sysMsgs}\n${usrMsgs}`;

    const fromText = _detectWorkspaceFromPromptText(allText);
    if (fromText) return fromText;

    const folders = vscode?.workspace?.workspaceFolders;
    const fromSiblings = _scoreSiblingDirectories(folders, allText);
    if (fromSiblings) {
      log(ctx, `📂 Guessed workspace from prompt keywords: ${fromSiblings}`);
      return fromSiblings;
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    log(ctx, `⚠️ Workspace auto-detect failed: ${msg}`);
  }
  return null;
}

/**
 * Resolve the workspace directory and file URI from the request context.
 * Priority: request body > header > message content heuristics > VS Code workspace.
 */
function resolveWorkspace(
  ctx: BridgeUiContext,
  messages: readonly BridgeMessageLike[],
  payload: WorkspacePayloadLike,
  req: WorkspaceRequestLike
): ResolvedWorkspace {
  const rawHeader = req?.headers?.['x-workspace-dir'];
  const headerDir = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  let workspaceDir: string | null = payload?.workspace_dir || headerDir || null;

  if (!workspaceDir) {
    workspaceDir = _inferWorkspaceFromMessages(ctx, messages || []);
  }

  if (!workspaceDir) {
    const folders = vscode?.workspace?.workspaceFolders;
    if (folders && folders.length > 0 && folders[0].uri.scheme === 'file') {
      workspaceDir = folders[0].uri.fsPath;
    }
  }

  let workspaceUri: string | null = null;
  if (workspaceDir) {
    workspaceUri = 'file:///' + workspaceDir.replace(/\\/g, '/');
    log(ctx, `📂 Workspace: ${workspaceDir} -> ${workspaceUri}`);
  } else {
    log(ctx, '⚠️ No workspace dir resolved — Antigravity may pick a random project');
  }

  return { workspaceDir, workspaceUri };
}

export { resolveWorkspace };
