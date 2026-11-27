import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

export type AkatsukiMode = 'blue' | 'red';
export type AkatsukiEnv = 'docker' | 'lxc';

export interface AkatsukiConfig {
  redteam_enabled: boolean;
  mode: AkatsukiMode;
  env: AkatsukiEnv;
  updated_at?: string;
  updated_by?: string;
}

export interface AkatsukiConfigOptions {
  config_path?: string | null;
  configPath?: string | null;
  redteam_enabled?: boolean;
}

export function getAkatsukiConfigPath(customPath: string | null = null): string {
  if (customPath && typeof customPath === 'string') {
    return path.resolve(customPath);
  }
  if (process.env.KONOHA_AKATSUKI_CONFIG) {
    return path.resolve(process.env.KONOHA_AKATSUKI_CONFIG);
  }
  return path.join(os.homedir(), '.konoha', 'akatsuki_config.json');
}

function getDefaultMode(): AkatsukiMode {
  return 'blue';
}

function getDefaultEnv(): AkatsukiEnv {
  return 'docker';
}

function parseAkatsukiConfigObject(parsed: unknown): AkatsukiConfig | null {
  if (typeof parsed !== 'object' || parsed === null) return null;
  const obj = parsed as Record<string, unknown>;
  let mode: AkatsukiMode = getDefaultMode();
  let env: AkatsukiEnv = getDefaultEnv();

  if (obj.mode === 'blue' || obj.mode === 'red') {
    mode = obj.mode;
  } else if (obj.mode === 'lxc' || obj.mode === 'docker') {
    env = obj.mode;
    mode = obj.redteam_enabled ? 'red' : 'blue';
  }

  if (obj.env === 'lxc' || obj.env === 'docker') {
    env = obj.env;
  }

  if (obj.redteam_enabled !== undefined && !obj.mode) {
    mode = obj.redteam_enabled ? 'red' : 'blue';
  }

  return {
    redteam_enabled: mode === 'red',
    mode,
    env,
    updated_at: typeof obj.updated_at === 'string' ? obj.updated_at : undefined,
    updated_by: typeof obj.updated_by === 'string' ? obj.updated_by : undefined
  };
}

export function loadAkatsukiConfig(options: AkatsukiConfigOptions = {}): AkatsukiConfig {
  const configPath = getAkatsukiConfigPath(options.config_path || options.configPath || null);
  try {
    if (fs.existsSync(configPath)) {
      const raw = fs.readFileSync(configPath, 'utf8');
      const parsedConfig = parseAkatsukiConfigObject(JSON.parse(raw));
      if (parsedConfig) return parsedConfig;
    }
  } catch {
    // Fall back to default
  }

  return {
    redteam_enabled: false,
    mode: getDefaultMode(),
    env: getDefaultEnv()
  };
}

export function saveAkatsukiConfig(
  config: Partial<AkatsukiConfig> = {},
  options: AkatsukiConfigOptions = {}
): boolean {
  const configPath = getAkatsukiConfigPath(options.config_path || options.configPath || null);
  try {
    const dir = path.dirname(configPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const mode: AkatsukiMode =
      config.mode === 'blue' || config.mode === 'red' ? config.mode : getDefaultMode();
    const env: AkatsukiEnv =
      config.env === 'lxc' || config.env === 'docker' ? config.env : getDefaultEnv();
    const data: AkatsukiConfig = {
      redteam_enabled: mode === 'red',
      mode,
      env,
      updated_at: config.updated_at || new Date().toISOString(),
      updated_by: config.updated_by || 'cli'
    };
    fs.writeFileSync(configPath, JSON.stringify(data, null, 2), 'utf8');
    return true;
  } catch {
    return false;
  }
}

export function setAkatsukiEnv(
  env: string,
  options: AkatsukiConfigOptions = {}
): AkatsukiConfig {
  const normEnv = String(env || '').trim().toLowerCase();
  if (normEnv !== 'lxc' && normEnv !== 'docker') {
    throw new Error(`Invalid Akatsuki env "${env}". Supported envs: lxc, docker`);
  }
  const current = loadAkatsukiConfig(options);
  current.env = normEnv;
  current.updated_at = new Date().toISOString();
  current.updated_by = 'cli';
  saveAkatsukiConfig(current, options);
  return current;
}

export function setAkatsukiMode(
  mode: string,
  options: AkatsukiConfigOptions = {}
): AkatsukiConfig {
  const normMode = String(mode || '').trim().toLowerCase();
  if (normMode === 'lxc' || normMode === 'docker') {
    return setAkatsukiEnv(normMode, options);
  }
  if (normMode !== 'blue' && normMode !== 'red') {
    throw new Error(`Invalid Akatsuki mode "${mode}". Supported modes: blue, red`);
  }
  const current = loadAkatsukiConfig(options);
  current.mode = normMode;
  current.redteam_enabled = normMode === 'red';
  current.updated_at = new Date().toISOString();
  current.updated_by = 'cli';
  saveAkatsukiConfig(current, options);
  return current;
}

export function getAkatsukiMode(options: AkatsukiConfigOptions = {}): AkatsukiMode | AkatsukiEnv {
  if (process.env.KONOHA_AKATSUKI_MODE) {
    const envVal = process.env.KONOHA_AKATSUKI_MODE.trim().toLowerCase();
    if (envVal === 'blue' || envVal === 'red') return envVal;
    if (envVal === 'lxc' || envVal === 'docker') return envVal;
  }
  const config = loadAkatsukiConfig(options);
  return config.mode || getDefaultMode();
}

export function getAkatsukiEnv(options: AkatsukiConfigOptions = {}): AkatsukiEnv {
  if (process.env.KONOHA_AKATSUKI_ENV) {
    const envVal = process.env.KONOHA_AKATSUKI_ENV.trim().toLowerCase();
    if (envVal === 'lxc' || envVal === 'docker') return envVal;
  }
  if (process.env.KONOHA_AKATSUKI_MODE) {
    const envMode = process.env.KONOHA_AKATSUKI_MODE.trim().toLowerCase();
    if (envMode === 'lxc' || envMode === 'docker') return envMode;
  }
  const config = loadAkatsukiConfig(options);
  return config.env || getDefaultEnv();
}

export function setRedTeamEnabled(
  enabled: boolean,
  options: AkatsukiConfigOptions = {}
): AkatsukiConfig {
  return setAkatsukiMode(enabled ? 'red' : 'blue', options);
}

export function isRedTeamEnabled(options: AkatsukiConfigOptions = {}): boolean {
  if (options.redteam_enabled !== undefined) {
    return Boolean(options.redteam_enabled);
  }

  if (process.env.KONOHA_AKATSUKI_REDTEAM !== undefined) {
    const envVal = String(process.env.KONOHA_AKATSUKI_REDTEAM).trim().toLowerCase();
    return envVal === '1' || envVal === 'true' || envVal === 'enabled' || envVal === 'red';
  }

  if (process.env.KONOHA_AKATSUKI_MODE !== undefined) {
    const envVal = String(process.env.KONOHA_AKATSUKI_MODE).trim().toLowerCase();
    if (envVal === 'red' || envVal === 'lxc' || envVal === 'docker') return true;
    if (envVal === 'blue') return false;
  }

  const config = loadAkatsukiConfig(options);
  return config.mode === 'red';
}
