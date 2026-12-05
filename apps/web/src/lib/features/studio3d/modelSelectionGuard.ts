/**
 * Pure TypeScript model filtering and validation guards for Yamanaka 3D & 2D Studio.
 * Prevents '__custom__' sentinels, image-generation models, and unconfigured/offline
 * 9router model IDs from being restored, selected, persisted, or submitted.
 */

export const CUSTOM_MODEL_SENTINEL = '__custom__';
export const STUDIO_3D_MODEL_STORAGE_KEY = 'konoha_3d_selected_model';

export interface StudioModelEntry {
  id: string;
  model_name?: string;
  raw_id?: string;
  bridge?: string;
  owned_by?: string;
  source?: string;
  group?: string;
  kind?: string;
  type?: string;
  imageOutput?: boolean;
  capabilities?: unknown;
  [key: string]: unknown;
}

export interface NineRouterHealthStatus {
  installed?: boolean;
  running?: boolean;
  port?: number;
  base_url?: string;
  model_count?: number;
  error?: string | null;
}

export interface ModelValidationResult {
  ok: boolean;
  value: string;
  reason: string | null;
}

const IMAGE_MODEL_ID_PATTERN =
  /(?:^|[/:_-])(dall-e|dalle|imagen|gpt-image|chatgpt-image|image-preview|image_preview|image-generation|image_generation|image-gen|image_gen|flux|sdxl|stable-diffusion|midjourney|comfyui|ideogram|recraft|seedream|kandinsky|playground-v\d|hidream|qwen-image)(?:$|[/:_.-]|\d)/i;

const IMAGE_SUFFIX_PATTERN = /(?:^|[/:_-])image(?:$|[/:_-]|-\d)/i;

export function isCustomModelSentinel(raw: unknown): boolean {
  return typeof raw === 'string' && raw.trim().toLowerCase() === CUSTOM_MODEL_SENTINEL;
}

export function isImageGenerationModelId(rawId: unknown): boolean {
  if (typeof rawId !== 'string') return false;
  const trimmed = rawId.trim();
  if (!trimmed) return false;
  return IMAGE_MODEL_ID_PATTERN.test(trimmed) || IMAGE_SUFFIX_PATTERN.test(trimmed);
}

function hasImageCapability(capabilities: unknown): boolean {
  if (!capabilities || typeof capabilities !== 'object' || Array.isArray(capabilities)) {
    return false;
  }
  const caps = capabilities as Record<string, unknown>;
  if (
    caps.imageOutput === true ||
    caps.image_output === true ||
    caps.imageGeneration === true ||
    caps.image_generation === true
  ) {
    return true;
  }
  const kind = String(caps.kind || caps.type || caps.modality || '').trim().toLowerCase();
  if (kind === 'image' || kind === 'image_api' || kind === 'image_generation') {
    return true;
  }
  if (Array.isArray(caps.output_modalities)) {
    const modalities = caps.output_modalities.map((m) => String(m || '').trim().toLowerCase());
    if (modalities.includes('image') && !modalities.includes('text')) {
      return true;
    }
  }
  return false;
}

export function isImageGenerationModel(entry: StudioModelEntry | null | undefined): boolean {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.imageOutput === true) return true;
  const kind = String(entry.kind || entry.type || '').trim().toLowerCase();
  if (kind === 'image' || kind === 'image_api' || kind === 'image_generation') {
    return true;
  }
  if (hasImageCapability(entry.capabilities)) return true;
  return (
    isImageGenerationModelId(entry.id) ||
    isImageGenerationModelId(entry.model_name) ||
    isImageGenerationModelId(entry.raw_id)
  );
}

export function isNineRouterModelId(rawId: unknown): boolean {
  return typeof rawId === 'string' && /^9router/i.test(rawId.trim());
}

export function isNineRouterModelEntry(entry: StudioModelEntry | string | null | undefined): boolean {
  if (!entry) return false;
  if (typeof entry === 'string') return isNineRouterModelId(entry);
  const tagFields = [entry.group, entry.source, entry.bridge, entry.owned_by];
  if (
    tagFields.some((val) => {
      const norm = typeof val === 'string' ? val.trim().toLowerCase() : '';
      return norm === '9router' || norm === 'client:9router';
    })
  ) {
    return true;
  }
  return (
    isNineRouterModelId(entry.id) ||
    isNineRouterModelId(entry.model_name) ||
    isNineRouterModelId(entry.raw_id)
  );
}

