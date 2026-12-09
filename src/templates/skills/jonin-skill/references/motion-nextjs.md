---
name: motion-nextjs
description: Verified Motion (motion/react) implementation reference for Next.js 16 App Router and React 19 — spring physics, AnimatePresence, layoutId morphing, scroll storytelling, dock magnification, and reduced-motion accessibility.
tags:
  - motion
  - nextjs
  - react-19
  - framer-motion
  - animation
---

# Motion for Next.js 16 & React 19 (`motion/react`)

Use this reference for all **Next.js 16 App Router + React 19** builds. In Motion v12+, the canonical React entry point is `motion/react`. Every animation and visual effect MUST be JS-driven (never CSS-only; pair `motion/react`, Web Animations API, `requestAnimationFrame`, Canvas, SVG scripting, or first-class Three.js/WebGL with CSS as supporting only).

## 1. Installation & Client Boundary Rules

```bash
rtk pnpm add motion three @types/three @react-three/fiber @react-three/drei gsap --silent
```

- **First-Class Three.js / WebGL / Canvas**: `three`, `@react-three/fiber`, WebGL, and Canvas are FIRST-CLASS supported in Next.js (`'use client'` + `useEffect` mount/cleanup, `THREE.Timer` + `THREE.PCFShadowMap`, banning `THREE.Clock` and `PCFSoftShadowMap`, and reading palette colors dynamically via `getComputedStyle(...)` — never hardcode colors in JS).
- **Server Component Boundary**: Next.js 16 defaults to React Server Components (RSC). Any component importing from `'motion/react'` or `three` MUST declare `'use client'` at line 1.
- **Leaf Wrapper Strategy**: Keep route `page.tsx` and `layout.tsx` as Server Components for SEO/metadata (`<meta name="generator" content="Build by konoha">`), and extract animated sections into client leaf components (`HeroStage.tsx`, `InteractiveBento.tsx`, `MotionDock.tsx`).

---

## 2.Choreographed Hero Storytelling & Staggered Reveal

```tsx
'use client';

import { motion, useReducedMotion, type Variants } from 'motion/react';

const stageVariants: Variants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: { staggerChildren: 0.09, delayChildren: 0.05 }
  }
};

const itemVariants: Variants = {
  hidden: { opacity: 0, y: 24, filter: 'blur(6px)' },
  visible: {
    opacity: 1,
    y: 0,
    filter: 'blur(0px)',
    transition: { type: 'spring', stiffness: 280, damping: 24, mass: 0.9 }
  }
};

export function HeroNarrative({
  eyebrow,
  title,
  subtitle,
  children
}: {
  eyebrow: string;
  title: string;
  subtitle: string;
  children?: React.ReactNode;
}) {
  const reduceMotion = useReducedMotion();

  return (
    <motion.section
      variants={reduceMotion ? undefined : stageVariants}
      initial={reduceMotion ? false : 'hidden'}
      animate="visible"
      className="relative min-h-[100dvh] flex flex-col justify-center py-24 px-6"
    >
      <motion.span
        variants={reduceMotion ? undefined : itemVariants}
        className="inline-flex items-center gap-2 text-xs uppercase tracking-widest text-[var(--accent-primary)]"
      >
        {eyebrow}
      </motion.span>
      <motion.h1
        variants={reduceMotion ? undefined : itemVariants}
        className="mt-4 text-5xl md:text-7xl font-semibold tracking-tight text-[var(--text-primary)]"
      >
        {title}
      </motion.h1>
      <motion.p
        variants={reduceMotion ? undefined : itemVariants}
        className="mt-6 max-w-2xl text-lg text-[var(--text-muted)]"
      >
        {subtitle}
      </motion.p>
      {children && (
        <motion.div variants={reduceMotion ? undefined : itemVariants} className="mt-10">
          {children}
        </motion.div>
      )}
    </motion.section>
  );
}
```

---

## 3. Interactive Metric Card with 3D Spring Tilt & Layout Morphing

