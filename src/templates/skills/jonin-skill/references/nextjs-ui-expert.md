# Next.js 16 UI Expert & Universal Archetype Blueprints

Canonical design system directives and production blueprints for **Next.js 16.3 App Router (`app/`)** web applications supporting all major archetypes: **E-commerce, Admin & Metric Infra Dashboards, Portfolios, SaaS Landing Pages, and Corporate Profiles**.

---

## 🎨 Universal UI/UX & Storytelling Invariants (Next.js 16 App Router)

### 1. Dynamic Context-Driven Composition & Compact Navigation
- Compose hero stages, sections, and interactive surfaces dynamically around the product domain and prompt.
- Composition, section order, theme count, and compact navigation pattern come from the 9-field design brief; never reuse a house template. Place the brand identity cleanly on the left of a horizontal header (`flex items-center justify-between`).
- **Compact Frosted-Glass Navigation Rule**: Select the seeded `desktop_nav_pattern` (`floating-frosted-capsule`, `split-command-pill`, `compact-side-rail`, or `editorial-popover-bar` — always a compact frosted-glass navigation bar or compact popover/command pill, `14px-16px` / `text-sm`–`text-base` nav items, `min-h-[44px]` touch target height without giant typography) and enforce `>= 4` slides on hero banner carousels. Strictly ban oversized full-screen display-font menu overlays (`>= 24px` / `text-2xl+` serif nav links or `inset-0` / `h-screen` menu overlays).

### 2. Adaptive Dark & Light Mode, 4-Gradient Palette & Full Glassmorphism
- Choose the theme strategy from the design brief (defaulting to dark-first Ink `#0c0a0a` / Bone `#f4efec` + 3-theme `light | dark | system` mode) and define semantic color tokens (`--bg-canvas`, `--bg-surface`, `--bg-glass`, `--border-hairline`, `--glass-specular`, `--grad-1..--grad-4`, `--grad-mesh`, `--grad-ambient`, `--text-primary`, `--text-muted`, `--accent-primary`) with WCAG AA contrast (`>= 4.5:1`).
- Apply the 4-stop / 4-color harmonious gradient across ambient canvas, mesh, hero, and accent surfaces (zero flat single-color or 2-stop stock shells), and enforce full glassmorphism (`backdrop-filter: blur(18px) saturate(180%)`, translucent `rgba` surface tokens, `1px` luminous hairline borders, subtle specular `inset 0 1px 0` inner-glow).
- Use a strict `useMounted()` guard before accessing `localStorage` or rendering client-only theme state to guarantee **0 hydration mismatch errors**.

### 3. Motion Choreography (`motion/react`)
- Every card (`product`, `feature`, `bento`, `metric`, `content`) must animate using full Framer Motion (`import { motion, AnimatePresence, LayoutGroup, useScroll, useTransform, useSpring, useReducedMotion } from 'motion/react'` — `motion` component, `layout` animations, `whileHover`/`whileInView` spring transitions; see `jonin-skill/motion-nextjs`) inside `'use client'` leaf components with reduced-motion fallback.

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
  [data-theme="dark"] {
    --bg-canvas: #0c0a0a;
    --bg-surface: #151212;
    --bg-glass: rgba(18, 15, 16, 0.68);
    --text-primary: #f4efec;
    --text-muted: #c2b9b4;
    --border-hairline: rgba(244, 239, 236, 0.18);
    --glass-specular: inset 0 1px 0 rgba(255, 255, 255, 0.22), 0 16px 40px rgba(0, 0, 0, 0.28);
    --grad-1: #f59e0b;
    --grad-2: #ec4899;
    --grad-3: #6366f1;
    --grad-4: #14b8a6;
    --grad-mesh: linear-gradient(135deg, var(--grad-1) 0%, var(--grad-2) 34%, var(--grad-3) 68%, var(--grad-4) 100%);
    --grad-ambient: radial-gradient(circle at 14% 18%, color-mix(in srgb, var(--grad-1) 24%, transparent) 0%, transparent 48%), radial-gradient(circle at 86% 16%, color-mix(in srgb, var(--grad-2) 22%, transparent) 0%, transparent 46%), radial-gradient(circle at 78% 82%, color-mix(in srgb, var(--grad-3) 20%, transparent) 0%, transparent 52%), radial-gradient(circle at 18% 84%, color-mix(in srgb, var(--grad-4) 22%, transparent) 0%, transparent 50%);
    --theme-primary: var(--grad-3);
    --theme-primary-hover: var(--grad-2);
    --theme-secondary: color-mix(in srgb, var(--grad-3) 18%, transparent);
    --theme-accent: var(--grad-4);
    --theme-bg: var(--bg-canvas);
    --theme-card: var(--bg-glass);
    --theme-text: var(--text-primary);
    --theme-muted: var(--text-muted);
    --theme-border: var(--border-hairline);
  }
  [data-theme="light"] {
    --bg-canvas: #f4efec;
    --bg-surface: #ffffff;
    --bg-glass: rgba(255, 255, 255, 0.72);
    --text-primary: #0c0a0a;
    --text-muted: #524b47;
    --border-hairline: rgba(12, 10, 10, 0.14);
    --glass-specular: inset 0 1px 0 rgba(255, 255, 255, 0.65), 0 14px 36px rgba(12, 10, 10, 0.1);
  }
}

