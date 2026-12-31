/**
 * Canonical 9-ninja squad 2D asset registry, anime pose frames, depth layers,
 * Konoha Village station map, and route choreography.
 * All sprites live locally under /ninjas/*.webp.
 */

export type WeaponArchetype = 'kunai' | 'shuriken' | 'scroll' | 'katana' | 'seal';
export type AnimeMotionMode = 'idle' | 'run' | 'patrol' | 'jump' | 'combat';

export interface NinjaDepthLayers {
  bg: string;
  mid: string;
  fg: string;
}

export interface NinjaProfile {
  id: string;
  slug: string;
  name: string;
  role: string;
  frontSrc: string;
  actionSrc: string;
  walkSrc: string;
  crouchSrc: string;
  jumpSrc: string;
  fallSrc: string;
  dashSrc: string;
  workSrc: string;
  ultSrc: string;
  vfxSrc: string;
  depthLayers?: NinjaDepthLayers;
  stationName: string;
  stationZone: string;
  weaponName: string;
  weaponType: WeaponArchetype;
  gradientVar: string;
  tagline: string;
}

export const NINJA_ROSTER: NinjaProfile[] = [
  {
    id: '01_sannin',
    slug: 'sannin',
    name: 'Sannin',
    role: 'Village Orchestrator',
    frontSrc: '/ninjas/01_sannin_front.webp',
    actionSrc: '/ninjas/01_sannin_q34.webp',
    walkSrc: '/ninjas/01_sannin_walk.webp',
    crouchSrc: '/ninjas/01_sannin_crouch.webp',
    jumpSrc: '/ninjas/01_sannin_jump.webp',
    fallSrc: '/ninjas/01_sannin_fall.webp',
    dashSrc: '/ninjas/01_sannin_dash.webp',
    workSrc: '/ninjas/01_sannin_work.webp',
    ultSrc: '/ninjas/01_sannin_ult.webp',
    vfxSrc: '/ninjas/01_sannin_vfx.webp',
    stationName: 'Hokage Command Tower',
    stationZone: 'Central Plaza',
    weaponName: 'Command Katana & Summoning Scroll',
    weaponType: 'katana',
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
    walkSrc: '/ninjas/02_genin_walk.webp',
    crouchSrc: '/ninjas/02_genin_crouch.webp',
    jumpSrc: '/ninjas/02_genin_jump.webp',
    fallSrc: '/ninjas/02_genin_fall.webp',
    dashSrc: '/ninjas/02_genin_dash.webp',
    workSrc: '/ninjas/02_genin_work.webp',
    ultSrc: '/ninjas/02_genin_ult.webp',
    vfxSrc: '/ninjas/02_genin_vfx.webp',
    stationName: 'Scout Training Grounds',
    stationZone: 'West Dojo',
    weaponName: 'Recon Kunai',
    weaponType: 'kunai',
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
    walkSrc: '/ninjas/03_kage_walk.webp',
    crouchSrc: '/ninjas/03_kage_crouch.webp',
    jumpSrc: '/ninjas/03_kage_jump.webp',
    fallSrc: '/ninjas/03_kage_fall.webp',
    dashSrc: '/ninjas/03_kage_dash.webp',
    workSrc: '/ninjas/03_kage_work.webp',
    ultSrc: '/ninjas/03_kage_ult.webp',
    vfxSrc: '/ninjas/03_kage_vfx.webp',
    depthLayers: {
      bg: '/ninjas/03_kage_depth_bg.webp',
      mid: '/ninjas/03_kage_depth_mid.webp',
      fg: '/ninjas/03_kage_depth_fg.webp'
    },
    stationName: 'Kage Council Spire',
    stationZone: 'North Terrace',
    weaponName: 'Sovereign Chakra Staff',
    weaponType: 'seal',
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
    walkSrc: '/ninjas/04_yamanaka_walk.webp',
    crouchSrc: '/ninjas/04_yamanaka_crouch.webp',
    jumpSrc: '/ninjas/04_yamanaka_jump.webp',
    fallSrc: '/ninjas/04_yamanaka_fall.webp',
    dashSrc: '/ninjas/04_yamanaka_dash.webp',
    workSrc: '/ninjas/04_yamanaka_work.webp',
    ultSrc: '/ninjas/04_yamanaka_ult.webp',
    vfxSrc: '/ninjas/04_yamanaka_vfx.webp',
    stationName: 'Illusion Atelier',
    stationZone: 'South Pavilion',
    weaponName: 'Illusion Brush & Codex',
    weaponType: 'scroll',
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
    walkSrc: '/ninjas/05_chunin_walk.webp',
    crouchSrc: '/ninjas/05_chunin_crouch.webp',
    jumpSrc: '/ninjas/05_chunin_jump.webp',
    fallSrc: '/ninjas/05_chunin_fall.webp',
    dashSrc: '/ninjas/05_chunin_dash.webp',
    workSrc: '/ninjas/05_chunin_work.webp',
    ultSrc: '/ninjas/05_chunin_ult.webp',
    vfxSrc: '/ninjas/05_chunin_vfx.webp',
    stationName: 'Intel Courtyard',
    stationZone: 'East Quarter',
    weaponName: 'Sealing Blade & Talismans',
    weaponType: 'shuriken',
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
    walkSrc: '/ninjas/06_jonin_walk.webp',
    crouchSrc: '/ninjas/06_jonin_crouch.webp',
    jumpSrc: '/ninjas/06_jonin_jump.webp',
    fallSrc: '/ninjas/06_jonin_fall.webp',
    dashSrc: '/ninjas/06_jonin_dash.webp',
    workSrc: '/ninjas/06_jonin_work.webp',
    ultSrc: '/ninjas/06_jonin_ult.webp',
    vfxSrc: '/ninjas/06_jonin_vfx.webp',
    stationName: 'Craft & Motion Pavilion',
    stationZone: 'East Terrace',
    weaponName: 'Tempest War Fan',
    weaponType: 'shuriken',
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
    walkSrc: '/ninjas/07_anbu_walk.webp',
    crouchSrc: '/ninjas/07_anbu_crouch.webp',
    jumpSrc: '/ninjas/07_anbu_jump.webp',
    fallSrc: '/ninjas/07_anbu_fall.webp',
    dashSrc: '/ninjas/07_anbu_dash.webp',
    workSrc: '/ninjas/07_anbu_work.webp',
    ultSrc: '/ninjas/07_anbu_ult.webp',
    vfxSrc: '/ninjas/07_anbu_vfx.webp',
    stationName: 'ANBU Shadow Barracks',
    stationZone: 'West Fortress',
    weaponName: 'Twin Shadow Tantō',
    weaponType: 'katana',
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
    walkSrc: '/ninjas/08_tokubetsu_walk.webp',
    crouchSrc: '/ninjas/08_tokubetsu_crouch.webp',
    jumpSrc: '/ninjas/08_tokubetsu_jump.webp',
    fallSrc: '/ninjas/08_tokubetsu_fall.webp',
    dashSrc: '/ninjas/08_tokubetsu_dash.webp',
    workSrc: '/ninjas/08_tokubetsu_work.webp',
    ultSrc: '/ninjas/08_tokubetsu_ult.webp',
    vfxSrc: '/ninjas/08_tokubetsu_vfx.webp',
    stationName: 'Archive Library',
    stationZone: 'South-East Hall',
    weaponName: 'Imperial Chronicle Scroll',
    weaponType: 'scroll',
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
    walkSrc: '/ninjas/09_akatsuki_walk.webp',
    crouchSrc: '/ninjas/09_akatsuki_crouch.webp',
    jumpSrc: '/ninjas/09_akatsuki_jump.webp',
    fallSrc: '/ninjas/09_akatsuki_fall.webp',
    dashSrc: '/ninjas/09_akatsuki_dash.webp',
    workSrc: '/ninjas/09_akatsuki_work.webp',
    ultSrc: '/ninjas/09_akatsuki_ult.webp',
    vfxSrc: '/ninjas/09_akatsuki_vfx.webp',
    stationName: 'Barrier Watchtower',
    stationZone: 'South-West Gate',
    weaponName: 'Crimson Barrier Scythe',
    weaponType: 'seal',
    gradientVar: 'var(--theme-grad-1)',
    tagline: 'Testing defenses and guarding every perimeter.'
  }
];

