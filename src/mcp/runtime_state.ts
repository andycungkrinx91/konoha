'use strict';

export {
  runWithMcpContext,
  getMcpContext,
  getWorkspaceRoot,
  setWorkspaceRoot,
  getActiveClient,
  setActiveClient,
  getActiveSessionId,
  setActiveSessionId,
  mapClientName,
  detectClientFromEnv,
  resolveClientIdentity,
  resolveSessionIdForClientEnv,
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
} from '@konoha/kernel';
