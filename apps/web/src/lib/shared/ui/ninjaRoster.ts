/**
 * Canonical 9-ninja squad asset registry and route choreography map.
 * All sprites live locally under /ninjas/*.webp (front + q34 action poses).
 */

export const NINJA_ROSTER = [
  {
    id: '01_sannin',
    slug: 'sannin',
    name: 'Sannin',
    role: 'Village Orchestrator',
    frontSrc: '/ninjas/01_sannin_front.webp',
    actionSrc: '/ninjas/01_sannin_q34.webp',
    gradientVar: 'var(--theme-grad-1)',
    tagline: 'Coordinating every scroll and gateway stream.'
  },
  {
    id: '02_genin',
    slug: 'genin',
    name: 'Genin',
    role: 'Codebase Scout',
    frontSrc: '/ninjas/02_genin_front.webp',
    actionSrc: '/ninjas/02_genin_q34.webp',
    gradientVar: 'var(--theme-grad-2)',
    tagline: 'Mapping symbols and repository trails at speed.'
  },
  {
    id: '03_kage',
    slug: 'kage',
    name: 'Kage',
    role: 'Chief Architect',
    frontSrc: '/ninjas/03_kage_front.webp',
    actionSrc: '/ninjas/03_kage_q34.webp',
    gradientVar: 'var(--theme-grad-3)',
    tagline: 'Holding architecture boundaries and zero-slop gates.'
  },
  {
    id: '04_yamanaka',
    slug: 'yamanaka',
    name: 'Yamanaka',
    role: 'Spatial Artist',
    frontSrc: '/ninjas/04_yamanaka_front.webp',
    actionSrc: '/ninjas/04_yamanaka_q34.webp',
    gradientVar: 'var(--theme-grad-4)',
    tagline: 'Weaving kinetic light, color, and spatial depth.'
  },
  {
    id: '05_chunin',
    slug: 'chunin',
    name: 'Chunin',
    role: 'Intel & Search',
    frontSrc: '/ninjas/05_chunin_front.webp',
    actionSrc: '/ninjas/05_chunin_q34.webp',
    gradientVar: 'var(--theme-grad-1)',
    tagline: 'Cross-referencing knowledge scrolls and live feeds.'
  },
  {
    id: '06_jonin',
    slug: 'jonin',
    name: 'Jonin',
    role: 'UI & Motion Lead',
    frontSrc: '/ninjas/06_jonin_front.webp',
    actionSrc: '/ninjas/06_jonin_q34.webp',
    gradientVar: 'var(--theme-grad-2)',
    tagline: 'Choreographing tactile surfaces and fluid frames.'
  },
  {
    id: '07_anbu',
    slug: 'anbu',
    name: 'Anbu',
    role: 'Systems & Bridges',
    frontSrc: '/ninjas/07_anbu_front.webp',
    actionSrc: '/ninjas/07_anbu_q34.webp',
    gradientVar: 'var(--theme-grad-3)',
    tagline: 'Keeping gateways, tunnels, and processes airtight.'
  },
  {
    id: '08_tokubetsu',
    slug: 'tokubetsu',
    name: 'Tokubetsu',
    role: 'Chronicle Scribe',
    frontSrc: '/ninjas/08_tokubetsu_front.webp',
    actionSrc: '/ninjas/08_tokubetsu_q34.webp',
    gradientVar: 'var(--theme-grad-4)',
    tagline: 'Recording living architecture maps and runbooks.'
  },
  {
    id: '09_akatsuki',
    slug: 'akatsuki',
    name: 'Akatsuki',
    role: 'Security Sentinel',
    frontSrc: '/ninjas/09_akatsuki_front.webp',
    actionSrc: '/ninjas/09_akatsuki_q34.webp',
    gradientVar: 'var(--theme-grad-1)',
    tagline: 'Testing defenses and guarding every perimeter.'
  }
];

const ROUTE_NINJA_MAP = {
  '/dashboard': ['01_sannin', '03_kage', '06_jonin'],
  '/activity': ['01_sannin', '07_anbu'],
  '/agents': ['03_kage', '01_sannin'],
  '/skills': ['06_jonin', '05_chunin'],
  '/persona': ['04_yamanaka', '03_kage'],
  '/context': ['02_genin', '08_tokubetsu'],
  '/clients': ['06_jonin', '02_genin'],
  '/bridges': ['07_anbu', '01_sannin'],
  '/remote': ['07_anbu', '09_akatsuki'],
  '/savings': ['05_chunin', '03_kage'],
  '/search': ['05_chunin', '02_genin'],
  '/code': ['02_genin', '03_kage'],
  '/detector': ['09_akatsuki', '05_chunin'],
  '/tasks': ['01_sannin', '06_jonin'],
  '/doctor': ['07_anbu', '08_tokubetsu'],
  '/docs': ['08_tokubetsu', '05_chunin'],
  '/settings': ['03_kage', '09_akatsuki']
};

const BY_ID = new Map(NINJA_ROSTER.map((n) => [n.id, n]));

export function getNinjaById(id) {
  return BY_ID.get(id) || NINJA_ROSTER[0];
}

export function getNinjasForRoute(pathname) {
  const clean = typeof pathname === 'string' && pathname.trim()
    ? pathname.trim().replace(/\/+$/, '') || '/dashboard'
    : '/dashboard';
  const normalized = clean === '/' ? '/dashboard' : clean;
  const ids = ROUTE_NINJA_MAP[normalized];
  if (ids) {
    return ids.map((id) => getNinjaById(id));
  }
  const hash = normalized.split('').reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) >>> 0, 7);
  const first = NINJA_ROSTER[hash % NINJA_ROSTER.length];
  const second = NINJA_ROSTER[(hash + 3) % NINJA_ROSTER.length];
  return [first, second];
}

export function pickRandomNinja(excludeId = '') {
  const pool = excludeId
    ? NINJA_ROSTER.filter((n) => n.id !== excludeId)
    : NINJA_ROSTER;
  if (!pool.length) return NINJA_ROSTER[0];
  const idx = Math.floor(Math.random() * pool.length);
  return pool[idx];
}
