import * as path from 'node:path';
import { log, verboseLog, type BridgeUiContext } from '../utils';
import { extractText } from '../images';
import { discoverSidecar, type SidecarDiscoveryContext, type SidecarInfo } from './discovery';
import { makeH2JsonCall, makeH2ProtoCall, makeH2ProtoStreamingCall } from './rpc';
import { encodeProto, decodeProto } from './proto';

interface WorkspaceFolderRef {
  uri: { fsPath: string };
  name: string;
}

interface VscodeCascadeLike {
  Uri?: { file(p: string): { fsPath: string } };
  workspace: {
    workspaceFolders?: WorkspaceFolderRef[] | null;
    updateWorkspaceFolders?: (start: number, deleteCount: number, ...foldersToAdd: WorkspaceFolderRef[]) => boolean;
  };
}

let vscode: VscodeCascadeLike;
try {
  vscode = require('vscode') as VscodeCascadeLike;
} catch {
  vscode = require('../vscode-mock') as VscodeCascadeLike;
}

export interface ChatMessageInput {
  role?: string;
  content?: unknown;
}

export interface SidecarImageInput {
  mimeType?: string;
  base64Data: string;
}

export interface CascadeRecord {
  id: string;
  lastUsed: number;
}

export interface CascadeContext extends BridgeUiContext, SidecarDiscoveryContext {
  sessionId?: string;
  isWorkspaceSwitching?: boolean;
  cascadePromises: Map<string, Promise<string>>;
  activeCascades: Map<string, CascadeRecord>;
}

interface TrajectoryStep {
  type?: string;
  errorMessage?: unknown;
  plannerResponse?: {
    modifiedResponse?: string;
    response?: string;
    content?: string;
    thinking?: string;
  };
}

