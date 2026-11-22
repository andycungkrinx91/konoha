'use strict';

/**
 * Static file serving for the Web UI: the built SvelteKit output and the repository's
 * `assets/` tree. Extracted from src/web_server.js so that file stays inside the line cap
 * while the request path keeps one place to change how a file is written to the socket.
 */

const fs = require('fs');
const path = require('path');
const deployUtils = require('../deploy_utils');

const WEB_UI_DIR = path.resolve(__dirname, '..', '..', 'apps', 'web');

function getDistDir() {
  const resolved = deployUtils.resolveWebUiDir();
  if (resolved) {
    const candidateDist = path.join(resolved, 'dist');
    if (fs.existsSync(candidateDist)) return candidateDist;
  }
  const localDist = path.join(WEB_UI_DIR, 'dist');
  if (fs.existsSync(localDist)) return localDist;
  const legacyWeb = path.resolve(__dirname, '..', '..', 'web');
  if (fs.existsSync(legacyWeb)) return legacyWeb;
  return localDist;
}

const MIME_TYPES = {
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

function _contentTypeFor(filePath) {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

function _pipeFile(res, filePath, contentType) {
  res.writeHead(200, { 'Content-Type': contentType });
  const stream = fs.createReadStream(filePath);
  stream.on('error', (err) => {
    require('../swallowed_error').swallow(err, 'static_files#stream');
    try { res.end(); } catch (_) { /* the socket is already gone */ }
  });
  return stream.pipe(res);
}

/**
 * Serve a file from the repository's `assets/` directory. Returns false when the path is
 * not a file there, so the caller can fall through to the UI handler.
 */
function serveAssetFile(res, pathname) {
  const assetRel = pathname.slice('/assets/'.length);
  const rootAssetPath = path.resolve(__dirname, '..', '..', 'assets', assetRel);
  if (!fs.existsSync(rootAssetPath) || fs.statSync(rootAssetPath).isDirectory()) return false;
  _pipeFile(res, rootAssetPath, _contentTypeFor(rootAssetPath));
  return true;
}

function serveDistFile(res, pathname, port) {
  const distDir = getDistDir();
  let filePath = path.join(distDir, pathname === '/' ? 'index.html' : pathname);
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(distDir, 'index.html');
  }

  if (fs.existsSync(filePath)) {
    if (path.extname(filePath).toLowerCase() === '.html') {
      res.writeHead(200, { 'Content-Type': _contentTypeFor(filePath) });
      return res.end(fs.readFileSync(filePath, 'utf-8'));
    }
    return _pipeFile(res, filePath, _contentTypeFor(filePath));
  }

  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!DOCTYPE html><html><head><title>Konoha Web UI</title></head><body style="font-family:sans-serif;background:#0f172a;color:#f8fafc;padding:2rem;"><h1>🍃 Konoha Web UI</h1><p>Server running on port ${port}. Frontend initializing...</p></body></html>`);
}

module.exports = {
  WEB_UI_DIR,
  MIME_TYPES,
  getDistDir,
  serveAssetFile,
  serveDistFile
};
