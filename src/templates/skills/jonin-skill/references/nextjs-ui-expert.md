# Next.js 16 UI Expert & Universal Archetype Blueprints

Canonical design system directives and production blueprints for **Next.js 16.3 App Router (`app/`)** web applications supporting all major archetypes: **E-commerce, Admin & Metric Infra Dashboards, Portfolios, SaaS Landing Pages, and Corporate Profiles**.

---

## 🎨 Universal UI/UX & Storytelling Invariants (Next.js 16 App Router)

### 1. Creative Direction, Compact Navigation & Color Guardrails
- **Creative Direction**: Be as creative, bold, and unexpected as possible in layout, motion, interaction, and visual effects tailored to the 9-field design brief; reject SaaS/AI template defaults, with no restrictions on effect types, choreography, or composition beyond the technical, color, and glass guardrails. Place the brand identity cleanly on the left of a horizontal header (`flex items-center justify-between`).
- **Compact Desktop Nav, Mobile-Only Dock & Zero Hamburger**: Select seeded `desktop_nav_pattern` (`floating-frosted-capsule`, `split-command-pill`, `compact-side-rail`, `editorial-popover-bar`; `14px-16px` items, `min-h-[44px]`). Mobile (`<768px`) uses ONLY a mobile-only `data-bottom-dock` (`md:hidden` so hidden/non-interactive on desktop); strictly ban hamburger toggles, mobile drawers, slide-out menus, and oversized full-screen display-font menu overlays (`>=24px` nav links or `inset-0` overlays).
- **Full-Width Photographic Hero Banner & First-Class Three.js**: Hero (`>= 4` slides when carousel fits) spans full width edge-to-edge (`w-full`, zero `max-width`/boxed/rounded wrapper) with real full-bleed photographic `<img>` / `<Image>` media (`object-cover`) or frameless transparent 3D (no card box, border, opaque bg, or white panel; ban boxed `<svg>` placeholders). Three.js (`three`, `@react-three/fiber`) + WebGL + Canvas are FIRST-CLASS supported in Next.js (`'use client'` + `useEffect` mount/cleanup, `THREE.Timer` or RAF delta + `THREE.PCFShadowMap`, CSS token colors via `getComputedStyle(...)`).
- **4-Stop Analogous OKLCH Palette & Banned Hues**: Use one analogous OKLCH hue family across light and dark modes (chroma `<= 0.13` light / `<= 0.10` dark, monotonic lightness steps `>= 0.12`, tinted non-`#fff`/`#000` `--bg`). Strictly ban hues `255°–355°` and `234°–255°` (`purple`, `violet`, `indigo`, `magenta`, `fuchsia`, `orchid`, `hot pink`, `lavender`, `lilac`, `periwinkle`, `royal blue`), neon cyan (`185°–215°`, chroma `> 0.14`), electric lime, default SaaS blue (`#3B82F6` & neighbors), and banned combos (`orange->pink`, `teal->purple`, `cyan->magenta`, complementary pairs).

### 2. Adaptive Contrast, Single-Layer Glassmorphism & Runtime Hygiene
- Emit canonical tokens ONCE per mode (`--g1..--g4`, `--bg`, `--text`, `--glass-bg`, `--glass-border`, `--glass-blur` `20px` light / `24px` dark, `--glass-highlight`) with clean aliases (`--grad-1: var(--g1)`..`--grad-4: var(--g4)`, `--grad-mesh`, `--grad-ambient`, `--bg-canvas: var(--bg)`, `--text-primary: var(--text)`, `--bg-glass: var(--glass-bg)`, `--border-hairline: var(--glass-border)`, `--header-scrolled-bg`, `--header-scrolled-fg`). Ban `background-blend-mode: screen` washout.
- Apply **single-layer glassmorphism** (`backdrop-filter: blur(var(--glass-blur)) saturate(180%)`, translucent `color-mix(in oklch, ...)` `--glass-bg`, `1px` `--glass-border`, `inset 0 1px 0` `--glass-highlight`, `@supports not (backdrop-filter: blur(1px))` solid fallback, real tonal variation behind glass) across top-level cards, banners, carousels, nav/popovers/menus, and mobile dock. Strictly enforce **NO glass stacked on glass**, **no colored glow / no neon outline**, and `>= 4.5:1` (`>= 3:1` large) WCAG AA contrast against the worst-case gradient stop behind every card in both modes. Guard `localStorage` via `useMounted()`.

