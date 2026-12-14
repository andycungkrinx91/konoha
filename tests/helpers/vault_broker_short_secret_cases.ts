'use strict';

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const crypto: typeof import('node:crypto') = require('node:crypto');
const { rmSyncWithRetry } = require('./fs_cleanup.ts');

export interface ShortSecretCaseConn {
  prepare(sql: string): { run(...params: unknown[]): unknown };
  exec(sql: string): unknown;
  close(): void;
}

export interface ShortSecretCaseDeps {
  createIsolatedVaultDb: (prefix: string) => {
    tmpDir: string;
    dbPath: string;
    conn: ShortSecretCaseConn;
  };
  assertNoSecretsInAudit: (conn: unknown, secrets: readonly string[]) => void;
  kernel: {
    createVaultCredential: (
      conn: ShortSecretCaseConn,
      input: Record<string, unknown>,
      opts: { key: Buffer; dbPath: string }
    ) => unknown;
    rotateVaultCredentialSecret: (
      conn: ShortSecretCaseConn,
      name: string,
      payload: Record<string, unknown>,
      opts: { key: Buffer; dbPath: string }
    ) => unknown;
    buildVaultCredentialAad: (name: string, kind: string, keyVersion: number) => Buffer;
    encryptSecretWithAad: (plain: string, aad: Buffer, opts: { key: Buffer }) => string;
  };
  domainVault: {
    runVaultBroker: (
      conn: ShortSecretCaseConn,
      req: Record<string, unknown>,
      opts: Record<string, unknown>
    ) => Promise<{ ok: boolean; decision: string; error?: string }>;
  };
  primitives: {
    scrubExactSecrets: (text: string, secrets: readonly string[]) => { text: string; hits: number };
  };
}