const ROUTE_NINJA_MAP: Record<string, string[]> = {
  '/dashboard': ['01_sannin', '03_kage', '06_jonin'],
  '/activity': ['01_sannin', '07_anbu'],
  '/agents': ['03_kage', '01_sannin'],
  '/skills': ['06_jonin', '05_chunin'],
  '/persona': ['04_yamanaka', '03_kage'],
  '/context': ['02_genin', '08_tokubetsu'],
  '/clients': ['06_jonin', '02_genin'],
  '/bridges': ['07_anbu', '01_sannin'],
  '/vault': ['09_akatsuki', '03_kage'],
  '/cve': ['09_akatsuki', '07_anbu'],
  '/remote': ['07_anbu', '09_akatsuki'],
  '/savings': ['05_chunin', '03_kage'],
  '/search': ['05_chunin', '02_genin'],
  '/code': ['02_genin', '03_kage'],
  '/detector': ['09_akatsuki', '05_chunin'],
  '/tasks': ['01_sannin', '06_jonin'],
  '/doctor': ['07_anbu', '08_tokubetsu'],
  '/docs': ['08_tokubetsu', '05_chunin'],
  '/settings': ['03_kage', '09_akatsuki'],
  '/yamanaka': ['04_yamanaka', '06_jonin'],
  '/3d/maker': ['04_yamanaka', '06_jonin'],
  '/3d/setup': ['04_yamanaka', '07_anbu']
};

