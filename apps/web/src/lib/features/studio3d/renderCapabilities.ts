/**
 * Client-side WebGL, integrated GPU (iGPU), and CPU software rendering capability detection
 * for Yamanaka Creative Studio. Guarantees graceful degradation without discrete GPUs.
 */

export type ClientRenderMode = 'auto' | 'gpu' | 'igpu' | 'cpu';
export type DetectedRendererTier = 'discrete-gpu' | 'igpu' | 'software-webgl' | 'cpu-2d';
export type EffectiveRenderEngine = 'threlte-full' | 'threlte-igpu' | 'canvas-2d-cpu';

export interface ClientRenderCapabilities {
  webgl2: boolean;
  webgl1: boolean;
  tier: DetectedRendererTier;
  rendererName: string;
  vendorName: string;
  recommendedMode: 'gpu' | 'igpu' | 'cpu';
  dprCap: number;
}

export interface EffectiveClientProfile {
  requestedMode: ClientRenderMode;
  effectiveEngine: EffectiveRenderEngine;
  effectiveComputeMode: 'gpu' | 'igpu' | 'cpu';
  dpr: number;
  enablePostProcessing: boolean;
  fallbackApplied: boolean;
  label: string;
  reason: string;
}

const SOFTWARE_RENDERER_PATTERN = /\b(swiftshader|llvmpipe|softpipe|software rasterizer|microsoft basic render|lavapipe|angle.*swiftshader|mesa offscreen|subzero)\b/i;
const DISCRETE_GPU_PATTERN = /\b(nvidia|geforce|rtx\s*\d|gtx\s*\d|quadro|tesla|titan|radeon\s+rx\b|radeon\s+pro\s+w|firepro|instinct|arc\s+a\d{3}|arc\s+b\d{3})\b/i;
const IGPU_PATTERN = /\b(intel|uhd\s+graphics|iris|hd\s+graphics|mesa\s+intel|amd\s+radeon\(tm\)\s+graphics|radeon\s+vega|renoir|cezanne|barcelo|rembrandt|phoenix|hawk\s+point|strix|apple\s+m\d|apple\s+gpu|mali|adreno|integrated)\b/i;

function makeCpuCapabilities(rendererName: string): ClientRenderCapabilities {
  return {
    webgl2: false,
    webgl1: false,
    tier: 'cpu-2d',
    rendererName,
    vendorName: 'CPU',
    recommendedMode: 'cpu',
    dprCap: 1
  };
}

function makeProfile(
  requestedMode: ClientRenderMode,
  effectiveEngine: EffectiveRenderEngine,
  effectiveComputeMode: 'gpu' | 'igpu' | 'cpu',
  opts: { dpr: number; enablePostProcessing: boolean; fallbackApplied: boolean; label: string; reason: string }
): EffectiveClientProfile {
  return {
    requestedMode,
    effectiveEngine,
    effectiveComputeMode,
    dpr: opts.dpr,
    enablePostProcessing: opts.enablePostProcessing,
    fallbackApplied: opts.fallbackApplied,
    label: opts.label,
    reason: opts.reason
  };
}

export function normalizeClientRenderMode(value: unknown): ClientRenderMode {
  const clean = String(value || 'auto').trim().toLowerCase();
  if (clean === 'gpu' || clean === 'igpu' || clean === 'cpu') return clean;
  return 'auto';
}

export function classifyRendererString(renderer: string, vendor = ''): DetectedRendererTier {
  const combined = `${vendor} ${renderer}`.trim();
  if (!combined) return 'cpu-2d';
  if (SOFTWARE_RENDERER_PATTERN.test(combined)) return 'software-webgl';
  if (DISCRETE_GPU_PATTERN.test(combined)) return 'discrete-gpu';
  if (IGPU_PATTERN.test(combined)) return 'igpu';
  return 'igpu';
}

