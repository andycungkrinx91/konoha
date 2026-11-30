/**
 * Response headers that cost nothing and close a class of client-side attacks.
 *
 * The CSP keeps `'unsafe-inline'` for script and style: SvelteKit SSR injects an inline
 * hydration bootstrap and components use inline `style="..."` for theme tokens. Tightening
 * that needs `kit.csp` nonces in the frontend build, so it is a coordinated change.
 */
import type { ServerResponse } from 'node:http';

export const UI_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    "connect-src 'self' blob:",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "object-src 'none'",
    "form-action 'self'"
  ].join('; ')
};

export function applyUiSecurityHeaders(res: ServerResponse): void {
  for (const [name, value] of Object.entries(UI_SECURITY_HEADERS)) {
    if (!res.headersSent) res.setHeader(name, value);
  }
}