### 3. JS-Driven Choreography (`motion/react`), Touch Safety & Zero Clock Deprecations
- Every animation and visual effect MUST be JS-driven (never CSS-only `:hover` or `transition:` alone): `motion/react` (`motion.*`, `AnimatePresence`, `LayoutGroup`/`layoutId`, `variants` + `staggerChildren`, `useScroll`/`useTransform`, `whileHover`/`whileInView` spring physics + `useReducedMotion`), Web Animations API, `requestAnimationFrame`, Canvas, WebGL/Three.js, or SVG scripting (CSS is supporting only). Read palette values from CSS variable tokens (`getComputedStyle` or `var(--...)`) — NEVER hardcode colors in JS. Apply `touch-action: none` on `@use-gesture`/drag targets; ban deprecated `THREE.Clock` and `PCFSoftShadowMap` (use `THREE.Timer` or RAF delta + `THREE.PCFShadowMap`); enforce zero console/build warnings.

### 4. Konoha Signature & Zero Errors Quality Gate
- Include `<meta name="generator" content="Build by konoha">` in `app/layout.tsx` metadata (`other: { generator: 'Build by konoha' }` or `generator: 'Build by konoha'`) and render the visible text `Build by konoha` in `<footer>`.
- Scaffolding MUST include `@phosphor-icons/react` or hand-exported inline SVG icon components — NEVER `lucide-react` and zero emojis anywhere in UI copy or controls.
- Do not claim completion until `pnpm run build` and `pnpm run lint` pass cleanly with **0 errors and 0 warnings**.

---

## 🛠️ Canonical Code Blueprints

### Blueprint 1: `app/globals.css` (Project Token Set)

```css
@import "tailwindcss";

@layer base {
  :root,
  [data-theme="light"] {
    --bg: oklch(0.96 0.012 72);
    --text: oklch(0.18 0.018 48);
    --g1: oklch(0.76 0.11 76);
    --g2: oklch(0.64 0.12 62);
    --g3: oklch(0.52 0.12 48);
    --g4: oklch(0.40 0.10 38);
    --glass-bg: color-mix(in oklch, color-mix(in oklch, var(--bg) 86%, var(--g1)) 76%, transparent);
    --glass-border: color-mix(in oklch, var(--text) 14%, transparent);
    --glass-blur: 20px;
    --glass-highlight: inset 0 1px 0 color-mix(in oklch, var(--bg) 72%, transparent), 0 14px 36px color-mix(in oklch, var(--text) 10%, transparent);
    --header-scrolled-bg: color-mix(in oklch, var(--bg) 92%, var(--g1));
    --header-scrolled-fg: var(--text);

    /* Canonical aliases (defined once) */
    --bg-canvas: var(--bg);
    --text-primary: var(--text);
    --text-muted: color-mix(in oklch, var(--text) 68%, var(--bg));
    --bg-glass: var(--glass-bg);
    --border-hairline: var(--glass-border);
    --glass-specular: var(--glass-highlight);
    --grad-1: var(--g1);
    --grad-2: var(--g2);
    --grad-3: var(--g3);
    --grad-4: var(--g4);
    --grad-mesh: linear-gradient(135deg, var(--grad-1) 0%, var(--grad-2) 34%, var(--grad-3) 68%, var(--grad-4) 100%);
    --grad-ambient: radial-gradient(circle at 14% 18%, color-mix(in oklch, var(--grad-1) 20%, transparent) 0%, transparent 48%), radial-gradient(circle at 86% 16%, color-mix(in oklch, var(--grad-2) 18%, transparent) 0%, transparent 46%), radial-gradient(circle at 78% 82%, color-mix(in oklch, var(--grad-3) 16%, transparent) 0%, transparent 52%), radial-gradient(circle at 18% 84%, color-mix(in oklch, var(--grad-4) 18%, transparent) 0%, transparent 50%);
    --theme-primary: var(--grad-3);
    --theme-primary-hover: var(--grad-2);
    --theme-secondary: color-mix(in oklch, var(--grad-3) 18%, transparent);
    --theme-accent: var(--grad-4);
    --theme-bg: var(--bg);
    --theme-card: var(--glass-bg);
    --theme-text: var(--text);
    --theme-muted: var(--text-muted);
    --theme-border: var(--glass-border);
  }
  [data-theme="dark"] {
    --bg: oklch(0.14 0.014 45);
    --text: oklch(0.94 0.012 72);
    --g1: oklch(0.32 0.08 40);
    --g2: oklch(0.45 0.09 52);
    --g3: oklch(0.58 0.095 64);
    --g4: oklch(0.71 0.09 76);
    --glass-bg: color-mix(in oklch, color-mix(in oklch, var(--bg) 84%, var(--g1)) 74%, transparent);
    --glass-border: color-mix(in oklch, var(--text) 18%, transparent);
    --glass-blur: 24px;
    --glass-highlight: inset 0 1px 0 color-mix(in oklch, var(--text) 20%, transparent), 0 16px 40px color-mix(in oklch, var(--bg) 52%, transparent);
    --header-scrolled-bg: color-mix(in oklch, var(--bg) 92%, var(--g1));
    --header-scrolled-fg: var(--text);
  }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) {
      --bg: oklch(0.14 0.014 45);
      --text: oklch(0.94 0.012 72);
      --g1: oklch(0.32 0.08 40);
      --g2: oklch(0.45 0.09 52);
      --g3: oklch(0.58 0.095 64);
      --g4: oklch(0.71 0.09 76);
      --glass-bg: color-mix(in oklch, color-mix(in oklch, var(--bg) 84%, var(--g1)) 74%, transparent);
      --glass-border: color-mix(in oklch, var(--text) 18%, transparent);
      --glass-blur: 24px;
      --glass-highlight: inset 0 1px 0 color-mix(in oklch, var(--text) 20%, transparent), 0 16px 40px color-mix(in oklch, var(--bg) 52%, transparent);
      --header-scrolled-bg: color-mix(in oklch, var(--bg) 92%, var(--g1));
      --header-scrolled-fg: var(--text);
    }
  }
}

body {
  background-color: var(--bg);
  background-image: var(--grad-ambient);
  color: var(--text);
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  overflow-x: hidden;
}

.glass-surface, .glass-card, article, .card, .bento-tile, .product-card, .feature-card, .metric-card, .content-card, .banner, .popover, .nav-capsule {
  background: linear-gradient(145deg, var(--glass-bg), color-mix(in oklch, var(--bg) 62%, transparent));
  backdrop-filter: blur(var(--glass-blur)) saturate(180%);
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(180%);
  border: 1px solid var(--glass-border);
  box-shadow: var(--glass-highlight);
}
@supports not (backdrop-filter: blur(1px)) {
  .glass-surface, .glass-card, article, .card, .bento-tile, .product-card, .feature-card, .metric-card, .content-card, .banner, .popover, .nav-capsule {
    background: color-mix(in oklch, var(--bg) 92%, var(--g1));
  }
}

.hero-3d-stage { perspective: 1200px; transform-style: preserve-3d; }
.bottom-dock { position: fixed; left: 50%; transform: translateX(-50%); bottom: calc(0.75rem + env(safe-area-inset-bottom)); z-index: 910; backdrop-filter: blur(var(--glass-blur)) saturate(180%); -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(180%); }

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}
```

