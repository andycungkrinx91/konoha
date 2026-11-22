'use strict';

/**
 * Response headers that cost nothing and close a class of client-side attacks.
 *
 * The CSP keeps `'unsafe-inline'` for script and style: SvelteKit SSR injects an inline
 * hydration bootstrap and components use inline `style="..."` for theme tokens. Tightening
 * that needs `kit.csp` nonces in the frontend build, so it is a coordinated change.
 */

const UI_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "object-src 'none'",
    "form-action 'self'"
  ].join('; ')
};

function applyUiSecurityHeaders(res) {
  for (const [name, value] of Object.entries(UI_SECURITY_HEADERS)) {
    if (!res.headersSent) res.setHeader(name, value);
  }
}

module.exports = { UI_SECURITY_HEADERS, applyUiSecurityHeaders };
