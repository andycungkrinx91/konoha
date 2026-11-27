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
  YamanakaCapabilitiesResponse
} from './yamanakaTypes.ts';

export * from './yamanakaTypes.ts';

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