```tsx
'use client';

import { motion, useMotionValue, useSpring, useTransform } from 'motion/react';
import React from 'react';

export function InteractiveMetricCard({
  label,
  value,
  delta,
  children
}: {
  label: string;
  value: string;
  delta?: string;
  children?: React.ReactNode;
}) {
  const rawX = useMotionValue(0);
  const rawY = useMotionValue(0);
  const rotateX = useSpring(useTransform(rawY, [-0.5, 0.5], [7, -7]), { stiffness: 320, damping: 26 });
  const rotateY = useSpring(useTransform(rawX, [-0.5, 0.5], [-7, 7]), { stiffness: 320, damping: 26 });

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    rawX.set((e.clientX - rect.left) / rect.width - 0.5);
    rawY.set((e.clientY - rect.top) / rect.height - 0.5);
  }

  function handlePointerLeave() {
    rawX.set(0);
    rawY.set(0);
  }

  return (
    <motion.article
      layout
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      whileHover={{ y: -4, scale: 1.01 }}
      whileTap={{ scale: 0.99 }}
      style={{ rotateX, rotateY, transformPerspective: 1200 }}
      transition={{ type: 'spring', stiffness: 300, damping: 24 }}
      className="glass-surface rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] backdrop-blur-[var(--glass-blur)] backdrop-saturate-[180%] shadow-[var(--glass-highlight)] p-6"
    >
      <div className="flex items-center justify-between text-xs uppercase tracking-wider text-[var(--text-muted)]">
        <span>{label}</span>
        {delta && <span className="text-[var(--accent-primary)] font-mono">{delta}</span>}
      </div>
      <div className="mt-3 text-3xl font-semibold tracking-tight text-[var(--text-primary)] font-mono">
        {value}
      </div>
      {children && <div className="mt-4 rounded-xl border border-[var(--glass-border)] bg-[color-mix(in_oklch,var(--bg)_90%,var(--g1)_10%)] p-3">{children}</div>}
    </motion.article>
  );
}
```

---

## 4. Shared-Element Navigation & Bottom Dock Magnification

```tsx
'use client';

import { motion, AnimatePresence } from 'motion/react';
import { useState } from 'react';

export interface DockItem {
  id: string;
  label: string;
  href: string;
}

export function MotionBottomDock({
  items,
  activeId,
  onSelect
}: {
  items: DockItem[];
  activeId: string;
  onSelect: (id: string) => void;
}) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  return (
    <nav
      data-bottom-dock
      aria-label="Primary dock navigation"
      className="glass-surface fixed bottom-5 left-1/2 -translate-x-1/2 z-50 md:hidden flex items-center gap-1.5 rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] backdrop-blur-[var(--glass-blur)] backdrop-saturate-[180%] shadow-[var(--glass-highlight)] px-3 py-2"
    >
      {items.map((item) => {
        const isActive = item.id === activeId;
        const isHovered = item.id === hoveredId;
        return (
          <motion.button
            key={item.id}
            type="button"
            onClick={() => onSelect(item.id)}
            onHoverStart={() => setHoveredId(item.id)}
            onHoverEnd={() => setHoveredId(null)}
            animate={{ scale: isHovered ? 1.14 : 1, y: isHovered ? -4 : 0 }}
            whileTap={{ scale: 0.94 }}
            transition={{ type: 'spring', stiffness: 420, damping: 24 }}
            className="relative min-h-[44px] px-3.5 py-2 rounded-xl text-sm font-medium text-[var(--text-primary)]"
          >
            {isActive && (
              <motion.span
                layoutId="dock-active-pill"
                transition={{ type: 'spring', stiffness: 380, damping: 28 }}
                style={{ backgroundImage: 'var(--grad-mesh)' }}
                className="absolute inset-0 -z-10 rounded-xl opacity-30 border border-[var(--glass-border)]"
              />
            )}
            <span className="relative z-10">{item.label}</span>
            <AnimatePresence>
              {isHovered && (
                <motion.span
                  initial={{ opacity: 0, y: 6, scale: 0.92 }}
                  animate={{ opacity: 1, y: -34, scale: 1 }}
                  exit={{ opacity: 0, y: 4, scale: 0.92 }}
                  transition={{ type: 'spring', stiffness: 400, damping: 25 }}
                  className="pointer-events-none absolute left-1/2 -translate-x-1/2 rounded-md bg-[color-mix(in_oklch,var(--bg)_94%,var(--g1)_6%)] px-2 py-0.5 text-[10px] whitespace-nowrap border border-[var(--glass-border)] shadow-[var(--glass-highlight)]"
                >
                  {item.label}
                </motion.span>
              )}
            </AnimatePresence>
          </motion.button>
        );
      })}
    </nav>
  );
}
```