---

### Blueprint 2: `components/DashboardShell.tsx` & `DashboardSidebar.tsx` (Admin & Infra Dashboard)

```tsx
'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { motion } from 'motion/react';
import { SquaresFour, HardDrives, ChartBar, Users, Gear, Bell, MagnifyingGlass, ShieldCheck } from '@phosphor-icons/react/dist/ssr';

export interface SidebarItem {
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: string | number;
}

export function DashboardSidebar({ brandName, items }: { brandName: string; items: SidebarItem[] }) {
  const pathname = usePathname();

  return (
    <aside className="hidden lg:flex w-64 flex-col border-r border-[var(--border-hairline)] glass-surface min-h-screen sticky top-0 shrink-0">
      {/* Brand Logo Header */}
      <div className="h-16 flex items-center gap-3 px-6 border-b border-[var(--border-hairline)]">
        <div className="h-9 w-9 rounded-xl bg-[image:var(--grad-mesh)] flex items-center justify-center text-white font-black text-lg shadow-sm">
          {brandName.charAt(0)}
        </div>
        <span className="font-bold text-lg text-[var(--text-primary)] tracking-tight">{brandName}</span>
      </div>

      {/* Navigation Menu */}
      <nav className="flex-1 px-4 py-6 space-y-1.5 overflow-y-auto">
        {items.map((item) => {
          const Icon = item.icon;
          const isActive = pathname === item.href;
          return (
            <motion.div key={item.href} whileHover={{ x: 3 }} whileTap={{ scale: 0.98 }} transition={{ type: 'spring', stiffness: 360, damping: 24 }} className="relative">
              {isActive && <motion.span layoutId="sidebar-active-pill" transition={{ type: 'spring', stiffness: 380, damping: 28 }} style={{ backgroundImage: 'var(--grad-mesh)' }} className="absolute inset-0 -z-10 rounded-xl opacity-25 border border-[var(--border-hairline)]" />}
              <Link href={item.href} className={`flex items-center justify-between px-3.5 py-2.5 rounded-xl text-sm font-medium ${isActive ? 'text-[var(--theme-primary)] font-semibold' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'}`}>
                <div className="flex items-center gap-3">
                  <Icon className={`h-5 w-5 ${isActive ? 'text-[var(--theme-primary)]' : 'text-[var(--text-muted)]'}`} />
                  <span>{item.label}</span>
                </div>
                {item.badge && <span className="rounded-full bg-[var(--theme-primary)]/15 px-2 py-0.5 text-xs font-semibold text-[var(--theme-primary)]">{item.badge}</span>}
              </Link>
            </motion.div>
          );
        })}
      </nav>
      <div className="p-4 border-t border-[var(--glass-border)]">
        <div className="flex items-center gap-3 p-2 rounded-xl border border-[var(--glass-border)] bg-[color-mix(in_oklch,var(--bg)_90%,var(--g1)_10%)]">
          <div className="h-8 w-8 rounded-full bg-[var(--theme-primary)]/20 text-[var(--theme-primary)] flex items-center justify-center font-bold text-xs">OP</div>
          <div className="flex-1 min-w-0">
            <p className="text-xs font-semibold text-[var(--text-primary)] truncate">Admin Operator</p>
            <p className="text-[10px] text-[var(--text-muted)] truncate flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500 inline-block" />Connected</p>
          </div>
        </div>
      </div>
    </aside>
  );
}

