
const { confirmPrompt } = require('./prompt');

/**
 * Prompt user during upgrade for external service and existing client path migration choices.
 * Keep injectConfigs false by default so upgrade never appends unsolicited new client configs;
 * migrateClientPaths defaults to true to rewrite legacy .konoha/src and .konoha/bin paths in place.
 *
 * @param {string[]} args CLI arguments
 * @param {object} [options]
 * @param {(msg: string, def?: boolean) => Promise<boolean>} [options.probe] Prompt function (defaults to confirmPrompt)
 * @returns {Promise<{ injectConfigs: boolean, migrateClientPaths: boolean, rtk: boolean, aislop: boolean }>}
 */
async function collectUpgradeChoices(
  args: string[] = [],
  { probe }: { probe?: (msg: string, def?: boolean) => Promise<boolean> } = {}
) {
  const autoYes = Boolean(
    (Array.isArray(args) && (args.includes('--yes') || args.includes('-y'))) ||
    (!probe && process.env.CI === 'true')
  );

  if (autoYes) {
    return {
      injectConfigs: false,
      migrateClientPaths: true,
      rtk: true,
      aislop: true
    };
  }

  const promptFn = probe || confirmPrompt;
  const injectConfigs = false;
  const migrateClientPaths = true;
  const rtk = await promptFn(
    'Install RTK (Rust Token Killer) shell filter and rules?',
    true
  );
  const aislop = await promptFn(
    'Enable aislop MCP (npx aislop-mcp) for the quality gate?',
    true
  );
  return {
    injectConfigs: Boolean(injectConfigs),
    migrateClientPaths: Boolean(migrateClientPaths),
    rtk: Boolean(rtk),
    aislop: Boolean(aislop)
  };
}

export { collectUpgradeChoices };
