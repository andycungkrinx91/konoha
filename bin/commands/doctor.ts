
import type { DoctorContext, DoctorResultRow } from '../lib/cli_types.js';

const path = require('path');
const agentManager = require('../../src/agent_manager');
const {
  header,
  log,
  info,
  drawTable,
  drawBox,
  computeTableWidths,
  applyGradient,
  gradientStatusCell,
  drawLogo,
  NINJA_THEME,
  CHIDORI_THEME,
  LEAF_THEME,
  FIRE_THEME
} = require('../lib/format');
const { startSpinner, checkPython } = require('../lib/prompt');
const { SERVER_PATH } = require('../lib/paths');
const { checkAndRepairRuntimeFiles, cleanCyberPack, restoreAnbu } = require('./doctor_runtime');
const { checkAndRepairClientConfigs } = require('./doctor_clients');
const {
  checkDatabaseAndMigrations,
  checkGeminiAndAgentsConfig,
  checkClientCommandsAndConflicts,
  checkPromptHookConfig,
  checkGovernanceAndServices,
  checkVpsPreflight
} = require('./doctor_services');

function cmdDoctorHelp() {
  header('Konoha Doctor Help');
  log(`
  Usage: konoha doctor [options]

  Diagnoses and auto-repairs your Konoha MCP environment, ensuring
  all runtime scripts, configurations, and AI client bridges are healthy.

  Options:
    -h, --help           Show this help message
    -y, --yes            Auto-approve all repair prompts (non-interactive)
    --vps                Run the VPS preflight group (PASS/FAIL per check)
    --clean-cyber-pack   Remove the opt-in cyber pack: DB backup, rows, on-disk copies
    --restore-anbu       Re-copy the ANBU skill and re-sync its templates
                         (never restores the cyber pack)

  Run this command whenever you encounter issues with AI agents or tools.
  `);
}

function checkNodeEnvironment(context: DoctorContext): void {
  const nodeVersion = process.version;
  const majorVersion = parseInt(nodeVersion.slice(1).split('.')[0], 10);
  if (majorVersion < 24) {
    context.markError();
    context.record('Node.js Environment', 'FAILED', `Node.js >= 24 is required, found ${nodeVersion}`);
  } else {
    context.record('Node.js Environment', 'ACTIVE', `${nodeVersion} (${process.execPath})`);
  }
}

function renderDoctorResultsTable(results: DoctorResultRow[]): void {
  const doctorHeaders = ['Requirement / Component', 'Status', 'Diagnostic Details'];
  const doctorRows = results.map((res: DoctorResultRow) => [res.component, res.status, res.details]);
  const doctorWidths = computeTableWidths(doctorHeaders, doctorRows, {
    minWidths: [30, 10, 36],
    maxWidths: [50, 12, 64]
  });

  drawTable(doctorHeaders, doctorWidths, ['left', 'left', 'left'], doctorRows, [], CHIDORI_THEME, {
    columnFormatters: [
      (cell: string) => applyGradient(cell.trimEnd(), NINJA_THEME, 0.9) + cell.slice(cell.trimEnd().length),
      gradientStatusCell,
      (cell: string) => applyGradient(cell, CHIDORI_THEME, 0.72)
    ]
  });
  log('');
}

async function renderDoctorSummary(hasErrors: boolean, repairsDone: number): Promise<void> {
  if (hasErrors) {
    const summaryLines = [
      `${applyGradient('✗ Diagnostic complete with errors.', [[239, 68, 68], [185, 28, 28]])}`,
      `${applyGradient('Please check the warnings and install instructions above.', FIRE_THEME, 0.85)}`,
      `${applyGradient('Repairs successfully performed: ', CHIDORI_THEME, 0.85)}${applyGradient(String(repairsDone), FIRE_THEME)}`
    ];
    drawBox('🩺 Doctor Summary', summaryLines, [[239, 68, 68], [185, 28, 28]]);
    process.exitCode = 1;
    return;
  }

  const summaryLines = [
    `${applyGradient('✓ All diagnostic checks passed successfully!', LEAF_THEME)}`,
    `${applyGradient('Your Konoha environment is fully operational.', LEAF_THEME, 0.9)}`,
    repairsDone > 0
      ? `${applyGradient('Auto-repaired ', CHIDORI_THEME, 0.85)}${applyGradient(String(repairsDone), FIRE_THEME)}${applyGradient(' component(s) successfully.', CHIDORI_THEME, 0.85)}`
      : `${applyGradient('No repairs were required.', CHIDORI_THEME, 0.8)}`
  ];
  drawBox('🩺 Doctor Summary', summaryLines, LEAF_THEME);
  log('');

  if (repairsDone > 0) {
    info('Run "konoha test" for full MCP and regression verification.');
  }
}

async function cmdDoctor(args: string[] = []): Promise<void> {
  if (args && (args.includes('help') || args.includes('--help') || args.includes('-h'))) {
    cmdDoctorHelp();
    return;
  }

  const clientCount = agentManager.SUPPORTED_CLIENTS ? agentManager.SUPPORTED_CLIENTS.length : 8;
  drawLogo();
  header('🩺 Konoha Doctor');
  log(`${applyGradient(`Automated integrity audit and self-repair for ${clientCount} coding clients, the 3D toolchain (Blender, dcc-mcp-blender, Three.js, Manifold-3D), RTK binaries, SQLite databases, and daemon processes.`, CHIDORI_THEME, 0.75)}\n`);

  const globalSpinner = startSpinner('Running environment diagnostics...');
  let repairsDone = 0;
  let hasErrors = false;
  const results: DoctorResultRow[] = [];

  const context = {
    record: (component: string, status: string, details: string) => results.push({ component, status, details }),
    incrementRepairs: () => { repairsDone++; },
    markError: () => { hasErrors = true; }
  };

  checkNodeEnvironment(context);
  if (args.includes('--clean-cyber-pack')) {
    cleanCyberPack(context);
  } else if (args.includes('--restore-anbu')) {
    restoreAnbu(context);
  } else {
    checkAndRepairRuntimeFiles(context);
  }
  await checkDatabaseAndMigrations(context);
  if (args.includes('--vps')) await checkVpsPreflight(context);
  checkGeminiAndAgentsConfig(context);
  checkClientCommandsAndConflicts(context);
  await checkPromptHookConfig(context, globalSpinner);

  const clientRepairOptions = {
    pythonCmd: checkPython() || 'python3',
    serverPath: SERVER_PATH,
    agents: agentManager.loadAgents(),
    projectRoot: path.resolve(process.cwd()),
    deployProject: false,
    silent: true,
    allowHooks: true,
    ruleContent: null
  };

  checkAndRepairClientConfigs(clientRepairOptions, context);
  await checkGovernanceAndServices(context);

  globalSpinner.success('Diagnostic checks complete.');
  renderDoctorResultsTable(results);
  await renderDoctorSummary(hasErrors, repairsDone);
}

export { cmdDoctor, cmdDoctorHelp };
