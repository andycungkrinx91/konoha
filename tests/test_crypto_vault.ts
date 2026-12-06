/**
 * Test Suite: Konoha Crypto Vault & At-Rest Encryption
 * Verifies AES-256-GCM authenticated encryption for sensitive secrets at rest.
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Isolate test database
const tmpDir = path.join(os.tmpdir(), `konoha-crypto-test-${Date.now()}`);
fs.mkdirSync(tmpDir, { recursive: true });
const testDbPath = path.join(tmpDir, 'test.db');
process.env.KONOHA_DB_PATH = testDbPath;

const db = require('../dist/src/db');
db.setupSchema(db.getConnection());

const vault = require('@konoha/kernel');
const tgConfig = require('../dist/src/telegram/config');

async function runTests() {
  console.log('Running test_crypto_vault.js...');

  // Encryption format and roundtrip
  const testPlain = '123456789:AAExampleSecretTokenForTestingOnly_999';
  const cipher1 = vault.encryptSecret(testPlain);
  assert.ok(vault.isEncrypted(cipher1), 'Ciphertext must be recognized as encrypted');
  assert.ok(cipher1.startsWith('enc:v2:'), 'New ciphertext must use the v2 envelope');
  assert.strictEqual(vault.isLegacyV1(cipher1), false, 'v2 payloads are not legacy');

  const parts = cipher1.split(':');
  assert.strictEqual(parts.length, 6, 'Envelope format must be enc:v2:<salt>:<iv>:<tag>:<ciphertext>');
  assert.strictEqual(parts[2].length, 32, 'Salt must be 16 random bytes (32 hex characters)');
  assert.strictEqual(parts[3].length, 24, 'IV must be 12 bytes (24 hex characters)');
  assert.strictEqual(parts[4].length, 32, 'Tag must be 16 bytes (32 hex characters)');
  assert.ok(parts[5].length > 0, 'Ciphertext must not be empty');

  const secondParts = vault.encryptSecret(testPlain).split(':');
  assert.notStrictEqual(secondParts[2], parts[2], 'Each secret must carry its own random salt');

  const decrypted1 = vault.decryptSecret(cipher1);
  assert.strictEqual(decrypted1, testPlain, 'Decrypted secret must match original plaintext');

  // Legacy v1 payloads still decrypt, and re-encryption migrates them to v2.
  const crypto = require('node:crypto');
  const legacyV1Plain = 'legacy-v1-secret-value';
  const legacyIv = crypto.randomBytes(12);
  const legacyCipher = crypto.createCipheriv('aes-256-gcm', vault.getVaultKey(), legacyIv);
  const legacyBody = Buffer.concat([legacyCipher.update(legacyV1Plain, 'utf8'), legacyCipher.final()]);
  const legacyEnvelope = `enc:v1:${legacyIv.toString('hex')}:${legacyCipher.getAuthTag().toString('hex')}:${legacyBody.toString('hex')}`;
  assert.ok(vault.isLegacyV1(legacyEnvelope), 'v1 envelope must be recognized as legacy');
  assert.strictEqual(vault.decryptSecret(legacyEnvelope), legacyV1Plain, 'v1 payloads must still decrypt');
  assert.ok(vault.encryptSecret(legacyEnvelope).startsWith('enc:v2:'), 're-encrypting a v1 secret must migrate it to v2');

  // Semantic security (different IV on each encryption)
  const cipher2 = vault.encryptSecret(testPlain);
  assert.notStrictEqual(cipher1, cipher2, 'Subsequent encryptions of same text must have unique random IVs');
  assert.strictEqual(vault.decryptSecret(cipher2), testPlain, 'Both ciphertexts must decrypt to same plaintext');

  // Idempotency (prevent double encryption)
  const doubleEnc = vault.encryptSecret(cipher1);
  assert.strictEqual(doubleEnc, cipher1, 'Encrypting an already encrypted payload must return it as-is');

  // Backward compatibility with plaintext
  const legacyPlain = 'legacy_plaintext_api_token';
  assert.strictEqual(vault.decryptSecret(legacyPlain), legacyPlain, 'Plaintext without enc:v1: must pass through');

  // Tamper resistance (GCM auth-tag check). parts[4] is the tag, and the tag is
  // uniformly random, so forcing a byte to '00' is a no-op 1 time in 256 — flip
  // the bit instead so the tamper always changes the envelope.
  const tagByte = parseInt(parts[4].slice(0, 2), 16);
  const tamperedParts = [...parts];
  tamperedParts[4] = (tagByte ^ 0xff).toString(16).padStart(2, '0') + tamperedParts[4].slice(2);
  const tampered = tamperedParts.join(':');
  assert.notStrictEqual(tampered, cipher1, 'tampered envelope must differ from the original');
  assert.throws(
    () => vault.decryptSecret(tampered),
    /Crypto vault key unavailable or corrupted/i,
    'Tampered ciphertext must fail authentication and throw explicitly'
  );

  // Null and empty handling
  assert.strictEqual(vault.encryptSecret(''), '', 'Empty string encryption must be empty string');
  assert.strictEqual(vault.encryptSecret(null), '', 'Null encryption must be empty string');
  assert.strictEqual(vault.decryptSecret(''), '', 'Empty string decryption must be empty string');
  assert.strictEqual(vault.decryptSecret(null), '', 'Null decryption must be empty string');

  // Masking helper
  const masked = vault.maskSecret(cipher1, 10);
  assert.strictEqual(masked, '123456789:...', 'Secret must be unmasked then truncated for display');
  assert.strictEqual(vault.maskSecret(''), '', 'Empty secret masking must return empty');

  // Telegram Bot Token At-Rest SQLite Encryption
  const rawBotToken = '987654321:AAFakeBotFatherGeneratedToken_XYZ';
  const rawSecret = 'webhook_auth_secret_token_123';
  tgConfig.saveTelegramConfig({
    bot_token: rawBotToken,
    webhook_secret: rawSecret,
    chat_id: '123456789',
    mode: 'two_way',
    enabled: true
  });

  const rawTgRow = db.getConnection().prepare('SELECT bot_token, webhook_secret FROM telegram_config WHERE id = 1').get();
  assert.ok(rawTgRow.bot_token.startsWith('enc:v2:'), 'Telegram bot_token in SQLite must be encrypted at rest');
  assert.ok(!rawTgRow.bot_token.includes(rawBotToken), 'Raw SQLite bot_token must NEVER contain plaintext');
  assert.ok(rawTgRow.webhook_secret.startsWith('enc:v2:'), 'Telegram webhook_secret in SQLite must be encrypted at rest');
  assert.ok(!rawTgRow.webhook_secret.includes(rawSecret), 'Raw SQLite webhook_secret must NEVER contain plaintext');

  const loadedTg = tgConfig.getTelegramConfig();
  assert.strictEqual(loadedTg.bot_token, rawBotToken, 'Telegram bot_token must be transparently decrypted on read');
  assert.strictEqual(loadedTg.webhook_secret, rawSecret, 'Telegram webhook_secret must be transparently decrypted on read');

  // Cleanup test database
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch (_) {}

  console.log('✓ All Crypto Vault & At-Rest Encryption tests passed cleanly.');
}

runTests().catch(err => {
  console.error('Test failed:', err);
  process.exit(1);
});