async function runShortSecretBrokerCases(deps: ShortSecretCaseDeps): Promise<void> {
  const { createIsolatedVaultDb, assertNoSecretsInAudit, kernel, domainVault, primitives } = deps;
  const { tmpDir, dbPath, conn } = createIsolatedVaultDb('konoha-vault-p1-short-');
  const key = crypto.randomBytes(32);
  const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];
  try {
    // Validation rejects <4 char sensitive fields on create across credential kinds (including whitespace-padded and kubeconfig nested fields).
    const invalidCreates: Array<{ name: string; kind: string; payload: Record<string, unknown> }> = [
      { name: 'short-tok', kind: 'token', payload: { token: 'abc' } },
      { name: 'short-tok-pad', kind: 'token', payload: { token: ' a  ' } },
      { name: 'short-api', kind: 'api_key', payload: { apiKey: 'xy' } },
      { name: 'short-sec', kind: 'secret', payload: { value: 'z' } },
      { name: 'short-pw', kind: 'username_password', payload: { username: 'sa', password: 'pw1' } },
      { name: 'short-aksk', kind: 'ak_sk', payload: { accessKeyId: 'AKIAVALID0001', secretAccessKey: '123' } },
      { name: 'short-aksk-sess', kind: 'ak_sk', payload: { accessKeyId: 'AKIAVALID0001', secretAccessKey: 'valid-secret-key', sessionToken: 's1' } },
      { name: 'short-ssh-pass', kind: 'ssh_key', payload: { privateKeyPem: '-----BEGIN OPENSSH PRIVATE KEY-----\nabcdef\n-----END OPENSSH PRIVATE KEY-----', username: 'ops', passphrase: 'ab' } },
      { name: 'short-kc-tok', kind: 'kubeconfig', payload: { kubeconfigYaml: 'apiVersion: v1\nusers:\n- user:\n    token: abc\n' } },
      { name: 'short-kc-pw', kind: 'kubeconfig', payload: { kubeconfigYaml: 'apiVersion: v1\nusers:\n- user:\n    password: "xy"\n' } },
      { name: 'short-kc-key', kind: 'kubeconfig', payload: { kubeconfigYaml: 'apiVersion: v1\nusers:\n- user:\n    client-key-data: k12\n' } },
      { name: 'short-kc-cert', kind: 'kubeconfig', payload: { kubeconfigYaml: "apiVersion: v1\nusers:\n- user:\n    client-certificate-data: 'c1'\n" } }
    ];
    for (const c of invalidCreates) {
      assert.throws(
        () => kernel.createVaultCredential(conn, { name: c.name, kind: c.kind, payload: c.payload }, { key, dbPath }),
        /at least 4 characters/i,
        `createVaultCredential must reject ${c.name}`
      );
    }

    // Valid short non-secret username with >=4 char password succeeds; rotating to <4 char secret fails.
    kernel.createVaultCredential(
      conn,
      { name: 'valid-short-user', kind: 'username_password', payload: { username: 'sa', password: 'pw12' }, approvalMode: 'always_allow', allowedHosts: ['api.example.test'], allowedTools: ['http'] },
      { key, dbPath }
    );
    assert.throws(
      () => kernel.rotateVaultCredentialSecret(conn, 'valid-short-user', { username: 'sa', password: 'pw1' }, { key, dbPath }),
      /at least 4 characters/i
    );

    // Pre-existing short credentials stored directly in SQLite (bypassing validateVaultPayload) must fail closed before injection/spawn.
    const insertLegacyShort = (name: string, kind: string, payload: Record<string, unknown>) => {
      const aad = kernel.buildVaultCredentialAad(name, kind, 1);
      const enc = kernel.encryptSecretWithAad(JSON.stringify(payload), aad, { key });
      const now = new Date().toISOString();
      conn.prepare(`
        INSERT INTO vault_credentials (
          id, name, kind, description, metadata_json, payload_enc, key_version,
          approval_mode, allowed_hosts_json, allowed_tools_json, expires_at, last_used_at, created_at, updated_at
        ) VALUES (?, ?, ?, '', '{}', ?, 1, 'always_allow', '["*"]', '["*"]', NULL, NULL, ?, ?)
      `).run(crypto.randomUUID(), name, kind, enc, now, now);
    };

    insertLegacyShort('legacy-short-tok', 'token', { token: 'q!9' });
    insertLegacyShort('legacy-short-kc-key', 'kubeconfig', {
      kubeconfigYaml: 'apiVersion: v1\nkind: Config\nusers:\n- name: dev\n  user:\n    client-key-data: z_1\n'
    });
    insertLegacyShort('legacy-short-kc-cert', 'kubeconfig', {
      kubeconfigYaml: 'apiVersion: v1\nkind: Config\nusers:\n- name: dev\n  user:\n    client-certificate-data: x$9\n'
    });

    let fetchCalled = false;
    let spawnCalled = false;
    const tokRes = await domainVault.runVaultBroker(
      conn,
      { credentialName: 'legacy-short-tok', tool: 'http', targetHost: 'api.example.test', httpPath: '/echo' },
      {
        keyOpts: { key, dbPath },
        dnsLookup: publicDns,
        fetchImpl: async () => { fetchCalled = true; return new Response('q!9', { status: 200 }); }
      }
    );
    assert.equal(tokRes.ok, false);
    assert.equal(tokRes.decision, 'denied');
    assert.equal(fetchCalled, false, 'Broker must not invoke fetchImpl for <4 char token');
    assert.match(tokRes.error || '', /VAULT_SECRET_TOO_SHORT/);

    for (const kcName of ['legacy-short-kc-key', 'legacy-short-kc-cert']) {
      const kcRes = await domainVault.runVaultBroker(
        conn,
        { credentialName: kcName, tool: 'kubectl', args: ['get', 'pods'] },
        {
          keyOpts: { key, dbPath },
          spawnRunner: async () => { spawnCalled = true; return { exitCode: 0, stdout: '', stderr: '' }; }
        }
      );
      assert.equal(kcRes.ok, false);
      assert.equal(kcRes.decision, 'denied');
      assert.equal(spawnCalled, false, `Broker must not invoke spawnRunner for ${kcName}`);
      assert.match(kcRes.error || '', /VAULT_SECRET_TOO_SHORT/);
    }

    assertNoSecretsInAudit(conn, ['q!9', 'z_1', 'x$9']);

    // Global scrubExactSecrets must NOT corrupt ordinary 1-3 char strings.
    const untouched = primitives.scrubExactSecrets('id=a ok=yes val=q!9', ['a', 'id', 'q!9']);
    assert.equal(untouched.text, 'id=a ok=yes val=q!9');
    assert.equal(untouched.hits, 0);

    // Kubeconfig bypass forms must be rejected on create AND fail closed in runVaultBroker,
    // while valid kubeconfigs with certificate-authority-data and # comments succeed.
    const validKc = [
      'apiVersion: v1',
      'kind: Config',
      '# token: comment-should-be-ignored',
      'clusters:',
      '- name: dev',
      '  cluster:',
      '    certificate-authority-data: Q0EtREFUQQ==',
      'users:',
      '- name: dev # {token: comment-flow}',
      '  user:',
      '    token: valid-bearer-token-999',
      '- token: valid-sibling-token-888',
      '  name: sibling-after-seq-token'
    ].join('\n');
    kernel.createVaultCredential(
      conn,
      { name: 'valid-kc-comments', kind: 'kubeconfig', payload: { kubeconfigYaml: validKc } },
      { key, dbPath }
    );

    const bypassKubeconfigs: Array<{ id: string; yaml: string }> = [
      { id: 'kc-yaml-tag', yaml: 'apiVersion: v1\nusers:\n- user:\n    token: !!str abc\n' },
      { id: 'kc-flow-map', yaml: 'apiVersion: v1\nusers:\n- user: {token: abc}\n' },
      { id: 'kc-quoted-key', yaml: 'apiVersion: v1\nusers:\n- user:\n    "token": abc\n' },
      { id: 'kc-dq-escape', yaml: 'apiVersion: v1\nusers:\n- user:\n    token: "abcd\\"efgh"\n' },
      { id: 'kc-hash-scalar', yaml: 'apiVersion: v1\nusers:\n- user:\n    token: abcd#efgh\n' },
      { id: 'kc-block-scalar', yaml: 'apiVersion: v1\nusers:\n- user:\n    token: |-\n      very-long-token\n' },
      { id: 'kc-flow-multiline', yaml: 'apiVersion: v1\nusers:\n- user: {\n    username: alice, token: ab\n  }\n' },
      { id: 'kc-block-indent-chomp', yaml: 'apiVersion: v1\nusers:\n- user:\n    token: |10-\n          secret-val\n' },
      { id: 'kc-leading-tag-prop', yaml: 'apiVersion: v1\nusers:\n- user:\n    !!str token: ab\n' },
      { id: 'kc-block-trailing-ws', yaml: 'apiVersion: v1\nusers:\n- user:\n    token: |   \n      very-long-token\n' },
      { id: 'kc-block-hash-nospace', yaml: 'apiVersion: v1\nusers:\n- user:\n    token: |#comment\n      very-long-token\n' },
      { id: 'kc-explicit-key', yaml: 'apiVersion: v1\nusers:\n- user:\n    ? token\n    : ab\n' },
      { id: 'kc-split-line-plain', yaml: 'apiVersion: v1\nusers:\n- user:\n    token\n    : ab\n' },
      { id: 'kc-split-line-quoted', yaml: 'apiVersion: v1\nusers:\n- user:\n    "token"\n    : ab\n' },
      { id: 'kc-dq-escaped-key', yaml: 'apiVersion: v1\nusers:\n- user:\n    "to\\x6ben": ab\n' },
      { id: 'kc-flow-split-line', yaml: 'apiVersion: v1\nusers:\n- user: {\n    token\n    : ab\n  }\n' },
      { id: 'kc-multiline-plain', yaml: 'apiVersion: v1\nusers:\n- user:\n    token: abcd\n      efgh\n' }
    ];
    for (const bp of bypassKubeconfigs) {
      assert.throws(
        () => kernel.createVaultCredential(conn, { name: `${bp.id}-create`, kind: 'kubeconfig', payload: { kubeconfigYaml: bp.yaml } }, { key, dbPath }),
        /VAULT_INVALID_INPUT/,
        `createVaultCredential must reject ${bp.id}`
      );
      insertLegacyShort(bp.id, 'kubeconfig', { kubeconfigYaml: bp.yaml });
      let bpSpawned = false;
      const bpRes = await domainVault.runVaultBroker(
        conn,
        { credentialName: bp.id, tool: 'kubectl', args: ['get', 'pods'] },
        {
          keyOpts: { key, dbPath },
          spawnRunner: async () => { bpSpawned = true; return { exitCode: 0, stdout: '', stderr: '' }; }
        }
      );
      assert.equal(bpRes.ok, false, `runVaultBroker must deny ${bp.id}`);
      assert.equal(bpRes.decision, 'denied');
      assert.equal(bpSpawned, false, `spawnRunner must not run for ${bp.id}`);
      assert.match(bpRes.error || '', /VAULT_UNSUPPORTED_KUBECONFIG/);
    }
  } finally {
    conn.close();
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
}

module.exports = { runShortSecretBrokerCases };