export function DashboardHeader({ title }: { title: string }) {
  return (
    <header className="sticky top-0 z-30 h-16 border-b border-[var(--border-hairline)] glass-surface px-4 sm:px-6 lg:px-8 flex items-center justify-between">
      <div className="flex items-center gap-4">
        <h1 className="text-lg font-bold text-[var(--text-primary)]">{title}</h1>
      </div>

      <div className="flex items-center gap-3">
        <div className="relative hidden sm:block">
          <MagnifyingGlass className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[var(--text-muted)]" />
          <input
            type="text"
            placeholder="Search resources, nodes, users..."
            className="h-9 w-64 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-glass)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] pl-9 pr-4 text-xs focus:outline-hidden focus:ring-2 focus:ring-[var(--theme-primary)]"
          />
        </div>
        <motion.button whileHover={{ scale: 1.06 }} whileTap={{ scale: 0.94 }} transition={{ type: 'spring', stiffness: 380, damping: 24 }} className="relative rounded-xl border border-[var(--glass-border)] bg-[color-mix(in_oklch,var(--bg)_90%,var(--g1)_10%)] p-2 text-[var(--text-muted)] hover:text-[var(--text-primary)]">
          <Bell className="h-5 w-5" />
          <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-red-500" />
        </motion.button>
      </div>
    </header>
  );
}
```

---

### Blueprint 3: `components/MetricWidgets.tsx` (SSR-Safe KPI Cards & Pure SVG Area Chart)

```tsx
'use client';

import React from 'react';
import { motion } from 'motion/react';
import { TrendUp, TrendDown, ArrowUpRight } from '@phosphor-icons/react/dist/ssr';

export interface MetricCardProps {
  label: string;
  value: string;
  trend: string;
  isPositive: boolean;
  subtext: string;
}

export function MetricCard({ label, value, trend, isPositive, subtext }: MetricCardProps) {
  return (
    <motion.article initial={{ opacity: 0, y: 12 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, amount: 0.2 }} whileHover={{ y: -3, scale: 1.01 }} whileTap={{ scale: 0.99 }} transition={{ type: 'spring', stiffness: 320, damping: 24 }} className="metric-card rounded-2xl glass-surface p-5">
      <div className="flex items-center justify-between text-xs text-[var(--text-muted)] font-medium">
        <span>{label}</span>
        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ${isPositive ? 'bg-emerald-500/15 text-emerald-400' : 'bg-rose-500/15 text-rose-400'}`}>
          {isPositive ? <TrendUp className="h-3 w-3" /> : <TrendDown className="h-3 w-3" />}
          {trend}
        </span>
      </div>
      <div className="mt-3"><span className="text-2xl sm:text-3xl font-bold tracking-tight text-[var(--text-primary)]">{value}</span></div>
      <p className="mt-1 text-[11px] text-[var(--text-muted)]">{subtext}</p>
    </motion.article>
  );
}

export function SvgAreaChart({ title, points }: { title: string; points: number[] }) {
  const max = Math.max(...points, 100);
  const width = 600;
  const height = 180;
  const step = width / (points.length - 1);
  const pathD = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${i * step} ${height - (p / max) * (height - 20) - 10}`).join(' ');
  const areaD = `${pathD} L ${width} ${height} L 0 ${height} Z`;

  return (
    <motion.article initial={{ opacity: 0, y: 16 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, amount: 0.2 }} transition={{ type: 'spring', stiffness: 280, damping: 24 }} className="rounded-2xl glass-surface p-6">
      <div className="flex items-center justify-between pb-4 border-b border-[var(--border-hairline)]">
        <div>
          <h3 className="font-semibold text-[var(--text-primary)] text-sm">{title}</h3>
          <p className="text-xs text-[var(--text-muted)]">Real-time throughput telemetry</p>
        </div>
        <span className="inline-flex items-center gap-1 rounded-lg bg-[var(--theme-secondary)] px-2.5 py-1 text-xs font-semibold text-[var(--theme-primary)]">
          Live (SSR Safe)
        </span>
      </div>
      <div className="pt-4 overflow-hidden">
        <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-44 overflow-visible">
          <defs>
            <linearGradient id="chartGradient" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--theme-primary)" stopOpacity="0.3" />
              <stop offset="100%" stopColor="var(--theme-primary)" stopOpacity="0.0" />
            </linearGradient>
          </defs>
          <path d={areaD} fill="url(#chartGradient)" />
          <path d={pathD} fill="none" stroke="var(--theme-primary)" strokeWidth="3" strokeLinecap="round" />
        </svg>
      </div>
    </motion.article>
  );
}
```

---

### Blueprint 4: `components/PortfolioHero.tsx` & `ProjectsBento.tsx` (Portfolio Archetype)

```tsx
'use client';

