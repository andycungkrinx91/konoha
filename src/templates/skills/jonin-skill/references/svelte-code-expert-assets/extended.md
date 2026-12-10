# svelte-code-expert — Part 2

> Continuation of `svelte-code-expert.md`.

### File Upload Safety

```ts
// +page.server.ts
export const actions = {
  upload: async ({ request, locals }) => {
    if (!locals.user) throw error(401)

    const data = await request.formData()
    const file = data.get('file') as File

    // Validate type (allowlist, not blocklist)
    const allowed = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
    if (!allowed.includes(file.type)) return fail(400, { error: 'Invalid file type' })

    // Validate size (5MB max)
    if (file.size > 5 * 1024 * 1024) return fail(400, { error: 'File too large' })

    // Generate safe filename (never use user-provided name directly)
    const ext = file.name.split('.').pop()?.toLowerCase()
    const safeName = `${crypto.randomUUID()}.${ext}`

    // Store to safe location (outside web root)
    const buffer = Buffer.from(await file.arrayBuffer())
    await writeFile(`/storage/uploads/${safeName}`, buffer)

    return { success: true, filename: safeName }
  },
} satisfies Actions
```

Rules:
- Allowlist MIME types — never blocklist.
- Limit file size server-side.
- Generate random filenames — never trust user-provided names.
- Store uploads outside the web root.
- Scan for malware in production (ClamAV or cloud service).

### Authorization in Load/Actions

```ts
// Always check ownership, not just authentication
export const load: PageServerLoad = async ({ params, locals }) => {
  if (!locals.user) throw redirect(303, '/login')

  const item = await db.getItem(params.id)
  if (!item) throw error(404)

  // Authorization: check ownership
  if (item.userId !== locals.user.id) throw error(403, 'Forbidden')

  return { item }
}
```

- Authenticate in hooks, authorize in load/actions.
- Always check resource ownership, not just logged-in status.
- Return 403 for authorization failures, 401 for authentication failures.

### Security Checklist

- [ ] Auth enforced in `hooks.server.ts` (not UI-only)
- [ ] Security headers set on every response
- [ ] CSRF `checkOrigin: true` (default, never disabled)
- [ ] No `{@html}` with unsanitized user/AI content
- [ ] Secrets in `$env/static/private` or `$env/dynamic/private` only
- [ ] No secrets in `PUBLIC_*` env vars
- [ ] CSP configured in `svelte.config.js`
- [ ] Cookies: `httpOnly`, `secure`, `sameSite: 'none'`
- [ ] Rate limiting on API routes and auth endpoints
- [ ] File uploads: allowlisted types, size limit, random filenames
- [ ] Authorization checks on every load/action (ownership, not just auth)
- [ ] Input validated with Zod/Valibot in every form action
- [ ] Server-only code in `$lib/server/` (never imported client-side)
- [ ] `Origin` header validated in custom `+server.ts` endpoints
- [ ] No sensitive data in universal load functions (`+page.ts`)

---

For Tailwind v4 conventions, see `tailwind-design-system.md`.
For UI components, see `svelte-ui-expert.md`.

## Premium Visual Standards & 3D Interactivity Guidelines

All generated Svelte code must conform to the following baseline visual standards:
1. **4-Stop Analogous OKLCH & Single-Layer Glassmorphism Token Set**: Define canonical `--g1..--g4`, `--bg`, `--text`, `--glass-bg`, `--glass-border`, `--glass-blur` (`20px` light / `24px` dark), and `--glass-highlight` ONCE per mode with clean aliases (`--grad-1..--grad-4`, `--grad-mesh`, `--grad-ambient`, `--bg-canvas`, `--text-primary`, `--bg-glass`, `--border-hairline`, `--glass-specular`). Use one analogous OKLCH hue family across light/dark (`C <= 0.13` light / `<= 0.10` dark, monotonic `L` gap `>= 0.12`, tinted non-`#fff`/`#000` `--bg`, banning `234°–355°`, neon cyan `185°–215°` `C > 0.14`, electric lime, `#3B82F6`, and banned combos), `backdrop-filter: blur(var(--glass-blur)) saturate(180%)`, `color-mix(in oklch, ...)` `--glass-bg`, `1px` `--glass-border`, `@supports not (backdrop-filter: blur(1px))` fallback, NO glass stacked on glass, no colored glow/neon outline, and `>= 4.5:1` worst-case stop contrast. Drive all animations via JS (`svelte/motion` + `motion`, WAAPI, RAF, Canvas/SVG, or first-class Three.js/`@threlte/core` with `THREE.Timer` + `THREE.PCFShadowMap`, `getComputedStyle(...)` token colors, and `onMount`/`onDestroy` cleanup).
2. **Theme Control**: Optional. Render a switcher only when more than one theme exists, persisted under a project-specific key.
3. **Optional 3D Hero**: Only when the brief calls for a banner. Perspective depth, max tilt, autoplay timing, thumbnails, keyboard controls, touch fallback, and reduced-motion behavior are project decisions.
4. **Accessible Interaction**: Use SvelteKit-native routing, semantic controls, focus states, `aria-pressed` where applicable, and teardown for timers, listeners, observers, and animation frames.
5. **Footer Watermark**: Add `Build by konoha` when the selected build contract requires the Konoha shell.

