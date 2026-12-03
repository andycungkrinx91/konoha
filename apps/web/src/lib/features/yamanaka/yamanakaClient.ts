/**
 * Authenticated HTTP API client for Yamanaka Creative Studio.
 */
import { apiRequest } from '#lib/shared/api/index.ts';
import type {
  AnimeGeneratePayload,
  AnimeGenerateResponse,
  AnimeRenderJobSummary,
  StoryboardGeneratePayload,
  StoryboardGenerateResponse,
  Yamanaka2DModelsResponse,
  YamanakaCapabilitiesResponse,
  YamanakaPresetsResponse,
  YamanakaSourceUploadResponse
} from './yamanakaTypes.ts';

export * from './yamanakaTypes.ts';

export async function fetchYamanakaPresets(): Promise<YamanakaPresetsResponse> {
  return apiRequest('/api/v1/yamanaka/presets');
}

export async function fetchYamanaka2DModels(): Promise<Yamanaka2DModelsResponse> {
  return apiRequest('/api/v1/yamanaka/models');
}

export async function uploadYamanakaSourceImages(
  images: Array<{ filename: string; data_base64: string }>
): Promise<YamanakaSourceUploadResponse> {
  return apiRequest('/api/v1/yamanaka/source-images', {
    method: 'POST',
    body: JSON.stringify({ images })
  });
}

export async function fetchYamanakaCapabilities(): Promise<YamanakaCapabilitiesResponse> {
  return apiRequest('/api/v1/yamanaka/capabilities');
}

export async function generateStoryboard(
  payload: StoryboardGeneratePayload
): Promise<StoryboardGenerateResponse> {
  return apiRequest('/api/v1/yamanaka/storyboard/generate', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function startAnimeRenderJob(
  payload: AnimeGeneratePayload
): Promise<AnimeGenerateResponse> {
  return apiRequest('/api/v1/yamanaka/anime/generate', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function listAnimeRenderJobs(): Promise<{ success: boolean; jobs: AnimeRenderJobSummary[] }> {
  return apiRequest('/api/v1/yamanaka/anime/jobs');
}