---

## 5. Interactive 3D Stage (React Three Fiber / Three.js + Shaders, Particles & Scroll/Pointer Camera)

```tsx
'use client';

import { useEffect, useRef } from 'react';
import { motion, useScroll, useTransform, useReducedMotion } from 'motion/react';
import * as THREE from 'three';

export function InteractiveOrbital3DStage() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const reduceMotion = useReducedMotion();
  const { scrollYProgress } = useScroll();
  const yParallax = useTransform(scrollYProgress, [0, 1], [0, -48]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const readCssColor = (token: string): THREE.Color => {
      const probe = document.createElement('span');
      probe.style.color = `var(${token})`;
      document.body.appendChild(probe);
      const resolved = getComputedStyle(probe).color;
      probe.remove();
      const ctx = document.createElement('canvas').getContext('2d');
      if (ctx) {
        ctx.fillStyle = resolved;
        return new THREE.Color(ctx.fillStyle);
      }
      return new THREE.Color().setStyle(resolved);
    };

    const g1Col = readCssColor('--g1');
    const g3Col = readCssColor('--g3');
    const textCol = readCssColor('--text');

    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(canvas.clientWidth || 640, canvas.clientHeight || 420, false);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(50, (canvas.clientWidth || 640) / (canvas.clientHeight || 420), 0.1, 100);
    camera.position.set(0, 0.4, 4.2);

    const ambient = new THREE.AmbientLight(g3Col, 0.65);
    const keyLight = new THREE.DirectionalLight(textCol, 1.8);
    keyLight.position.set(3, 4, 5);
    const rimLight = new THREE.PointLight(g1Col, 2.4, 14);
    rimLight.position.set(-3, -2, 3);
    scene.add(ambient, keyLight, rimLight);

    const coreGeo = new THREE.IcosahedronGeometry(1.05, 4);
    const shaderMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uPointer: { value: new THREE.Vector2(0, 0) },
        uColorA: { value: g3Col },
        uColorB: { value: g1Col }
      },
      vertexShader: `
        uniform float uTime;
        uniform vec2 uPointer;
        varying vec3 vNormal;
        void main() {
          vNormal = normalMatrix * normal;
          vec3 pos = position + normal * sin(uTime * 2.0 + position.y * 3.5 + uPointer.x * 2.0) * 0.08;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uColorA;
        uniform vec3 uColorB;
        varying vec3 vNormal;
        void main() {
          float fresnel = pow(1.0 - abs(dot(normalize(vNormal), vec3(0.0, 0.0, 1.0))), 2.2);
          vec3 col = mix(uColorA, uColorB, fresnel);
          gl_FragColor = vec4(col, 0.92);
        }
      `,
      transparent: true
    });
    const coreMesh = new THREE.Mesh(coreGeo, shaderMat);
    scene.add(coreMesh);

    const particleCount = 320;
    const positions = new Float32Array(particleCount * 3);
    for (let i = 0; i < particleCount * 3; i++) {
      positions[i] = (Math.random() - 0.5) * 7.5;
    }
    const particleGeo = new THREE.BufferGeometry();
    particleGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const particleMat = new THREE.PointsMaterial({ color: g3Col, size: 0.035, transparent: true, opacity: 0.75 });
    const particles = new THREE.Points(particleGeo, particleMat);
    scene.add(particles);

    const pointer = { x: 0, y: 0 };
    const onMove = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      pointer.x = ((e.clientX - r.left) / (r.width || 1) - 0.5) * 2;
      pointer.y = -(((e.clientY - r.top) / (r.height || 1) - 0.5) * 2);
      shaderMat.uniforms.uPointer.value.set(pointer.x, pointer.y);
    };
    canvas.addEventListener('pointermove', onMove);

    const timer = new THREE.Timer();
    let rafId = 0;
    const renderFrame = () => {
      timer.update();
      const dt = Math.min(timer.getDelta(), 0.05);
      shaderMat.uniforms.uTime.value = timer.getElapsed();
      if (!reduceMotion) {
        coreMesh.rotation.y += (0.35 + pointer.x * 0.6) * dt;
        coreMesh.rotation.x += (0.2 + pointer.y * 0.6) * dt;
        particles.rotation.y -= 0.1 * dt;
        camera.position.x += (pointer.x * 0.45 - camera.position.x) * 0.06;
        camera.position.y += (pointer.y * 0.35 - camera.position.y) * 0.06;
        camera.lookAt(0, 0, 0);
      }
      renderer.render(scene, camera);
      if (!reduceMotion) rafId = requestAnimationFrame(renderFrame);
    };
    rafId = requestAnimationFrame(renderFrame);

    return () => {
      cancelAnimationFrame(rafId);
      timer.dispose();
      canvas.removeEventListener('pointermove', onMove);
      coreGeo.dispose();
      shaderMat.dispose();
      particleGeo.dispose();
      particleMat.dispose();
      renderer.dispose();
    };
  }, [reduceMotion]);

  return (
    <motion.div
      drag="x"
      dragConstraints={{ left: -24, right: 24 }}
      style={reduceMotion ? { touchAction: 'none' } : { y: yParallax, touchAction: 'none' }}
      className="relative w-full h-[420px] overflow-hidden touch-none"
    >
      <canvas ref={canvasRef} data-3d-stage="true" className="w-full h-full block" />
    </motion.div>
  );
}
```

---

## 6. Modern Scroll Interaction Effects (`useScroll` + `useSpring` Progress & Sticky Glass Header)

```tsx
'use client';

import { motion, useReducedMotion, useScroll, useSpring, useTransform } from 'motion/react';
import { useEffect, useState } from 'react';

export function ScrollChoreographyChrome({ brand }: { brand: string }) {
  const reduceMotion = useReducedMotion();
  const { scrollYProgress } = useScroll();
  const scaleX = useSpring(scrollYProgress, { stiffness: 260, damping: 30, restDelta: 0.001 });
  const parallaxY = useTransform(scrollYProgress, [0, 1], [0, -32]);
  const [elevated, setElevated] = useState(false);

  useEffect(() => {
    const onScroll = () => setElevated(window.scrollY > 20);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <>
      <motion.div
        aria-hidden="true"
        style={{ scaleX: reduceMotion ? scrollYProgress : scaleX, backgroundImage: 'var(--grad-mesh)' }}
        className="fixed inset-x-0 top-0 z-50 h-0.5 origin-left"
      />
      <motion.header
        style={
          reduceMotion
            ? undefined
            : {
                y: parallaxY,
                ...(elevated ? { background: 'var(--header-scrolled-bg)', color: 'var(--header-scrolled-fg)' } : {})
              }
        }
        className={`sticky top-3 z-40 mx-auto max-w-6xl rounded-2xl px-4 py-2.5 ${
          elevated
            ? 'glass-surface border border-[var(--glass-border)] backdrop-blur-[var(--glass-blur)] backdrop-saturate-[180%] shadow-[var(--glass-highlight)]'
            : 'bg-transparent'
        }`}
      >
        <span className="font-semibold">{brand}</span>
      </motion.header>
    </>
  );
}
```

## 7. Interactive Hero Banner Carousel Transitions (`AnimatePresence` + Keyboard/Swipe/Pause)

```tsx
'use client';

import { AnimatePresence, motion, useReducedMotion, useScroll, useTransform } from 'motion/react';
import { useEffect, useState } from 'react';

export interface CarouselMotionSlide {
  id: string;
  headline: string;
  summary: string;
  image: string;
  imageAlt?: string;
}

export function HeroBannerCarouselMotion({ slides }: { slides: CarouselMotionSlide[] }) {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const reduceMotion = useReducedMotion();
  const { scrollYProgress } = useScroll();
  const bannerParallax = useTransform(scrollYProgress, [0, 0.5], [0, -24]);

  const step = (delta: number) => {
    if (!slides.length) return;
    setIndex((prev) => ((prev + delta) % slides.length + slides.length) % slides.length);
  };

  useEffect(() => {
    if (slides.length <= 1 || reduceMotion) return;
    const timer = setInterval(() => {
      if (!paused) step(1);
    }, 3400);
    return () => clearInterval(timer);
  }, [paused, reduceMotion, slides.length]);

  const current = slides[index];
  return (
    <section
      aria-roledescription="carousel"
      aria-label="Featured showcase highlights"
      tabIndex={0}
      style={{ perspective: 1200, backgroundImage: 'var(--grad-ambient)' }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
      }}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={() => setPaused(false)}
      className="relative w-full min-h-[75dvh] overflow-hidden flex flex-col justify-end px-6 md:px-14 py-12"
    >
      <AnimatePresence mode="wait">
        {current && (
          <motion.div
            key={current.id}
            drag={reduceMotion ? false : 'x'}
            dragConstraints={{ left: 0, right: 0 }}
            onDragEnd={(_, info) => {
              if (info.offset.x < -50) step(1);
              else if (info.offset.x > 50) step(-1);
            }}
            initial={reduceMotion ? false : { opacity: 0, x: 24 }}
            animate={{ opacity: 1, x: 0 }}
            exit={reduceMotion ? undefined : { opacity: 0, x: -24 }}
            style={reduceMotion ? { transformPerspective: 1200 } : { y: bannerParallax, transformPerspective: 1200 }}
            transition={{ type: 'spring', stiffness: 300, damping: 28 }}
            className="glass-surface w-full touch-none rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] backdrop-blur-[var(--glass-blur)] backdrop-saturate-[180%] shadow-[var(--glass-highlight)] p-6"
          >
            <img
              src={current.image}
              alt={current.imageAlt || current.headline}
              className="absolute inset-0 -z-10 h-full w-full object-cover"
            />
            <h2 className="text-3xl md:text-5xl font-bold text-[var(--text-primary)]">{current.headline}</h2>
            <p className="mt-2 max-w-2xl text-sm md:text-base text-[var(--text-muted)]">{current.summary}</p>
          </motion.div>
        )}
      </AnimatePresence>
      <div className="mt-6 flex items-center justify-between">
        <div role="tablist" aria-label="Slide indicators" className="glass-surface flex gap-2 rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)] backdrop-blur-[var(--glass-blur)] backdrop-saturate-[180%] shadow-[var(--glass-highlight)] px-3 py-2">
          {slides.map((s, idx) => (
            <motion.button key={s.id} type="button" role="tab" aria-selected={idx === index} aria-label={`Slide ${idx + 1}`} whileTap={{ scale: 0.9 }} onClick={() => setIndex(idx)} style={idx === index ? { backgroundImage: 'var(--grad-mesh)' } : undefined} className="h-3 w-3 rounded-full border border-[var(--glass-border)] bg-[color-mix(in_oklch,var(--bg)_90%,var(--g1)_10%)]" />
          ))}
        </div>
        <div className="flex gap-2">
          <motion.button type="button" whileHover={{ scale: 1.04 }} whileTap={{ scale: 0.95 }} transition={{ type: 'spring', stiffness: 360, damping: 24 }} aria-label="Previous slide" onClick={() => step(-1)} className="glass-surface min-h-[44px] px-3 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] backdrop-blur-[var(--glass-blur)] backdrop-saturate-[180%] shadow-[var(--glass-highlight)]">Prev</motion.button>
          <motion.button type="button" whileHover={{ scale: 1.04 }} whileTap={{ scale: 0.95 }} transition={{ type: 'spring', stiffness: 360, damping: 24 }} aria-label="Next slide" onClick={() => step(1)} className="glass-surface min-h-[44px] px-3 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] backdrop-blur-[var(--glass-blur)] backdrop-saturate-[180%] shadow-[var(--glass-highlight)]">Next</motion.button>
        </div>
      </div>
    </section>
  );
}
```

```css
/* Global 4-stop analogous OKLCH tokens & single-layer glass (no background-blend-mode: screen, no glass on glass, no colored glow) */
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

  /* Canonical aliases */
  --bg-canvas: var(--bg);
  --text-primary: var(--text);
  --bg-glass: var(--glass-bg);
  --border-hairline: var(--glass-border);
  --glass-specular: var(--glass-highlight);
  --grad-1: var(--g1);
  --grad-2: var(--g2);
  --grad-3: var(--g3);
  --grad-4: var(--g4);
  --grad-mesh: linear-gradient(135deg, var(--grad-1), var(--grad-2), var(--grad-3), var(--grad-4));
  --grad-ambient: radial-gradient(circle at 15% 20%, color-mix(in oklch, var(--grad-1) 20%, transparent), transparent 48%), radial-gradient(circle at 84% 78%, color-mix(in oklch, var(--grad-4) 18%, transparent), transparent 52%);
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
}
@supports not (backdrop-filter: blur(1px)) {
  .glass-surface { background: color-mix(in oklch, var(--bg) 92%, var(--g1)); }
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}
```

