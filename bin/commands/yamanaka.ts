'use strict';

import { messageOf } from '../lib/cli_types.js';
import { requireSrcModule } from '../lib/paths.js';

interface YamanakaPresetInfo {
  id: string;
  label: string;
  description: string;
  defaultMode: '2d' | '3d';
  quality_preset: string;
  target_polycount: number;
  texture_resolution: number;
  compute: string;
  archetype: string;
  profile: string;
  enable_pbr: boolean;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
}

interface PresetsHostModule {
  listYamanakaPresets: () => YamanakaPresetInfo[];
  resolveYamanakaPreset: (presetId: unknown, overrides?: Record<string, unknown>) => {
    preset: YamanakaPresetInfo | null;
    mode: '2d' | '3d';
    quality_preset: string;
    target_polycount?: number;
    texture_resolution: number;
    compute: string;
    archetype: string;
    profile: string;
    enable_pbr: boolean;
    width?: number;
    height?: number;
    fps?: number;
    duration_sec?: number;
  };
}

interface YamanakaGraphHostModule {
  normalizeYamanakaGraphInputs: (inputs?: Record<string, unknown>) => Record<string, unknown>;
  runYamanaka3DGraph: (inputs?: Record<string, unknown>) => Promise<Record<string, unknown>>;
}

interface ParsedYamanakaArgs {
  help: boolean;
  listPresets: boolean;
  json: boolean;
  run: boolean;
  preset?: string;
  mode?: string;
  outputType?: string;
  artStyle?: string;
  quality?: string;
  compute?: string;
  polycount?: string;
  resolution?: string;
  prompt: string;
}

const {
  C,
  log,
  info,
  error,
  header,
  drawTable,
  computeTableWidths,
  chidoriTransition
} = require('../lib/format');

const presetsMod = requireSrcModule<PresetsHostModule>('workflow/yamanaka/presets');

function cmdYamanakaHelp(): void {
  log(`
${C.cyan}konoha yamanaka${C.reset} — Yamanaka 2D Anime & 3D Asset Studio Presets and Generator

${C.bold}USAGE${C.reset}
  konoha yamanaka "<prompt>" [--preset <name>] [--mode 2d|3d] [options]
  konoha yamanaka --list-presets [--json]

${C.bold}PRESETS${C.reset}
  product_shot    Studio product showcase with calibrated PBR materials (3d)
  character       Articulated character sculpt or anime rig (3d)
  room            Interior architecture scene with warm bounce lighting (3d)
  logo_3d         Beveled emblem or typographic 3D mark (3d)
  cinematic       Widescreen 1080p anime motion storyboard reel (2d)

${C.bold}OPTIONS${C.reset}
  --preset <name>       Preset id (product_shot, character, room, logo_3d, cinematic)
  --mode <2d|3d>        Target rendering mode override
  --output-type <type>  Pure-script target (2d_image, 2d_video, 3d_image, 3d_video)
  --style <name>        Art direction (makoto_shinkai, ghibli_painterly, cyberpunk_noir, ukiyo_e_ink, dark_fantasy_cel, synthwave_vector, surrealist_dreamscape)
  --quality <level>     Quality level override (low, normal, high, ultra)
  --compute <mode>      Compute device preference (auto, cpu, gpu)
  --polycount <n>       Target mesh triangle count override
  --resolution <n>      Texture resolution override (256..4096)
  --run, --execute      Invoke the live generation graph immediately
  --list-presets        List all available 2D/3D presets
  --json                Emit machine-readable JSON output
`);
}

function parseYamanakaArgs(args: string[] = []): ParsedYamanakaArgs {
  const result: ParsedYamanakaArgs = {
    help: false,
    listPresets: false,
    json: false,
    run: false,
    prompt: ''
  };
  const promptParts: string[] = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === 'help' || arg === '--help' || arg === '-h') {
      result.help = true;
    } else if (arg === '--list-presets' || arg === 'list-presets' || arg === 'presets') {
      result.listPresets = true;
    } else if (arg === '--json') {
      result.json = true;
    } else if (arg === '--run' || arg === '--execute') {
      result.run = true;
    } else if ((arg === '--preset' || arg === '-p') && args[i + 1]) {
      result.preset = args[++i];
    } else if (arg.startsWith('--preset=')) {
      result.preset = arg.slice('--preset='.length);
    } else if ((arg === '--mode' || arg === '-m') && args[i + 1]) {
      result.mode = args[++i];
    } else if (arg.startsWith('--mode=')) {
      result.mode = arg.slice('--mode='.length);
    } else if (arg === '--output-type' && args[i + 1]) {
      result.outputType = args[++i];
    } else if (arg.startsWith('--output-type=')) {
      result.outputType = arg.slice('--output-type='.length);
    } else if (arg === '--style' && args[i + 1]) {
      result.artStyle = args[++i];
    } else if (arg.startsWith('--style=')) {
      result.artStyle = arg.slice('--style='.length);
    } else if (arg === '--quality' && args[i + 1]) {
      result.quality = args[++i];
    } else if (arg.startsWith('--quality=')) {
      result.quality = arg.slice('--quality='.length);
    } else if (arg === '--compute' && args[i + 1]) {
      result.compute = args[++i];
    } else if (arg.startsWith('--compute=')) {
      result.compute = arg.slice('--compute='.length);
    } else if (arg === '--polycount' && args[i + 1]) {
      result.polycount = args[++i];
    } else if (arg.startsWith('--polycount=')) {
      result.polycount = arg.slice('--polycount='.length);
    } else if (arg === '--resolution' && args[i + 1]) {
      result.resolution = args[++i];
    } else if (arg.startsWith('--resolution=')) {
      result.resolution = arg.slice('--resolution='.length);
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      promptParts.push(arg);
    }
  }

  result.prompt = promptParts.join(' ').trim();
  return result;
}

