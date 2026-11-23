/**
 * src/config_access.ts — layout-tolerant access to bin/lib/config_defaults.js.
 *
 * Top-level src/*.js are mirrored FLAT into ~/.konoha/, where `../bin/lib/...`
 * escapes to ~/bin/lib/... and does not exist. Nested src files see a real
 * ../bin. Resolve both, same candidate list canonical_agents.js already uses.
 *
 * A mirror without bin/lib is a broken install, not a degraded mode: throwing
 * here surfaces it at startup instead of silently running on wrong tunables.
 */

const BIN_LIB_PREFIXES = ['../bin/lib/', './bin/lib/', '../../bin/lib/'] as const;

export interface ApplyConfigEnvOptions {
  decrypt?: (value: string) => string;
  [key: string]: unknown;
}

interface ConfigDefaultsModule {
  CONFIG_DEFAULTS: Record<string, unknown>;
  DEFAULT_KEYS: readonly string[];
  SECRET_KEYS: readonly string[];
  ENV_ALIASES: Record<string, unknown>;
  ALLOWED_KEYS: readonly string[];
  getConfigValue: (key: string, fallback?: unknown) => unknown;
  getConfig: (options?: Record<string, unknown>) => Record<string, unknown>;
  readUserConfig: (options?: Record<string, unknown>) => Record<string, unknown>;
  applyConfigEnv: (options?: ApplyConfigEnvOptions) => unknown;
  isEncryptedValue: (value: string) => boolean;
}

interface CryptoVaultModule {
  decryptSecret: (ciphertext: string) => string;
}

/**
 * Load a module from `bin/lib/` across dev (`src/`), flat mirror (`~/.konoha/`),
 * and nested (`src/<sub/>`) execution layouts.
 */
export function loadBinLib<T = Record<string, unknown>>(moduleName: unknown): T {
  const cleanName = String(moduleName || '').replace(/^\/+/, '');
  const tried: string[] = [];
  for (const prefix of BIN_LIB_PREFIXES) {
    const candidate = `${prefix}${cleanName}`;
    tried.push(candidate);
    try {
      return require(candidate) as T;
    } catch { /* candidate unavailable in this layout */ }
  }
  throw new Error(
    `bin/lib/${cleanName} is unreachable (tried ${tried.join(', ')}); ` +
    'the install is incomplete — re-run `konoha upgrade` or reinstall.'
  );
}

const configDefaults = loadBinLib<ConfigDefaultsModule>('config_defaults');

function _loadCryptoVault(): CryptoVaultModule {
  const candidates = ['./crypto_vault', '../src/crypto_vault'];
  let lastErr: unknown = null;
  for (const candidate of candidates) {
    try {
      return require(candidate) as CryptoVaultModule;
    } catch (err) {
      lastErr = err;
      const code = (err as { code?: string } | null)?.code;
      const msg = (err as { message?: string } | null)?.message || '';
      if (code !== 'MODULE_NOT_FOUND' || !msg.includes(candidate)) throw err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('crypto_vault unavailable');
}

/**
 * `applyConfigEnv` for server processes: decrypts `enc:v1:` values through the
 * local vault so a `konoha config set openai_api_key` reaches code that reads
 * `process.env.OPENAI_API_KEY` directly. The vault require stays lazy — it
 * reaches `./db`, which requires this module's caller chain.
 */
export function applyConfigEnv(options: ApplyConfigEnvOptions = {}): unknown {
  let decrypt = options.decrypt;
  if (!decrypt) {
    try {
      decrypt = _loadCryptoVault().decryptSecret;
    } catch (err) {
      // Vault unavailable: encrypted values stay unseeded rather than failing
      // process startup. Surfaced so the cause is not silent.
      const msg = err instanceof Error ? err.message : String(err);
      process.emitWarning(`konoha: config secrets not seeded (${msg})`, 'KonohaConfigWarning');
    }
  }
  return configDefaults.applyConfigEnv({ ...options, decrypt });
}

/**
 * `getConfigValue` that transparently decrypts `enc:v1:` values, so a secret set
 * through `konoha config set` is usable without every caller knowing about the
 * vault. Non-encrypted values pass straight through.
 */
export function getConfigValue(key: string, fallback: unknown = undefined): unknown {
  const value = configDefaults.getConfigValue(key, fallback);
  if (typeof value !== 'string' || !configDefaults.isEncryptedValue(value)) return value;
  let decrypted: unknown;
  try {
    decrypted = _loadCryptoVault().decryptSecret(value);
  } catch (err) {
    // A ciphertext we cannot decrypt is a real fault; surface it, then use the
    // caller's declared fallback.
    const msg = err instanceof Error ? err.message : String(err);
    process.emitWarning(`konoha: cannot decrypt config key "${key}" (${msg})`, 'KonohaConfigWarning');
    decrypted = fallback;
  }
  return decrypted;
}

export const CONFIG_DEFAULTS = configDefaults.CONFIG_DEFAULTS;
export const DEFAULT_KEYS = configDefaults.DEFAULT_KEYS;
export const SECRET_KEYS = configDefaults.SECRET_KEYS;
export const ENV_ALIASES = configDefaults.ENV_ALIASES;
export const ALLOWED_KEYS = configDefaults.ALLOWED_KEYS;
export const getConfig = configDefaults.getConfig;
export const readUserConfig = configDefaults.readUserConfig;
export const isEncryptedValue = configDefaults.isEncryptedValue;