export function isClientCodingAgentEntry(entry: StudioModelEntry | null | undefined): boolean {
  if (!entry || typeof entry !== 'object') return false;
  if (isNineRouterModelEntry(entry)) return false;
  const source = String(entry.source || '').trim().toLowerCase();
  const group = String(entry.group || '').trim().toLowerCase();
  return source.startsWith('client:') || group === 'client_agent' || group === 'client_agents';
}

export function partitionAgentBridgeModels<T extends StudioModelEntry>(
  models: readonly T[]
): { clientAgentModels: T[]; nineRouterModels: T[]; otherModels: T[] } {
  const clientAgentModels: T[] = [];
  const nineRouterModels: T[] = [];
  const otherModels: T[] = [];
  for (const entry of Array.isArray(models) ? models : []) {
    if (isNineRouterModelEntry(entry)) {
      nineRouterModels.push(entry);
    } else if (isClientCodingAgentEntry(entry)) {
      clientAgentModels.push(entry);
    } else {
      otherModels.push(entry);
    }
  }
  return { clientAgentModels, nineRouterModels, otherModels };
}

/**
 * Determines whether 9router is configured and reachable.
 * Explicit `nine_router` telemetry is authoritative when present; otherwise falls back to
 * live discovered `groups.nine_router` endpoints.
 */
export function isNineRouterAvailable(
  nineRouterStatus: NineRouterHealthStatus | null | undefined,
  catalogModels: readonly StudioModelEntry[] = [],
  nineRouterGroup?: readonly StudioModelEntry[]
): boolean {
  if (nineRouterStatus && typeof nineRouterStatus === 'object') {
    return nineRouterStatus.running === true;
  }
  if (Array.isArray(nineRouterGroup)) {
    return nineRouterGroup.length > 0;
  }
  return catalogModels.some(
    (m) =>
      String(m?.group || '').trim().toLowerCase() === '9router' ||
      String(m?.source || '').trim().toLowerCase() === '9router'
  );
}

export function filterSelectableTextModels<T extends StudioModelEntry>(
  models: readonly T[],
  nineRouterStatus: NineRouterHealthStatus | null | undefined,
  nineRouterGroup?: readonly StudioModelEntry[]
): T[] {
  if (!Array.isArray(models) || models.length === 0) return [];
  const routerAvailable = isNineRouterAvailable(nineRouterStatus, models, nineRouterGroup);
  return models.filter((entry) => {
    if (!entry || typeof entry.id !== 'string') return false;
    const id = entry.id.trim();
    if (!id || isCustomModelSentinel(id)) return false;
    if (isImageGenerationModel(entry)) return false;
    if (isNineRouterModelEntry(entry) && !routerAvailable) return false;
    return true;
  });
}

export function validateCustomModelSelection(
  raw: unknown,
  nineRouterStatus: NineRouterHealthStatus | null | undefined,
  catalogModels: readonly StudioModelEntry[] = [],
  nineRouterGroup?: readonly StudioModelEntry[]
): ModelValidationResult {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) {
    return { ok: true, value: '', reason: null };
  }
  if (isCustomModelSentinel(trimmed)) {
    return { ok: false, value: '', reason: 'Enter a valid text/LLM model ID.' };
  }
  if (isImageGenerationModelId(trimmed)) {
    return {
      ok: false,
      value: '',
      reason: 'Image-generation models cannot be used here. Pick a text/LLM model or Inherited Priority.'
    };
  }
  const matched = catalogModels.find((m) => m && m.id === trimmed);
  if (matched && isImageGenerationModel(matched)) {
    return {
      ok: false,
      value: '',
      reason: 'Image-generation models cannot be used here. Pick a text/LLM model or Inherited Priority.'
    };
  }
  const routerAvailable = isNineRouterAvailable(nineRouterStatus, catalogModels, nineRouterGroup);
  if ((isNineRouterModelId(trimmed) || (matched && isNineRouterModelEntry(matched))) && !routerAvailable) {
    return {
      ok: false,
      value: '',
      reason: '9router is unconfigured or offline. Pick a configured text/LLM model or Inherited Priority.'
    };
  }
  return { ok: true, value: trimmed, reason: null };
}

export function resolveRestoredCatalogModel(
  saved: string | null,
  filteredCatalog: readonly StudioModelEntry[],
  nineRouterStatus: NineRouterHealthStatus | null | undefined,
  nineRouterGroup?: readonly StudioModelEntry[]
): string {
  if (typeof saved !== 'string') return '';
  const trimmed = saved.trim();
  if (!trimmed || isCustomModelSentinel(trimmed)) return '';
  if (!filteredCatalog.some((m) => m.id === trimmed)) return '';
  const check = validateCustomModelSelection(trimmed, nineRouterStatus, filteredCatalog, nineRouterGroup);
  return check.ok ? check.value : '';
}