interface TrajectoryResponse {
  status?: string;
  trajectory?: {
    steps?: TrajectoryStep[];
  };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Proto-compatible Metadata builder matching exa.codeium_common_pb.Metadata. */
function buildMetadata(ctx: CascadeContext): Record<string, string> {
  return {
    ideName: 'antigravity',
    extensionName: 'antigravity',
    extensionVersion: '0.2.0',
    os: process.platform,
    sessionId: ctx.sessionId || '',
  };
}

function getConversationKey(messages: readonly ChatMessageInput[], workspaceDir: string | null | undefined): string {
  const userMsgs = messages.filter((m) => m.role === 'user').map((m) => extractText(m.content));
  const prefix = workspaceDir ? path.basename(workspaceDir) : 'default';
  if (userMsgs.length === 0) return `${prefix}_system_${Date.now()}`;
  return `${prefix}_${userMsgs[0].substring(0, 50)}`;
}

async function _switchWorkspaceStrict(
  ctx: CascadeContext,
  workspaceDir: string | null | undefined,
  vlog: (msg: string) => void
): Promise<WorkspaceFolderRef[] | null> {
  if (!workspaceDir || !vscode.Uri || typeof vscode.workspace.updateWorkspaceFolders !== 'function') return null;
  const targetUri = vscode.Uri.file(workspaceDir);
  const currentFolders = vscode.workspace.workspaceFolders || [];
  const currentFsPaths = currentFolders.map((f) => f.uri.fsPath);
  const isStrictMatch = currentFsPaths.length === 1 && currentFsPaths[0] === workspaceDir;
  if (isStrictMatch) {
    vlog(`  📂 Workspace already exclusively correct: ${workspaceDir}`);
    return null;
  }
  const originalFolders = currentFolders.map((f) => ({ uri: f.uri, name: f.name }));
  const success = vscode.workspace.updateWorkspaceFolders(0, currentFolders.length, {
    uri: targetUri,
    name: path.basename(workspaceDir),
  });
  if (success) {
    vlog(`  📂 Switched workspace strictly to: ${workspaceDir}`);
    await new Promise((r) => setTimeout(r, 1000));
    return originalFolders;
  }
  log(ctx, '  ⚠️ updateWorkspaceFolders failed');
  return null;
}

interface CreateSessionOpts {
  ctx: CascadeContext;
  workspaceDir: string | null;
  workspaceUri: string | null;
  lsPort: number;
  mainCsrf: string;
  info: SidecarInfo;
  vlog: (msg: string) => void;
}

async function _createCascadeSession(opts: CreateSessionOpts): Promise<string> {
  const { ctx, workspaceDir, workspaceUri, lsPort, mainCsrf, info, vlog } = opts;
  while (ctx.isWorkspaceSwitching) await new Promise((r) => setTimeout(r, 100));
  ctx.isWorkspaceSwitching = true;
  try {
    const originalFolders = await _switchWorkspaceStrict(ctx, workspaceDir, vlog);
    const startPayload: Record<string, unknown> = {
      metadata: buildMetadata(ctx),
      source: 1,
    };
    if (workspaceUri) {
      startPayload.workspaceUris = [workspaceUri];
    }
    const startBytes = encodeProto('exa.language_server_pb.StartCascadeRequest', startPayload);
    const respBytes = await makeH2ProtoCall(lsPort, mainCsrf, info.certPath, 'StartCascade', startBytes);
    const startResult = decodeProto('exa.language_server_pb.StartCascadeResponse', respBytes);
    const newId = typeof startResult.cascadeId === 'string' ? startResult.cascadeId : '';

    if (originalFolders && originalFolders.length > 0 && typeof vscode.workspace.updateWorkspaceFolders === 'function') {
      const current = vscode.workspace.workspaceFolders || [];
      vscode.workspace.updateWorkspaceFolders(0, current.length, ...originalFolders);
      vlog(`  ♻️ Restored ${originalFolders.length} workspace folders`);
    }

    if (!newId) throw new Error('StartCascade failed to return cascadeId');
    return newId;
  } finally {
    ctx.isWorkspaceSwitching = false;
  }
}

async function _resolveCascadeId(
  convKey: string,
  opts: CreateSessionOpts,
  attempt: number
): Promise<string> {
  const { ctx, vlog } = opts;
  const inflight = ctx.cascadePromises.get(convKey);
  if (inflight) {
    vlog(`  ♻️ Awaiting concurrent cascade creation for conv: ${convKey.replace(/\n/g, '')}...`);
    const cascadeId = await inflight;
    vlog(`  ♻️ Concurrently Reused cascade: ${cascadeId.substring(0, 8)}`);
    return cascadeId;
  }
  const active = ctx.activeCascades.get(convKey);
  if (active && Date.now() - active.lastUsed < 1000 * 60 * 60 * 4) {
    active.lastUsed = Date.now();
    vlog(`  ♻️ Reused existing conversation: ${active.id.substring(0, 8)}`);
    return active.id;
  }
  const promise = _createCascadeSession(opts);
  ctx.cascadePromises.set(convKey, promise);
  try {
    const cascadeId = await promise;
    ctx.activeCascades.set(convKey, { id: cascadeId, lastUsed: Date.now() });
    log(ctx, `  🆕 New Cascade created: ${cascadeId.substring(0, 8)} (attempt ${attempt + 1})`);
    return cascadeId;
  } finally {
    ctx.cascadePromises.delete(convKey);
  }
}

function _buildSendPayload(
  ctx: CascadeContext,
  cascadeId: string,
  userMessage: string,
  modelValue: number,
  workspaceUri: string | null,
  images: readonly SidecarImageInput[]
): Record<string, unknown> {
  const conversationalConfig: Record<string, unknown> = { agenticMode: false };
  if (workspaceUri) {
    conversationalConfig.overrideWorkspaceDirExperimentalUseOnly = workspaceUri;
  }
  const sendPayload: Record<string, unknown> = {
    cascadeId,
    items: [{ text: userMessage }],
    metadata: buildMetadata(ctx),
    clientType: 1,
    messageOrigin: 1,
    cascadeConfig: {
      plannerConfig: {
        conversational: conversationalConfig,
        requestedModel: { model: modelValue },
      },
    },
  };
  // Inject images via `media` (field 14) with raw bytes; field 6 is deprecated.
  if (images && images.length > 0) {
    sendPayload.media = images.map((img) => ({
      mimeType: img.mimeType || 'image/png',
      inlineData: new Uint8Array(Buffer.from(img.base64Data, 'base64')),
    }));
  }
  return sendPayload;
}

async function callSidecarChat(
  ctx: CascadeContext,
  messages: readonly ChatMessageInput[],
  modelValue = 1035,
  workspaceDir: string | null = null,
  workspaceUri: string | null = null,
  images: readonly SidecarImageInput[] = [],
): Promise<string> {
  const info = await discoverSidecar(ctx);
  if (!info) throw new Error('Sidecar not discovered');

  const userMessage = messages
    .filter((m) => m.role === 'user')
    .map((m) => extractText(m.content))
    .join('\n');
  const mainCsrf = info.csrfTokens[0] || '';
  const vlog = (msg: string): void => verboseLog(ctx, msg);

  const lsPorts = info.actualPorts.filter((p) => p !== info.extensionServerPort);
  let lsPort: number | null = null;
  for (const port of lsPorts) {
    try {
      await makeH2JsonCall(port, mainCsrf, info.certPath, 'GetStatus', {});
      lsPort = port;
      break;
    } catch (err) {
      vlog(`  port ${port} failed: ${errorMessage(err).substring(0, 40)}`);
    }
  }
  if (!lsPort) throw new Error('No reachable LS port');

  const convKey = getConversationKey(messages, workspaceDir);
  const MAX_RETRIES = 3;
  const RETRY_DELAY_MS = 10000;

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    if (attempt > 0) {
      log(ctx, `  ⏳ Retry ${attempt + 1}/${MAX_RETRIES} after ${RETRY_DELAY_MS / 1000}s backoff...`);
      await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    }

    const cascadeId = await _resolveCascadeId(convKey, { ctx, workspaceDir, workspaceUri, lsPort, mainCsrf, info, vlog }, attempt);
    const sendPayload = _buildSendPayload(ctx, cascadeId, userMessage, modelValue, workspaceUri, images);
    if (images && images.length > 0) {
      vlog(`  🖼️ Injected ${images.length} image(s) via media field into payload`);
    }

    try {
      const sendBytes = encodeProto('exa.language_server_pb.SendUserCascadeMessageRequest', sendPayload);
      await makeH2ProtoStreamingCall(lsPort, mainCsrf, info.certPath, 'SendUserCascadeMessage', sendBytes);
      log(ctx, `  ✅ SendUserCascadeMessage dispatched (attempt ${attempt + 1})`);
      vlog(`  📦 Payload: ${JSON.stringify(sendPayload).substring(0, 1000)}`);
    } catch (err) {
      log(ctx, `  ⚠️ SendUserCascadeMessage failed: ${errorMessage(err).substring(0, 60)}`);
      ctx.activeCascades.delete(convKey);
      continue;
    }

    const pollStart = Date.now();
    const maxWait = 300000;
    let shouldAbortRetries = false;
    while (Date.now() - pollStart < maxWait) {
      await new Promise((r) => setTimeout(r, 1500));
      const elapsed = Math.round((Date.now() - pollStart) / 1000);
      try {
        const traj = (await makeH2JsonCall(lsPort, mainCsrf, info.certPath, 'GetCascadeTrajectory', { cascadeId })) as TrajectoryResponse | null;
        const steps = (traj && traj.trajectory && traj.trajectory.steps) || [];
        const status = traj && traj.status;
        vlog(`  [poll ${elapsed}s] steps=${steps.length} status=${status}`);

        if (steps.length > 0 && status === 'CASCADE_RUN_STATUS_IDLE') {
          for (const step of [...steps].reverse()) {
            if (step.type !== 'CORTEX_STEP_TYPE_PLANNER_RESPONSE' || !step.plannerResponse) continue;
            const pr = step.plannerResponse;
            const text = pr.modifiedResponse || pr.response || pr.content || pr.thinking;
            if (text && text.trim().length >= 3) {
              log(ctx, `✅ Response ready (${text.length} chars, attempt ${attempt + 1})`);
              return text.trim();
            }
          }
          const isCapacity = steps.some(
            (s) =>
              s.type === 'CORTEX_STEP_TYPE_ERROR_MESSAGE' &&
              JSON.stringify(s.errorMessage || '').toLowerCase().includes('capacity'),
          );
          if (isCapacity) {
            log(ctx, `  🛑 Capacity error (attempt ${attempt + 1}), failing fast (no retry to preserve quota)`);
            shouldAbortRetries = true;
          } else {
            log(ctx, `  ⚠️ IDLE with no PLANNER_RESPONSE after ${elapsed}s`);
          }
          ctx.activeCascades.delete(convKey);
          break;
        }
      } catch (err) {
        vlog(`  [poll error] ${errorMessage(err).substring(0, 80)}`);
      }
    }
    if (shouldAbortRetries) break;
    ctx.activeCascades.delete(convKey);
  }

  throw new Error(`Cascade failed after ${MAX_RETRIES} attempts (model capacity exhausted)`);
}

export { getConversationKey, callSidecarChat };
