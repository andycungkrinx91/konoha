"use strict";

/**
 * bin/commands/mode.js — Canonical YOLO/HITL execution-mode switch.
 *
 * Display names: HITL (human gates authoritative) vs YOLO (gates still pause
 * authoritatively, fail closed; mode only records operator intent).
 * Storage stays hitl_mode enabled/disabled per project in sdlc.db.
 */

const path = require("path");
const { DB_PATH } = require("../lib/paths");
import { requireSrcModule } from "../lib/paths.js";
const { C, log, error, success, info } = require("../lib/format");

// These live in `src/`, which compiles to a different root than `bin/`; the
// resolver maps both layouts. Contracts are local because tsconfig.bin cannot
// include `src/` without breaking rootDir.
interface SdlcConfigModule {
  getProjectSdlcConfig: (projectPath: string, dbPath?: string) => { hitl_mode?: string };
  setProjectSdlcConfig: (
    projectPath: string,
    config: { hitl_mode: string },
    dbPath?: string
  ) => { hitl_mode?: string };
}
interface GateStatusModule {
  toDisplayStatus: (status: unknown) => string;
}

const sdlcManager = requireSrcModule<SdlcConfigModule>("workflow/kage-reviewer/sdlc_manager");
const { toDisplayStatus } = requireSrcModule<GateStatusModule>("mcp/gate_status");

type ModeArg = { hitl_mode: string; display: string } | { invalid: unknown };

function cmdModeHelp(): void {
  log(`
${C.cyan}konoha mode${C.reset} — Switch HITL gate mode vs YOLO intent per project workspace

${C.bold}USAGE${C.reset}
  konoha mode [hitl|safe|yolo|autonomous] [--project <path>] [--json]

${C.bold}MODES${C.reset}
  ${C.cyan}hitl${C.reset} (or safe)       🛡️ Human gates authoritative: Gate 1 plan approval + Gate 2 sign-off pause everywhere.
  ${C.cyan}yolo${C.reset} (or autonomous) ⚡ Operator intent recorded, but Gate 1/2 still pause authoritatively and fail closed.

${C.bold}EXAMPLES${C.reset}
  konoha mode
  konoha mode yolo
  konoha mode hitl --project .
  konoha mode yolo --json
`);
}

function resolveTargetPath(args: string[]): string {
  const idx = args.findIndex((a: string) => a === "--project" || a === "-p");
  if (idx !== -1 && args[idx + 1]) return path.resolve(args[idx + 1]);
  const positional = args.find((a: string) => !a.startsWith("-") && !["hitl", "safe", "yolo", "autonomous"].includes(String(a).toLowerCase()));
  return path.resolve(positional || process.cwd());
}

function normalizeModeArg(raw: unknown): ModeArg | null {
  if (!raw) return null;
  const v = String(raw).toLowerCase();
  if (v === "hitl" || v === "safe" || v === "enabled") return { hitl_mode: "enabled", display: "HITL" };
  if (v === "yolo" || v === "autonomous" || v === "disabled") return { hitl_mode: "disabled", display: "YOLO" };
  return { invalid: raw };
}

function describeMode(hitlMode: unknown): string {
  return hitlMode === "disabled" ? "YOLO" : "HITL";
}

async function cmdMode(cmdArgs: string[] = []): Promise<Record<string, unknown> | null> {
  const args = Array.isArray(cmdArgs) ? [...cmdArgs] : [];
  if (args.includes("--help") || args.includes("-h")) {
    cmdModeHelp();
    return null;
  }
  const jsonOut = args.includes("--json");
  const modeArg = args.find((a: string) => !a.startsWith("-") && ["hitl", "safe", "yolo", "autonomous", "enabled", "disabled"].includes(String(a).toLowerCase()));
  const targetPath = resolveTargetPath(args);

  const norm = normalizeModeArg(modeArg);
  if (norm && "invalid" in norm) {
    error(`Invalid mode "${String(norm.invalid)}". Use "konoha mode hitl" or "konoha mode yolo".`);
    process.exitCode = 1;
    return null;
  }

  try {
    let cfg: { hitl_mode?: string };
    if (norm && norm.hitl_mode) {
      cfg = sdlcManager.setProjectSdlcConfig(targetPath, { hitl_mode: norm.hitl_mode }, DB_PATH);
    } else {
      cfg = sdlcManager.getProjectSdlcConfig(targetPath, DB_PATH);
    }
    const modeLabel = describeMode(cfg.hitl_mode);
    const payload = {
      project_path: targetPath,
      mode: modeLabel.toLowerCase() === "yolo" ? "yolo" : "hitl",
      hitl_mode: cfg.hitl_mode,
      display: modeLabel,
      gates: ["Pending Gate 1", "Pending Gate 2", "Processing", "Remediate", "Approved", "Completed"].map((s: string) => toDisplayStatus(s)),
      invariant: "Gate 1 and Gate 2 pause authoritatively and fail closed in every mode."
    };
    if (jsonOut) {
      process.stdout.write(JSON.stringify(payload, null, 2) + "\n");
      return payload;
    }
    if (norm && norm.hitl_mode) {
      success(`Execution mode set to "${modeLabel}" (${cfg.hitl_mode}) for ${targetPath}.`);
    } else {
      log(`  ${C.bold}Execution Mode:${C.reset}  ${C.cyan}${modeLabel}${C.reset} ${C.dim}(hitl_mode=${cfg.hitl_mode})${C.reset}`);
    }
    info("Gate 1 and Gate 2 stay authoritative in every mode: Approve/Reject required, fail closed.");
    return payload;
  } catch (e) {
    const _msg = e instanceof Error ? e.message : String(e);
    error(`Failed to switch mode: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
    return null;
  }
}

export { cmdMode, cmdModeHelp, normalizeModeArg, describeMode };
