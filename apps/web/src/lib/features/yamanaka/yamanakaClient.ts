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

export interface CreativeGeneratePayload {
  prompt: string;
  output_type: '2d_image' | '2d_video' | '3d_image' | '3d_video';
  art_style?: string;
  width?: number;
  height?: number;
  fps?: number;
  duration_sec?: number;
}

export interface CreativeGenerateResponse {
  success: boolean;
  job_id: string;
  engine: string;
  output_type: '2d_image' | '2d_video' | '3d_image' | '3d_video';
  art_style: string;
  image_url?: string | null;
  svg_url?: string | null;
  video_url?: string | null;
  script_url?: string | null;
  glb_path?: string | null;
  forma_script_path?: string | null;
  blender_used: boolean;
  warnings?: string[];
  error?: string;
}

export async function generateCreativePureScript(
  payload: CreativeGeneratePayload
): Promise<CreativeGenerateResponse> {
  return apiRequest('/api/v1/yamanaka/creative/generate', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}