## Development Guidelines

- **Image-to-Code Generation**: Agents can and should generate user interfaces from design images/mockups (such as png, jpg, webp, svg) present in the workspace. The agent must search the directory for design assets, analyze them, and translate the visual mockups into Svelte components.

  ### Svelte-Specific Source-to-Code Design Match Workflow:
  1. **Select Build Method**: If a design mockup folder or reference source code is present, call the `build_from_source` tool. Otherwise, call `build_from_text` and author the 9-field design brief before any visual decision.
  2. **Direct SVG/HTML/Code Translation**: If a design reference file is `.svg`, `.html`, `.xml`, `.tsx`, `.ts`, `.js`, `.css`, view the file's raw content. Translate vectors, structures, or logic directly into Svelte markup/logic. This yields an accurate representation without vision model token overhead.
  3. **Single-Image Vision Reading**: For binary images (`.png`, `.jpg`, `.webp`), open only the primary layout image first using `view_file` to capture page structure.
  4. **Start Development Server**: Bind the SvelteKit development server using `pnpm run dev`.
- **Preserving Existing Codebase (Flow, Logic, and Style)**: When working inside an existing Svelte or Next.js project directory/workdir, the agent is strictly prohibited from altering the existing flow, core logic, or style guidelines of the project. It must respect and follow the current architecture, styling systems (like specific CSS setups or custom Tailwind configs), and logic flows without introducing breaking changes or refactoring existing styles.


## Mandatory Package Manager & Modern Versioning Standards

1. **Strict `pnpm` Only**:
   - ALL dependency installations, script executions, and validation commands MUST use `pnpm` (`pnpm install`, `pnpm run build`, `pnpm dev`, `pnpm add <pkg>`).
   - NEVER use `npm` or `yarn`.

2. **Current Stable Framework Policy (verified 2026-08-27)**:
   - Resolve package versions from official release pages and the pnpm registry immediately before scaffolding; never treat this document as a permanent `latest` pin.
   - Tested stable baselines: **Next.js 16.3 + React 19**, **SvelteKit 2 stable + Svelte 5** (SvelteKit 3 is release-candidate and must not be selected unless explicitly requested), **Nuxt 4.3 + Vue 3.5**, and **Angular 20+** with standalone components and Signals.
   - Use the framework's mandated styling approach (fully custom-themed Tailwind v4 for Next.js, scoped `<style>` blocks for SvelteKit, hand-written theme for Nuxt, SCSS for Angular) and the framework-specific Phosphor Icons package (`@phosphor-icons/react` / `@phosphor-icons/web` / `@phosphor-icons/vue`) — never a Lucide package. Commit the generated `pnpm-lock.yaml`, run `pnpm audit --audit-level=high`, and run every framework validation command before completion.


### Pre-Scaffolding Security & CVE Pre-Flight Standards
- **Zero-Day & CVE Vulnerability Guard**: Verify all package versions against known security advisories before installation.
- **Audit Verification on First Init**: Run `pnpm audit --audit-level=high` after installation and require zero high or critical vulnerabilities.
- **Supply-Chain Hardening**: Use exact or strict caret ranges for verified stable releases (e.g. Next.js 16 / React 19, Svelte 5, Nuxt 3.15+, Angular 19+).