import React, { useState } from 'react';
import { motion } from 'motion/react';
import { ExternalLink, GithubLogo, ArrowRight, Code, Sparkle } from '@phosphor-icons/react/dist/ssr';
import Link from 'next/link';

export interface Project {
  id: string;
  title: string;
  category: 'Fullstack' | 'AI / ML' | 'DevOps' | 'Mobile';
  description: string;
  tags: string[];
  demoUrl: string;
  githubUrl: string;
}

export function PortfolioHero({ name, bio, bannerUrl }: { name: string; bio: string; bannerUrl: string }) {
  return (
    <section className="relative w-full min-h-[75dvh] overflow-hidden flex items-end py-16 md:py-24 px-6 md:px-14">
      <img src={bannerUrl} alt={`${name} showcase banner`} className="absolute inset-0 h-full w-full object-cover -z-10" />
      <motion.div
        initial={{ opacity: 0, y: 24 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 260, damping: 24 }}
        className="w-full"
      >
        <div className="inline-flex items-center gap-2 rounded-full border border-[var(--theme-border)] bg-[var(--theme-secondary)] px-4 py-1.5 text-xs font-semibold text-[var(--theme-primary)] mb-6">
          <Sparkle className="h-3.5 w-3.5" />
          <span>Available for Strategic Projects & Architecture</span>
        </div>
        <h1 className="text-4xl sm:text-6xl font-extrabold tracking-tight text-[var(--text-primary)] leading-tight max-w-4xl">
          Building high-performance software with <span className="bg-[image:var(--grad-mesh)] bg-clip-text text-transparent">{name}</span>
        </h1>
        <p className="mt-6 text-lg sm:text-xl text-[var(--text-muted)] max-w-2xl leading-relaxed">
          {bio}
        </p>
        <div className="mt-8 flex flex-wrap items-center gap-4">
          <Link
            href="#projects"
            className="inline-flex items-center gap-2 rounded-xl bg-[image:var(--grad-mesh)] px-6 py-3 text-sm font-semibold text-white shadow-md cursor-pointer"
          >
            View Case Studies
            <ArrowRight className="h-4 w-4" />
          </Link>
          <Link
            href="#contact"
            className="inline-flex items-center gap-2 rounded-xl glass-surface px-6 py-3 text-sm font-semibold text-[var(--text-primary)] cursor-pointer"
          >
            Get in Touch
          </Link>
        </div>
      </motion.div>
    </section>
  );
}