export function resolveSubmittedModel(
  selectedModel: unknown,
  nineRouterStatus: NineRouterHealthStatus | null | undefined,
  catalogModels: readonly StudioModelEntry[] = [],
  nineRouterGroup?: readonly StudioModelEntry[]
): string | null {
  const check = validateCustomModelSelection(selectedModel, nineRouterStatus, catalogModels, nineRouterGroup);
  if (!check.ok || !check.value) return null;
  return check.value;
}

export interface ModelSelectTransition {
  isCustom: boolean;
  selectedModel: string;
  customInput?: string;
  error: string;
  shouldPersist: boolean;
}

export function resolveModelSelectTransition(
  rawSelectValue: string,
  currentSelected: string,
  nineRouterStatus: NineRouterHealthStatus | null | undefined,
  catalogModels: readonly StudioModelEntry[] = [],
  nineRouterGroup?: readonly StudioModelEntry[]
): ModelSelectTransition {
  if (isCustomModelSentinel(rawSelectValue)) {
    const cleanCurrent =
      resolveSubmittedModel(currentSelected, nineRouterStatus, catalogModels, nineRouterGroup) || '';
    return {
      isCustom: true,
      selectedModel: cleanCurrent,
      customInput: cleanCurrent,
      error: '',
      shouldPersist: false
    };
  }
  const trimmed = String(rawSelectValue || '').trim();
  if (!trimmed) {
    return { isCustom: false, selectedModel: '', error: '', shouldPersist: false };
  }
  const check = validateCustomModelSelection(trimmed, nineRouterStatus, catalogModels, nineRouterGroup);
  if (!check.ok) {
    return {
      isCustom: false,
      selectedModel: '',
      error: check.reason || 'Selected model cannot be used for text/LLM synthesis.',
      shouldPersist: false
    };
  }
  return { isCustom: false, selectedModel: check.value, error: '', shouldPersist: true };
}

export function resolveCustomInputTransition(
  rawInput: string,
  nineRouterStatus: NineRouterHealthStatus | null | undefined,
  catalogModels: readonly StudioModelEntry[] = [],
  nineRouterGroup?: readonly StudioModelEntry[],
  options: { closeOnValid?: boolean } = {}
): ModelSelectTransition {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) {
    return {
      isCustom: !options.closeOnValid,
      selectedModel: '',
      error: '',
      shouldPersist: false
    };
  }
  const check = validateCustomModelSelection(trimmed, nineRouterStatus, catalogModels, nineRouterGroup);
  if (!check.ok) {
    return {
      isCustom: true,
      selectedModel: '',
      error: check.reason || 'Enter a valid text/LLM model ID.',
      shouldPersist: false
    };
  }
  return {
    isCustom: !options.closeOnValid,
    selectedModel: check.value,
    error: '',
    shouldPersist: true
  };
}

export interface StorageLike {
  getItem: (key: string) => string | null;
  removeItem: (key: string) => void;
}

export function syncCatalogSelection<T extends StudioModelEntry>(
  payload: {
    models?: readonly T[];
    nine_router?: NineRouterHealthStatus | null;
    groups?: { nine_router?: readonly T[] };
  } | null | undefined,
  options: {
    currentSelected?: string;
    storage?: StorageLike | null;
    storageKey?: string;
  } = {}
): {
  models: T[];
  nineRouterStatus: NineRouterHealthStatus | null;
  nineRouterGroup: readonly T[] | undefined;
  selectedModel: string;
} {
  const nineRouterStatus =
    payload?.nine_router && typeof payload.nine_router === 'object' ? payload.nine_router : null;
  const nineRouterGroup = Array.isArray(payload?.groups?.nine_router)
    ? payload.groups.nine_router
    : undefined;
  const rawModels = Array.isArray(payload?.models) ? payload.models : [];
  const models = filterSelectableTextModels(rawModels, nineRouterStatus, nineRouterGroup);

  const storage = options.storage;
  const storageKey = options.storageKey;
  if (storage && storageKey) {
    const saved = storage.getItem(storageKey);
    if (saved !== null) {
      const restored = resolveRestoredCatalogModel(saved, models, nineRouterStatus, nineRouterGroup);
      if (!restored) {
        try {
          storage.removeItem(storageKey);
        } catch { /* best-effort storage cleanup */ }
      }
      return { models, nineRouterStatus, nineRouterGroup, selectedModel: restored };
    }
  }

  const current = String(options.currentSelected || '');
  const selectedModel =
    resolveSubmittedModel(current, nineRouterStatus, models, nineRouterGroup) || '';
  return { models, nineRouterStatus, nineRouterGroup, selectedModel };
}
