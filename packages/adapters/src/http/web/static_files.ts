'use strict';

/**
 * Static file serving for the Web UI: the built SvelteKit output and the repository's
 * `assets/` tree. Extracted from src/web_server.js so that file stays inside the line cap
 * while the request path keeps one place to change how a file is written to the socket.
 */

import * as fs from 'fs';
import type * as http from 'http';
import * as path from 'path';
import { swallow } from '@konoha/kernel';
import { requireHostModule } from '../../host_bridges.js';
import { resolveAdaptersRepoRoot } from '../../repo_root.js';

const deployUtils = requireHostModule<{ resolveWebUiDir: () => string | null }>('deploy_utils');
const WEB_UI_DIR = path.resolve(resolveAdaptersRepoRoot(), 'apps', 'web');

function getDistDir(): string {
  const resolved = deployUtils.resolveWebUiDir();
  if (resolved) {
    const candidateDist = path.join(resolved, 'dist');
    if (fs.existsSync(candidateDist)) return path.resolve(candidateDist);
  }
  const localDist = path.join(WEB_UI_DIR, 'dist');
  return path.resolve(localDist);
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf'
};

function _contentTypeFor(filePath: string): string {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

function _pipeFile(res: http.ServerResponse, filePath: string, contentType: string): http.ServerResponse {
  res.writeHead(200, { 'Content-Type': contentType });
  const stream = fs.createReadStream(filePath);
  stream.on('error', (err) => {
    swallow(err, 'static_files#stream');
    try { res.end(); } catch (_) { /* the socket is already gone */ }
  });
  return stream.pipe(res);
}

function _isRegularFileSafe(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') swallow(err, 'static_files#stat');
    return false;
  }
}

/**
 * Serve a file from the repository's `assets/` directory. Returns false when the path is
 * not a file there, so the caller can fall through to the UI handler.
 */
function serveAssetFile(res: http.ServerResponse, pathname: string): boolean {
  const assetRel = pathname.slice('/assets/'.length).replace(/^\/+/, '');
  const assetsRoot = path.resolve(__dirname, '..', '..', 'assets');
  const rootAssetPath = path.resolve(assetsRoot, assetRel);
  if (!rootAssetPath.startsWith(assetsRoot + path.sep)) return false;
  if (!_isRegularFileSafe(rootAssetPath)) return false;
  _pipeFile(res, rootAssetPath, _contentTypeFor(rootAssetPath));
  return true;
}

function serveDistFile(res: http.ServerResponse, pathname: string, port: number): unknown {
  const distDir = getDistDir();
  const relPath = (pathname === '/' ? 'index.html' : pathname).replace(/^\/+/, '');
  let filePath = path.resolve(distDir, relPath);
  if ((!filePath.startsWith(distDir + path.sep) && filePath !== path.join(distDir, 'index.html')) || !_isRegularFileSafe(filePath)) {
    filePath = path.join(distDir, 'index.html');
  }

  if (_isRegularFileSafe(filePath)) {
    if (path.extname(filePath).toLowerCase() === '.html') {
      res.writeHead(200, { 'Content-Type': _contentTypeFor(filePath) });
      return res.end(fs.readFileSync(filePath, 'utf-8'));
    }
    return _pipeFile(res, filePath, _contentTypeFor(filePath));
  }

  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!DOCTYPE html><html><head><title>Konoha Web UI</title></head><body style="font-family:sans-serif;background:#0f172a;color:#f8fafc;padding:2rem;"><h1>🍃 Konoha Web UI</h1><p>Server running on port ${port}. Frontend initializing...</p></body></html>`);
  return undefined;
}

export {
  WEB_UI_DIR,
  MIME_TYPES,
  getDistDir,
  serveAssetFile,
  serveDistFile
};