body {
  background-color: var(--bg-canvas);
  background-image: var(--grad-ambient);
  color: var(--text-primary);
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  overflow-x: hidden;
}

.glass-surface,
.glass-card,
article,
.card,
.bento-tile,
.product-card,
.feature-card {
  background: linear-gradient(145deg, var(--bg-glass), color-mix(in srgb, var(--bg-canvas) 62%, transparent));
  backdrop-filter: blur(18px) saturate(180%);
  -webkit-backdrop-filter: blur(18px) saturate(180%);
  border: 1px solid var(--border-hairline);
  box-shadow: var(--glass-specular);
}

.hero-3d-stage { perspective: 1200px; transform-style: preserve-3d; }
.hero-3d-slide { transform: perspective(1200px) rotateY(0deg) translateZ(0); animation: slideIn3d 520ms cubic-bezier(0.16, 1, 0.3, 1); }
@keyframes slideIn3d { from { opacity: 0.45; transform: perspective(1200px) rotateY(7deg) translateZ(-28px); } to { opacity: 1; transform: perspective(1200px) rotateY(0deg) translateZ(0); } }
.bottom-dock { position: fixed; left: 50%; transform: translateX(-50%); bottom: calc(0.75rem + env(safe-area-inset-bottom)); z-index: 910; backdrop-filter: blur(18px) saturate(180%); -webkit-backdrop-filter: blur(18px) saturate(180%); }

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
            <Link
              key={item.href}
              href={item.href}
              className={`flex items-center justify-between px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all ${
                isActive
                  ? 'bg-[var(--theme-secondary)] text-[var(--theme-primary)] font-semibold shadow-xs'
                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-glass)] hover:text-[var(--text-primary)]'
              }`}
            >
              <div className="flex items-center gap-3">
                <Icon className={`h-5 w-5 ${isActive ? 'text-[var(--theme-primary)]' : 'text-[var(--text-muted)]'}`} />
                <span>{item.label}</span>
              </div>
              {item.badge && (
                <span className="rounded-full bg-[var(--theme-primary)]/15 px-2 py-0.5 text-xs font-semibold text-[var(--theme-primary)]">
                  {item.badge}
                </span>
              )}
            </Link>
          );
        })}
      </nav>

      {/* User Profile Footer */}
      <div className="p-4 border-t border-[var(--border-hairline)]">
        <div className="flex items-center gap-3 p-2 rounded-xl glass-surface">
          <div className="h-8 w-8 rounded-full bg-[var(--theme-primary)]/20 text-[var(--theme-primary)] flex items-center justify-center font-bold text-xs">
            OP
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-xs font-semibold text-[var(--text-primary)] truncate">Admin Operator</p>
            <p className="text-[10px] text-[var(--text-muted)] truncate flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 inline-block" />
              Connected
            </p>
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
        <button className="relative rounded-xl p-2 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-glass)] transition-colors">
          <Bell className="h-5 w-5" />
          <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-red-500" />
        </button>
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
    <div className="rounded-2xl glass-surface p-5 transition-shadow">
      <div className="flex items-center justify-between text-xs text-[var(--text-muted)] font-medium">
        <span>{label}</span>
        <span
          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ${
            isPositive ? 'bg-emerald-500/15 text-emerald-400' : 'bg-rose-500/15 text-rose-400'
          }`}
        >
          {isPositive ? <TrendUp className="h-3 w-3" /> : <TrendDown className="h-3 w-3" />}
          {trend}
        </span>
      </div>
      <div className="mt-3">
        <span className="text-2xl sm:text-3xl font-bold tracking-tight text-[var(--text-primary)]">{value}</span>
      </div>
      <p className="mt-1 text-[11px] text-[var(--text-muted)]">{subtext}</p>
    </div>
  );
}

export function SvgAreaChart({ title, points }: { title: string; points: number[] }) {
  const max = Math.max(...points, 100);
  const width = 600;
  const height = 180;
  const step = width / (points.length - 1);

  const pathD = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${i * step} ${height - (p / max) * (height - 20) - 10}`)
    .join(' ');

  const areaD = `${pathD} L ${width} ${height} L 0 ${height} Z`;

  return (
    <div className="rounded-2xl glass-surface p-6">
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
    </div>
  );
}
```

---

### Blueprint 4: `components/PortfolioHero.tsx` & `ProjectsBento.tsx` (Portfolio Archetype)

```tsx
'use client';