function renderPresetList(asJson: boolean): void {
  const presets = presetsMod.listYamanakaPresets();
  if (asJson) {
    process.stdout.write(`${JSON.stringify({ presets }, null, 2)}\n`);
    return;
  }
  header('Yamanaka 2D/3D Studio Presets');
  const headers = ['Preset', 'Mode', 'Quality', 'Polycount', 'Description'];
  const rows = presets.map((p) => [
    p.id,
    p.defaultMode,
    p.quality_preset,
    String(p.target_polycount),
    p.description
  ]);
  const widths = computeTableWidths(headers, rows, { minWidths: [14, 6, 9, 10, 28] });
  drawTable(headers, widths, ['left', 'left', 'left', 'right', 'left'], rows);
  log('');
}

async function cmdYamanaka(args: string[] = []): Promise<void> {
  if (!args.includes('--json')) await chidoriTransition('yamanaka');
  let parsed: ParsedYamanakaArgs;
  try {
    parsed = parseYamanakaArgs(args);
  } catch (err) {
    error(messageOf(err));
    process.exitCode = 1;
    return;
  }

  if (parsed.help) {
    cmdYamanakaHelp();
    return;
  }
  if (parsed.listPresets) {
    renderPresetList(parsed.json);
    return;
  }
  if (!parsed.prompt) {
    cmdYamanakaHelp();
    info('Provide a generation prompt or --list-presets.');
    process.exitCode = 1;
    return;
  }

  try {
    const resolved = presetsMod.resolveYamanakaPreset(parsed.preset, {
      mode: parsed.mode,
      quality_preset: parsed.quality,
      compute: parsed.compute,
      target_polycount: parsed.polycount,
      texture_resolution: parsed.resolution
    });
    const graphMod = requireSrcModule<YamanakaGraphHostModule>('workflow/yamanaka/graph');
    const graphInputs = graphMod.normalizeYamanakaGraphInputs({
      prompt: parsed.prompt,
      preset: parsed.preset,
      mode: resolved.mode,
      quality_preset: resolved.quality_preset,
      target_polycount: resolved.target_polycount,
      texture_resolution: resolved.texture_resolution,
      compute: resolved.compute,
      archetype: resolved.archetype,
      profile: resolved.profile,
      enable_pbr: resolved.enable_pbr
    });

    if (parsed.run) {
      const workflowsMod = requireSrcModule<{
        dispatchYamanakaCreativeWorkflow: (opts: Record<string, unknown>) => Promise<Record<string, unknown>>;
      }>('workflow/yamanaka/workflows');
      const result = await workflowsMod.dispatchYamanakaCreativeWorkflow({
        ...graphInputs,
        prompt: parsed.prompt,
        mode: resolved.mode,
        output_type: parsed.outputType,
        art_style: parsed.artStyle,
        preset: parsed.preset
      });
      if (parsed.json) {
        process.stdout.write(`${JSON.stringify({ ok: Boolean(result.success), preset: resolved.preset?.id ?? null, mode: resolved.mode, result }, null, 2)}\n`);
        return;
      }
      header('Yamanaka Pure-Script Creative Generation Complete');
      log(`  Preset: ${resolved.preset?.id ?? 'none'}  Type: ${String(result.output_type ?? resolved.mode)}  Style: ${String(result.art_style ?? 'auto')}`);
      if (result.image_path) log(`  Image:  ${String(result.image_path)}`);
      if (result.svg_path) log(`  SVG:    ${String(result.svg_path)}`);
      if (result.video_path) log(`  Video:  ${String(result.video_path)}`);
      if (result.glb_path) log(`  3D GLB: ${String(result.glb_path)}`);
      log('');
      return;
    }

    const planSummary = {
      ok: true,
      status: 'configured',
      prompt: parsed.prompt,
      preset: resolved.preset ? resolved.preset.id : null,
      mode: resolved.mode,
      config: {
        quality_preset: graphInputs.qualityPreset,
        target_polycount: graphInputs.targetPolycount,
        texture_resolution: graphInputs.textureResolution,
        compute: graphInputs.requestedComputeMode,
        archetype: graphInputs.domainArchetype,
        profile: graphInputs.profile,
        enable_pbr: graphInputs.enablePbr,
        width: resolved.width ?? 1280,
        height: resolved.height ?? 720,
        fps: resolved.fps ?? 24
      }
    };

    if (parsed.json) {
      process.stdout.write(`${JSON.stringify(planSummary, null, 2)}\n`);
      return;
    }

    header('Yamanaka Generation Configuration');
    log(`  Prompt:      ${parsed.prompt}`);
    log(`  Preset:      ${planSummary.preset || 'default'}`);
    log(`  Mode:        ${planSummary.mode}`);
    log(`  Quality:     ${String(planSummary.config.quality_preset)} (${String(planSummary.config.target_polycount)} polys, ${String(planSummary.config.texture_resolution)}px)`);
    log(`  Archetype:   ${String(planSummary.config.archetype)} | Profile: ${String(planSummary.config.profile)}`);
    log(`  Compute:     ${String(planSummary.config.compute)}`);
    log('');
  } catch (err) {
    error(`Yamanaka preset/config failed: ${messageOf(err)}`);
    process.exitCode = 1;
  }
}

export { cmdYamanaka, cmdYamanakaHelp, parseYamanakaArgs };