const BY_ID = new Map<string, NinjaProfile>(NINJA_ROSTER.map((n) => [n.id, n]));
const BY_SLUG = new Map<string, NinjaProfile>(NINJA_ROSTER.map((n) => [n.slug, n]));

export function getNinjaById(id: string | null | undefined): NinjaProfile {
  if (!id) return NINJA_ROSTER[0];
  return BY_ID.get(id) || NINJA_ROSTER[0];
}

export function getNinjaBySlug(rawSlug: string | null | undefined): NinjaProfile {
  const clean = String(rawSlug || '')
    .trim()
    .toLowerCase()
    .replace(/^@/, '')
    .replace(/^agent:/, '')
    .replace(/_/g, '-');
  if (!clean) return NINJA_ROSTER[0];
  if (clean.includes('tokubetsu')) return BY_SLUG.get('tokubetsu') || NINJA_ROSTER[0];
  if (clean.includes('sannin')) return BY_SLUG.get('sannin') || NINJA_ROSTER[0];
  if (clean.includes('genin')) return BY_SLUG.get('genin') || NINJA_ROSTER[0];
  if (clean.includes('kage')) return BY_SLUG.get('kage') || NINJA_ROSTER[0];
  if (clean.includes('yamanaka')) return BY_SLUG.get('yamanaka') || NINJA_ROSTER[0];
  if (clean.includes('chunin')) return BY_SLUG.get('chunin') || NINJA_ROSTER[0];
  if (clean.includes('jonin')) return BY_SLUG.get('jonin') || NINJA_ROSTER[0];
  if (clean.includes('anbu')) return BY_SLUG.get('anbu') || NINJA_ROSTER[0];
  if (clean.includes('akatsuki')) return BY_SLUG.get('akatsuki') || NINJA_ROSTER[0];
  return BY_SLUG.get(clean) || NINJA_ROSTER[0];
}

export function getNinjasForRoute(pathname: string | null | undefined): NinjaProfile[] {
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

export function pickRandomNinja(excludeId = ''): NinjaProfile {
  const pool = excludeId
    ? NINJA_ROSTER.filter((n) => n.id !== excludeId)
    : NINJA_ROSTER;
  if (!pool.length) return NINJA_ROSTER[0];
  const idx = Math.floor(Math.random() * pool.length);
  return pool[idx];
}