export function probeClientRenderCapabilities(): ClientRenderCapabilities {
  if (typeof document === 'undefined') {
    return makeCpuCapabilities('SSR / Headless CPU');
  }

  let webgl2 = false;
  let webgl1 = false;
  let rendererName = '';
  let vendorName = '';

  try {
    const probeCanvas = document.createElement('canvas');
    let gl: WebGLRenderingContext | WebGL2RenderingContext | null = null;
    try {
      gl = probeCanvas.getContext('webgl2', {
        failIfMajorPerformanceCaveat: false,
        powerPreference: 'default'
      }) as WebGL2RenderingContext | null;
      webgl2 = Boolean(gl);
    } catch (err) {
      console.warn('[Yamanaka renderCapabilities] WebGL2 probe threw:', err);
      gl = null;
    }

    if (!gl) {
      try {
        gl = probeCanvas.getContext('webgl', {
          failIfMajorPerformanceCaveat: false,
          powerPreference: 'low-power'
        }) as WebGLRenderingContext | null;
        webgl1 = Boolean(gl);
      } catch (err) {
        console.warn('[Yamanaka renderCapabilities] WebGL1 probe threw:', err);
        gl = null;
      }
    } else {
      webgl1 = true;
    }

    if (gl) {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      if (dbg) {
        rendererName = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '');
        vendorName = String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) || '');
      }
      rendererName = rendererName || String(gl.getParameter(gl.RENDERER) || '');
      vendorName = vendorName || String(gl.getParameter(gl.VENDOR) || '');
      const loseCtx = gl.getExtension('WEBGL_lose_context');
      if (loseCtx) loseCtx.loseContext();
    }
  } catch (err) {
    console.warn('[Yamanaka renderCapabilities] Canvas probe failed; falling back to 2D CPU:', err);
  }

  if (!webgl2 && !webgl1) {
    return makeCpuCapabilities('Software 2D Canvas (CPU)');
  }

  const tier = classifyRendererString(rendererName, vendorName);
  const recommendedMode: 'gpu' | 'igpu' | 'cpu' =
    tier === 'discrete-gpu' ? 'gpu' : tier === 'igpu' ? 'igpu' : 'cpu';

  return {
    webgl2,
    webgl1,
    tier,
    rendererName: rendererName || (webgl2 ? 'WebGL2 Renderer' : 'WebGL1 Renderer'),
    vendorName: vendorName || 'Browser',
    recommendedMode,
    dprCap: tier === 'discrete-gpu' ? 2 : 1
  };
}

export function resolveEffectiveClientProfile(
  requested: ClientRenderMode | string,
  capabilities: ClientRenderCapabilities
): EffectiveClientProfile {
  const requestedMode = normalizeClientRenderMode(requested);
  const hasWebgl = capabilities.webgl2 || capabilities.webgl1;
  const fullDpr = Math.min(2, capabilities.dprCap || 2);

  if (requestedMode === 'cpu') {
    return makeProfile(requestedMode, 'canvas-2d-cpu', 'cpu', {
      dpr: 1,
      enablePostProcessing: false,
      fallbackApplied: false,
      label: 'CPU Software (2D Canvas)',
      reason: 'Pure CPU software renderer active. No discrete GPU or WebGL acceleration required.'
    });
  }

  if (!hasWebgl) {
    return makeProfile(requestedMode, 'canvas-2d-cpu', 'cpu', {
      dpr: 1,
      enablePostProcessing: false,
      fallbackApplied: true,
      label: 'CPU Software Fallback',
      reason: 'WebGL is unavailable on this display; switched automatically to the 2D Canvas CPU renderer.'
    });
  }

  if (requestedMode === 'igpu') {
    const isSoftware = capabilities.tier === 'software-webgl';
    return makeProfile(requestedMode, 'threlte-igpu', 'igpu', {
      dpr: 1,
      enablePostProcessing: false,
      fallbackApplied: isSoftware,
      label: isSoftware ? 'Software WebGL (iGPU Profile)' : 'iGPU Low-Power WebGL',
      reason: isSoftware
        ? 'No hardware iGPU detected; running low-power 1x DPR profile on software WebGL.'
        : 'Integrated GPU profile active (1x DPR, direct rendering without heavy bokeh/bloom passes).'
    });
  }

  if (capabilities.tier === 'discrete-gpu') {
    return makeProfile(requestedMode, 'threlte-full', 'gpu', {
      dpr: fullDpr,
      enablePostProcessing: true,
      fallbackApplied: false,
      label: requestedMode === 'auto' ? 'Auto: Discrete GPU' : 'Discrete GPU WebGL2',
      reason: `Hardware acceleration active via ${capabilities.rendererName}.`
    });
  }

  if (capabilities.tier === 'igpu') {
    const fellBack = requestedMode === 'gpu';
    return makeProfile(requestedMode, 'threlte-igpu', 'igpu', {
      dpr: 1,
      enablePostProcessing: false,
      fallbackApplied: fellBack,
      label: fellBack ? 'iGPU Fallback Profile' : 'Auto: Integrated GPU (iGPU)',
      reason: fellBack
        ? `Discrete GPU unavailable (${capabilities.rendererName}); adapted to iGPU low-power rendering.`
        : `Integrated GPU detected (${capabilities.rendererName}); running 1x DPR low-power profile.`
    });
  }

  return makeProfile(requestedMode, 'canvas-2d-cpu', 'cpu', {
    dpr: 1,
    enablePostProcessing: false,
    fallbackApplied: true,
    label: requestedMode === 'auto' ? 'Auto: CPU Software' : 'CPU Software Fallback',
    reason: `Software WebGL detected (${capabilities.rendererName}); using CPU 2D Canvas for smooth low-overhead playback.`
  });
}