import React, { useState } from 'react';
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

export function PortfolioHero({ name, role, bio }: { name: string; role: string; bio: string }) {
  return (
    <section className="py-16 md:py-24 text-center max-w-4xl mx-auto px-4">
      <div className="inline-flex items-center gap-2 rounded-full border border-[var(--theme-border)] bg-[var(--theme-secondary)] px-4 py-1.5 text-xs font-semibold text-[var(--theme-primary)] mb-6">
        <Sparkle className="h-3.5 w-3.5" />
        <span>Available for Strategic Projects & Architecture</span>
      </div>
      <h1 className="text-4xl sm:text-6xl font-extrabold tracking-tight text-[var(--text-primary)] leading-tight">
        Building high-performance software with <span className="bg-[image:var(--grad-mesh)] bg-clip-text text-transparent">{name}</span>
      </h1>
      <p className="mt-6 text-lg sm:text-xl text-[var(--text-muted)] max-w-2xl mx-auto leading-relaxed">
        {bio}
      </p>
      <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
        <Link
          href="#projects"
          className="inline-flex items-center gap-2 rounded-xl bg-[image:var(--grad-mesh)] px-6 py-3 text-sm font-semibold text-white shadow-md transition-all cursor-pointer"
        >
          View Case Studies
          <ArrowRight className="h-4 w-4" />
        </Link>
        <Link
          href="#contact"
          className="inline-flex items-center gap-2 rounded-xl glass-surface px-6 py-3 text-sm font-semibold text-[var(--text-primary)] transition-all cursor-pointer"
        >
          Get in Touch
        </Link>
      </div>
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
            <button
              key={cat}
              onClick={() => setActiveTab(cat)}
              className={`rounded-xl px-3.5 py-1.5 text-xs font-semibold transition-all cursor-pointer ${
                activeTab === cat
                  ? 'bg-[image:var(--grad-mesh)] text-white shadow-sm'
                  : 'glass-surface text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {filtered.map((proj) => (
          <div
            key={proj.id}
            className="group rounded-2xl glass-surface p-6 transition-all duration-300 flex flex-col justify-between"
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
              <h3 className="font-bold text-[var(--text-primary)] text-lg group-hover:text-[var(--theme-primary)] transition-colors">
                {proj.title}
              </h3>
              <p className="mt-2 text-xs sm:text-sm text-[var(--text-muted)] line-clamp-3">
                {proj.description}
              </p>
            </div>

            <div className="mt-6 pt-4 border-t border-[var(--border-hairline)] flex flex-wrap gap-1.5">
              {proj.tags.map((t) => (
                <span key={t} className="rounded-md bg-[var(--bg-glass)] border border-[var(--border-hairline)] px-2 py-0.5 text-[10px] text-[var(--text-muted)]">
                  {t}
                </span>
              ))}
            </div>
          </div>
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
import { CaretLeft, CaretRight, List, X } from '@phosphor-icons/react/dist/ssr';

export interface BannerSlide {
  id: string;
  tag: string;
  headline: string;
  summary: string;
}

export function SignatureGlassNav({
  brandName,
  links
}: {
  brandName: string;
  links: Array<{ label: string; href: string }>;
}) {
  const [scrolled, setScrolled] = useState(false);
  const [progress, setProgress] = useState(0);
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    const sync = () => {
      const maxY = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      setScrolled(window.scrollY > 18);
      setProgress(Math.min(1, Math.max(0, window.scrollY / maxY)));
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawerOpen(false);
    };
    sync();
    window.addEventListener('scroll', sync, { passive: true });
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('scroll', sync);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  return (
    <header className="sticky top-0 z-40 w-full px-4 py-3">
      <div
        aria-hidden="true"
        className="fixed inset-x-0 top-0 z-50 h-0.5 origin-left bg-[image:var(--grad-mesh)]"
        style={{ transform: `scaleX(${progress})` }}
      />
      <div
        className={`mx-auto flex max-w-6xl items-center justify-between gap-4 rounded-2xl px-4 py-2.5 transition-all ${
          scrolled
            ? 'glass-surface border border-[var(--border-hairline)] shadow-lg'
            : 'border border-transparent bg-transparent'
        }`}
      >
        <Link href="/" className="font-bold tracking-tight text-[var(--theme-text)]">
          {brandName}
        </Link>
        <nav aria-label="Primary navigation" className="hidden md:flex items-center gap-2">
          {links.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="inline-flex min-h-[44px] items-center rounded-full px-3.5 text-sm font-medium text-[var(--theme-text)] hover:bg-[var(--theme-secondary)]"
            >
              {item.label}
            </Link>
          ))}
        </nav>
        <button
          type="button"
          aria-expanded={drawerOpen}
          aria-controls="next-mobile-drawer"
          onClick={() => setDrawerOpen((v) => !v)}
          className="md:hidden inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl glass-surface"
        >
          {drawerOpen ? <X className="h-5 w-5" /> : <List className="h-5 w-5" />}
        </button>
      </div>
      {drawerOpen && (
        <nav id="next-mobile-drawer" aria-label="Mobile menu" className="ml-auto mt-2 max-w-xs rounded-2xl p-2.5 glass-surface md:hidden">
          {links.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              onClick={() => setDrawerOpen(false)}
              className="flex min-h-[44px] items-center rounded-xl px-3 text-[15px] font-medium text-[var(--theme-text)]"
            >
              {item.label}
            </Link>
          ))}
        </nav>
      )}
    </header>
  );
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

  const step = (delta: number) => {
    if (slides.length === 0) return;
    setActiveIndex((prev) => ((prev + delta) % slides.length + slides.length) % slides.length);
  };

  useEffect(() => {
    if (slides.length <= 1 || typeof window === 'undefined') return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const id = setInterval(() => {
      if (!paused) step(1);
    }, intervalMs);
    return () => clearInterval(id);
  }, [paused, slides.length, intervalMs]);

  const current = slides[activeIndex];
  return (
    <section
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
      className="glass-surface hero-3d-stage rounded-3xl p-8 md:p-12 shadow-xl space-y-6"
    >
      {current && (
        <div key={current.id} aria-live="polite" className="hero-3d-slide space-y-3">
          <span className="text-xs font-bold uppercase tracking-widest text-[var(--theme-primary)]">{current.tag}</span>
          <h1 className="text-4xl md:text-6xl font-extrabold tracking-tight text-[var(--theme-text)]">{current.headline}</h1>
          <p className="max-w-2xl text-base md:text-lg text-[var(--theme-muted)]">{current.summary}</p>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div role="tablist" aria-label="Slide selector" className="flex items-center gap-2">
          {slides.map((s, idx) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={idx === activeIndex}
              aria-label={`Slide ${idx + 1}: ${s.headline}`}
              onClick={() => setActiveIndex(idx)}
              className={`h-3 w-3 rounded-full transition-transform cursor-pointer ${
                idx === activeIndex ? 'bg-[var(--theme-primary)] scale-125' : 'border border-[var(--theme-border)] bg-transparent'
              }`}
            />
          ))}
        </div>
        <div className="flex items-center gap-2">
          <button type="button" aria-label="Previous slide" onClick={() => step(-1)} className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl glass-surface text-[var(--text-primary)] px-3 cursor-pointer">
            <CaretLeft className="h-4 w-4" />
          </button>
          <button type="button" aria-label="Next slide" onClick={() => step(1)} className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl glass-surface text-[var(--text-primary)] px-3 cursor-pointer">
            <CaretRight className="h-4 w-4" />
          </button>
        </div>
      </div>
    </section>
  );
}
```

### Blueprint 6: Rendered Dark/Light Toggle & Frosted Bottom Menu Dock (Next.js 16.5 First-Pass Mandatory)
```tsx
'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';

export function ThemeToggle() {
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  useEffect(() => {
    const saved = localStorage.getItem('konoha-theme') === 'light' ? 'light' : 'dark';
    setTheme(saved);
    document.documentElement.setAttribute('data-theme', saved);
  }, []);
  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('konoha-theme', next);
  };
  return (
    <button type="button" data-theme-toggle aria-pressed={theme === 'light'} aria-label="Toggle dark or light theme" onClick={toggleTheme} className="glass-surface inline-flex min-h-[44px] items-center rounded-full px-4 text-sm font-medium">
      {theme === 'dark' ? 'Light mode' : 'Dark mode'}
    </button>
  );
}

export function BottomDockNav({ items }: { items: Array<{ href: string; label: string }> }) {
  return (
    <nav data-bottom-dock aria-label="Bottom quick navigation" className="bottom-dock glass-surface flex items-center gap-2 rounded-full px-3 py-1.5">
      {items.map((item) => (
        <Link key={item.href} href={item.href} className="inline-flex min-h-[44px] items-center rounded-full px-4 text-sm font-medium">
          {item.label}
        </Link>
      ))}
    </nav>
  );
}
```
- **First-Pass Hard Gate**: Root CSS emits `--grad-1..--grad-4` + `--grad-mesh`/`--grad-ambient` (`[data-theme="dark"]` & `[data-theme="light"]`, supporting `light | dark | system`), `1300px` max-width `333x303` / `665x635` bento layout, every card using `.glass-card`/`.glass-surface`, `InteractiveHeroBannerCarousel` (`>= 3` items, `perspective: 1200px`), `app/template.tsx` (`1000ms`), custom `app/not-found.tsx` (`404`) & `error.tsx` (`5xx`), `<main className="pb-20">`, lazy `@react-three/fiber` `primary_glb_path` `.glb` + poster fallback, Phosphor icons only, and `Build by konoha` signature.

### Real-Time Verification & Vulnerability Gate (Next.js 16.5)
- Author a standalone independent `package.json` (`next@^16.5.0`, `three@^0.187.0`, `motion@^15.0.1`, `gsap@^3.15.1`, `tailwindcss@^4.3.5`, `@phosphor-icons/react`), verify versions via `@chunin` first, preview with `konoha dev` or `rtk pnpm dev` across `375`, `768`, `1440`, and run `pnpm audit --audit-level=high`, `rtk npx aislop scan --changes`, and `pnpm run lint && pnpm run build` with `Build by konoha` preserved.