export function ProjectsBento({ projects }: { projects: Project[] }) {
  const [activeTab, setActiveTab] = useState<string>('All');
  const categories = ['All', 'Fullstack', 'AI / ML', 'DevOps', 'Mobile'];

  const filtered = activeTab === 'All' ? projects : projects.filter((p) => p.category === activeTab);

  return (
    <section id="projects" className="py-12 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-8">
        <div>
          <h2 className="text-2xl sm:text-3xl font-bold text-[var(--text-primary)]">Featured Engineering Work</h2>
          <p className="text-sm text-[var(--text-muted)]">Selected production architectures and applications</p>
        </div>

        {/* Filter Tabs */}
        <div className="flex flex-wrap gap-2">
          {categories.map((cat) => (
            <motion.button
              key={cat}
              onClick={() => setActiveTab(cat)}
              whileHover={{ scale: 1.04 }}
              whileTap={{ scale: 0.96 }}
              transition={{ type: 'spring', stiffness: 360, damping: 24 }}
              className={`relative rounded-xl px-3.5 py-1.5 text-xs font-semibold cursor-pointer ${
                activeTab === cat ? 'text-white' : 'glass-surface text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              {activeTab === cat && (
                <motion.span layoutId="bento-filter-pill" style={{ backgroundImage: 'var(--grad-mesh)' }} className="absolute inset-0 -z-10 rounded-xl" />
              )}
              {cat}
            </motion.button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {filtered.map((proj) => (
          <motion.article
            key={proj.id}
            layout
            initial={{ opacity: 0, y: 14 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, amount: 0.2 }}
            whileHover={{ y: -4, scale: 1.01 }}
            whileTap={{ scale: 0.99 }}
            transition={{ type: 'spring', stiffness: 300, damping: 24 }}
            className="bento-tile group rounded-2xl glass-surface p-6 flex flex-col justify-between"
          >
            <div>
              <div className="flex items-center justify-between mb-3">
                <span className="rounded-full bg-[var(--theme-secondary)] px-2.5 py-1 text-[11px] font-semibold text-[var(--theme-primary)]">
                  {proj.category}
                </span>
                <div className="flex items-center gap-2">
                  <a href={proj.githubUrl} target="_blank" rel="noreferrer" className="text-[var(--text-muted)] hover:text-[var(--text-primary)]">
                    <GithubLogo className="h-4 w-4" />
                  </a>
                  <a href={proj.demoUrl} target="_blank" rel="noreferrer" className="text-[var(--text-muted)] hover:text-[var(--text-primary)]">
                    <ExternalLink className="h-4 w-4" />
                  </a>
                </div>
              </div>
              <h3 className="font-bold text-[var(--text-primary)] text-lg group-hover:text-[var(--theme-primary)]">
                {proj.title}
              </h3>
              <p className="mt-2 text-xs sm:text-sm text-[var(--text-muted)] line-clamp-3">
                {proj.description}
              </p>
            </div>

            <div className="mt-6 pt-4 border-t border-[var(--glass-border)] flex flex-wrap gap-1.5">
              {proj.tags.map((t) => (
                <span key={t} className="rounded-md border border-[var(--glass-border)] bg-[color-mix(in_oklch,var(--bg)_90%,var(--g1)_10%)] px-2 py-0.5 text-[10px] text-[var(--text-muted)]">
                  {t}
                </span>
              ))}
            </div>
          </motion.article>
        ))}
      </div>
    </section>
  );
}
```

---

### Blueprint 5: Modern Glassmorphism Navigation, Scroll Progress & Interactive Hero Banner Carousel (Next.js 16.3)

```tsx
'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { CaretLeft, CaretRight } from '@phosphor-icons/react/dist/ssr';
import { AnimatePresence, LayoutGroup, motion, useReducedMotion, useScroll, useSpring, useTransform } from 'motion/react';

export function SignatureGlassNav({ brandName, links }: { brandName: string; links: Array<{ label: string; href: string }> }) {
  const [scrolled, setScrolled] = useState(false);
  const [active, setActive] = useState(links[0]?.href ?? '/');
  const { scrollYProgress } = useScroll();
  const scaleX = useSpring(scrollYProgress, { stiffness: 260, damping: 28 });
  useEffect(() => {
    const sync = () => setScrolled(window.scrollY > 18);
    sync();
    window.addEventListener('scroll', sync, { passive: true });
    return () => window.removeEventListener('scroll', sync);
  }, []);
  return (
    <header className="sticky top-0 z-40 w-full px-4 py-3">
      <motion.div aria-hidden="true" className="fixed inset-x-0 top-0 z-50 h-0.5 origin-left bg-[image:var(--grad-mesh)]" style={{ scaleX }} />
      <motion.div
        animate={{ y: scrolled ? 0 : -2 }}
        transition={{ type: 'spring', stiffness: 320, damping: 26 }}
        style={scrolled ? { background: 'var(--header-scrolled-bg)', color: 'var(--header-scrolled-fg)' } : undefined}
        className={`nav-capsule mx-auto flex max-w-6xl items-center justify-between gap-4 rounded-2xl px-4 py-2.5 ${scrolled ? 'glass-surface border border-[var(--border-hairline)] shadow-lg' : 'border border-transparent bg-transparent'}`}
      >
        <Link href="/" className="font-bold tracking-tight">{brandName}</Link>
        <nav aria-label="Primary navigation" className="hidden md:flex items-center gap-2">
          {links.map((item) => (
            <Link key={item.href} href={item.href} onClick={() => setActive(item.href)} className="relative inline-flex min-h-[44px] items-center rounded-full px-3.5 text-sm font-medium">
              {active === item.href && <motion.span layoutId="header-nav-pill" transition={{ type: 'spring', stiffness: 360, damping: 26 }} style={{ backgroundImage: 'var(--grad-mesh)' }} className="absolute inset-0 -z-10 rounded-full opacity-25" />}
              {item.label}
            </Link>
          ))}
        </nav>
      </motion.div>
    </header>
  );
}

export interface BannerSlide {
  id: string;
  tag: string;
  headline: string;
  summary: string;
  image: string;
  imageAlt: string;
}

export function InteractiveHeroBannerCarousel({
  slides,
  intervalMs = 3400
}: {
  slides: BannerSlide[];
  intervalMs?: number;
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const touchStartX = useRef<number | null>(null);
  const stageRef = useRef<HTMLElement | null>(null);
  const reduceMotion = useReducedMotion();
  const { scrollYProgress } = useScroll({ target: stageRef, offset: ['start start', 'end start'] });
  const bannerY = useTransform(scrollYProgress, [0, 1], ['0%', '14%']);

  const step = (delta: number) => {
    if (slides.length === 0) return;
    setActiveIndex((prev) => ((prev + delta) % slides.length + slides.length) % slides.length);
  };

  useEffect(() => {
    if (slides.length <= 1 || typeof window === 'undefined' || reduceMotion) return;
    const id = setInterval(() => {
      if (!paused) step(1);
    }, intervalMs);
    return () => clearInterval(id);
  }, [paused, slides.length, intervalMs, reduceMotion]);

  const current = slides[activeIndex];
  return (
    <LayoutGroup>
      <section
        ref={stageRef}
        aria-roledescription="carousel"
        aria-label="Featured showcase highlights"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
          else if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
        }}
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
        onFocusCapture={() => setPaused(true)}
        onBlurCapture={() => setPaused(false)}
        onTouchStart={(e) => { touchStartX.current = e.touches[0]?.clientX ?? null; }}
        onTouchEnd={(e) => {
          if (touchStartX.current === null) return;
          const dx = (e.changedTouches[0]?.clientX ?? touchStartX.current) - touchStartX.current;
          if (Math.abs(dx) > 40) step(dx < 0 ? 1 : -1);
          touchStartX.current = null;
        }}
        className="hero-3d-stage relative w-full min-h-[78dvh] overflow-hidden flex flex-col justify-end px-6 md:px-14 py-12"
      >
        <AnimatePresence mode="wait">
          {current && (
            <motion.div
              key={current.id}
              aria-live="polite"
              initial={reduceMotion ? false : { opacity: 0, scale: 1.03 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={reduceMotion ? undefined : { opacity: 0, scale: 0.985 }}
              transition={{ type: 'spring', stiffness: 220, damping: 26 }}
              className="w-full"
            >
              <motion.div style={reduceMotion ? undefined : { y: bannerY }} className="absolute inset-0 -z-10">
                <img src={current.image} alt={current.imageAlt || current.headline} className="h-full w-full object-cover" />
              </motion.div>
              <motion.div
                initial={reduceMotion ? false : { opacity: 0, y: 24 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ type: 'spring', stiffness: 280, damping: 24, staggerChildren: 0.08 }}
                className="relative z-10 max-w-3xl space-y-3"
              >
                <span className="text-xs font-bold uppercase tracking-widest text-[var(--theme-primary)]">{current.tag}</span>
                <h1 className="text-4xl md:text-6xl font-extrabold tracking-tight text-[var(--theme-text)]">{current.headline}</h1>
                <p className="max-w-2xl text-base md:text-lg text-[var(--theme-muted)]">{current.summary}</p>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>
        <div className="relative z-10 mt-8 flex flex-wrap items-center justify-between gap-4">
          <div role="tablist" aria-label="Slide selector" className="flex items-center gap-2">
            {slides.map((s, idx) => (
              <motion.button
                key={s.id}
                type="button"
                role="tab"
                whileHover={reduceMotion ? undefined : { scale: 1.15 }}
                whileTap={reduceMotion ? undefined : { scale: 0.94 }}
                aria-selected={idx === activeIndex}
                aria-label={`Slide ${idx + 1}: ${s.headline}`}
                onClick={() => setActiveIndex(idx)}
                className="relative h-3 w-8 rounded-full border border-[var(--theme-border)] cursor-pointer overflow-hidden"
              >
                {idx === activeIndex && (
                  <motion.span layoutId="hero-active-dot" transition={{ type: 'spring', stiffness: 360, damping: 28 }} className="absolute inset-0 bg-[var(--theme-primary)]" />
                )}
              </motion.button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <motion.button type="button" whileHover={reduceMotion ? undefined : { scale: 1.05 }} whileTap={reduceMotion ? undefined : { scale: 0.96 }} aria-label="Previous slide" onClick={() => step(-1)} className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl glass-surface text-[var(--text-primary)] px-3 cursor-pointer">
              <CaretLeft className="h-4 w-4" />
            </motion.button>
            <motion.button type="button" whileHover={reduceMotion ? undefined : { scale: 1.05 }} whileTap={reduceMotion ? undefined : { scale: 0.96 }} aria-label="Next slide" onClick={() => step(1)} className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl glass-surface text-[var(--text-primary)] px-3 cursor-pointer">
              <CaretRight className="h-4 w-4" />
            </motion.button>
          </div>
        </div>
      </section>
    </LayoutGroup>
  );
}
```

### Blueprint 6: Rendered Light/Dark/System Toggle & Mobile-Only Frosted Bottom Dock (Next.js 16.5 First-Pass Mandatory)
```tsx
'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';

type ThemeMode = 'light' | 'dark' | 'system';

function applyThemeMode(mode: ThemeMode): void {
  const resolved = mode === 'system'
    ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    : mode;
  document.documentElement.setAttribute('data-theme', resolved);
}

export function ThemeToggle() {
  const [theme, setTheme] = useState<ThemeMode>('system');
  useEffect(() => {
    const raw = localStorage.getItem('konoha-theme');
    const saved: ThemeMode = raw === 'light' || raw === 'dark' || raw === 'system' ? raw : 'system';
    setTheme(saved);
    applyThemeMode(saved);
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onSystemChange = () => { if (saved === 'system') applyThemeMode('system'); };
    mq.addEventListener('change', onSystemChange);
    return () => mq.removeEventListener('change', onSystemChange);
  }, []);
  const cycleTheme = () => {
    const order: ThemeMode[] = ['light', 'dark', 'system'];
    const next = order[(order.indexOf(theme) + 1) % order.length];
    setTheme(next);
    localStorage.setItem('konoha-theme', next);
    applyThemeMode(next);
  };
  return (
    <button type="button" data-theme-toggle aria-pressed={theme === 'light'} aria-label="Cycle light, dark, or system theme" onClick={cycleTheme} className="glass-surface inline-flex min-h-[44px] items-center rounded-full px-4 text-sm font-medium">
      Theme: {theme}
    </button>
  );
}

export function BottomDockNav({ items }: { items: Array<{ href: string; label: string }> }) {
  return (
    <nav data-bottom-dock aria-label="Bottom quick navigation" className="bottom-dock glass-surface fixed inset-x-4 bottom-3 z-50 mx-auto flex max-w-md items-center justify-around gap-2 rounded-full px-3 py-1.5 md:hidden">
      {items.map((item, idx) => (
        <motion.div key={item.href} whileHover={{ scale: 1.06, y: -2 }} whileTap={{ scale: 0.94 }} transition={{ type: 'spring', stiffness: 380, damping: 24 }} className="relative">
          {idx === 0 && <motion.span layoutId="dock-active" style={{ backgroundImage: 'var(--grad-mesh)' }} className="absolute inset-0 -z-10 rounded-full opacity-25" />}
          <Link href={item.href} className="inline-flex min-h-[44px] items-center rounded-full px-4 text-sm font-medium">
            {item.label}
          </Link>
        </motion.div>
      ))}
    </nav>
  );
}
```
- **First-Pass Hard Gate**: Root CSS emits canonical `--g1..--g4`, `--bg`, `--text`, `--glass-bg`, `--glass-border`, `--glass-blur` (`20px` light / `24px` dark), `--glass-highlight` ONCE per mode + aliases (`--grad-1..--grad-4`, `--grad-mesh`, `--grad-ambient`, `--bg-canvas`, `--text-primary`, `--bg-glass`, `--border-hairline`; never wash out ambient gradients with `background-blend-mode: screen`), `1300px` max-width `333x303` / `665x635` bento layout, single-layer `.glass-card`/`.glass-surface` with `@supports not (backdrop-filter: blur(1px))` fallback (NO glass stacked on glass, no colored glow / neon outline, `>= 4.5:1` contrast against worst-case stop), `InteractiveHeroBannerCarousel` (`>= 4` slides when carousel fits, `perspective: 1200px`), `app/template.tsx` (`1000ms`), custom `app/not-found.tsx` (`404`) & `error.tsx` (`5xx`), `<html data-scroll-behavior="smooth">` when CSS enables smooth scroll, `<main className="pb-20">`, lazy `@react-three/fiber` / `three` `primary_glb_path` `.glb` + poster fallback using `THREE.Timer` + `shadows={{ type: THREE.PCFShadowMap }}` + `getComputedStyle(...)` token colors (never `THREE.Clock`, `PCFSoftShadowMap`, or hardcoded JS colors), Phosphor icons only, and `Build by konoha` signature.

### Real-Time Verification & Vulnerability Gate (Next.js 16.5)
- Author a standalone independent `package.json` (`next@^16.5.0`, `three@^0.187.0`, `motion@^15.0.1`, `gsap@^3.15.1`, `tailwindcss@^4.3.5`, `@phosphor-icons/react`), verify versions via `@chunin` first, preview with `konoha dev` or `rtk pnpm dev` across `375`, `768`, `1440`, and run `pnpm audit --audit-level=high`, `rtk npx aislop scan --changes`, and `pnpm run lint && pnpm run build` (`0` errors, `0` warnings) with `Build by konoha` preserved.

