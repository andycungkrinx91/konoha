#!/usr/bin/env node
// DB isolation: keep test writes out of the production ~/.konoha/konoha.db
require('./helpers/isolate_db.ts');
// Sannin keyword-routing reads agents.delegation_keywords — seed the defaults.
require('./helpers/seed_agents.ts');

'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const readline = require('readline');

const SERVER_PATH = path.join(__dirname, '..', 'dist', 'src', 'server.js');

class McpClient {
  serverPath: string;
  proc: { stdin: { write(s: string): void }; stdout: unknown; kill(): void } | null;
  rl: { on(ev: string, fn: (line: string) => void): void } | null;
  pending: Map<unknown, { resolve: (v: Record<string, unknown>) => void; reject: (e: unknown) => void }>;
  nextId: number;

  constructor(serverPath: string) {
    this.serverPath = serverPath;
    this.proc = null;
    this.rl = null;
    this.pending = new Map();
    this.nextId = 1;
  }

  async start() {
    const proc = spawn(process.execPath, [this.serverPath], {
      stdio: ['pipe', 'pipe', 'inherit']
    });
    this.proc = proc;

    const rl = readline.createInterface({
      input: proc.stdout,
      terminal: false
    });
    this.rl = rl;

    rl.on('line', (line: string) => {
      if (!line.trim()) return;
      try {
        const msg = JSON.parse(line) as Record<string, unknown>;
        if (msg.id !== undefined && this.pending.has(msg.id)) {
          const entry = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (entry) entry.resolve(msg);
        }
      } catch (_) {}
    });

    const initResp = await this.send({
      jsonrpc: '2.0',
      id: 0,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05', clientInfo: { name: 'delegation-chain-test' } }
    });
    if (!initResp.result) {
      throw new Error(`Init failed: ${JSON.stringify(initResp)}`);
    }
  }

  send(msg: Record<string, unknown>): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const id = msg.id !== undefined ? msg.id : this.nextId++;
      msg.id = id;
      this.pending.set(id, { resolve, reject });
      if (!this.proc) throw new Error('MCP client process not started');
      this.proc.stdin.write(JSON.stringify(msg) + '\n');
    });
  }

  async callTool(name: string, args: Record<string, unknown>) {
    const resp = await this.send({
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name, arguments: args }
    }) as { error?: { message?: string }; result: { content: Array<{ text: string }> } };
    if (resp.error) {
      return [{ status: 'transport_error', message: resp.error.message }, true];
    }
    const text = resp.result.content[0].text;
    try {
      return [JSON.parse(text), false];
    } catch (_) {
      return [{ raw: text }, false];
    }
  }

  stop() {
    if (this.proc) {
      this.proc.kill();
    }
  }
}

async function run() {
  const client = new McpClient(SERVER_PATH);
  await client.start();

  try {
    console.log('Running test_delegation_chain tests...');

    // Sannin no prompt returns error
    const td1 = fs.mkdtempSync(path.join(os.tmpdir(), 'chain-test-'));
    try {
      const [resp, err] = await client.callTool('sannin', { task_dir: td1 });
      assert.ok(err || resp.status === 'error');
    } finally {
      fs.rmSync(td1, { recursive: true, force: true });
    }

    // Route jonin frontend
    const td2 = fs.mkdtempSync(path.join(os.tmpdir(), 'chain-test-'));
    try {
      const prompt2 = 'Build a responsive SvelteKit dashboard page with Tailwind CSS';
      const [resp] = await client.callTool('sannin', { prompt: prompt2, task_dir: td2 });
      assert.strictEqual(resp.selected_agent, 'jonin');
    } finally {
      fs.rmSync(td2, { recursive: true, force: true });
    }

    // Route anbu backend
    const td3 = fs.mkdtempSync(path.join(os.tmpdir(), 'chain-test-'));
    try {
      const prompt3 = 'Debug the API endpoint middleware error handling';
      const [resp] = await client.callTool('sannin', { prompt: prompt3, task_dir: td3 });
      assert.strictEqual(resp.selected_agent, 'anbu');
    } finally {
      fs.rmSync(td3, { recursive: true, force: true });
    }

    // Route chunin research
    const td4 = fs.mkdtempSync(path.join(os.tmpdir(), 'chain-test-'));
    try {
      const prompt4 = 'Research the latest web search best practices for evidence synthesis';
      const [resp] = await client.callTool('sannin', { prompt: prompt4, task_dir: td4 });
      assert.strictEqual(resp.selected_agent, 'chunin');
    } finally {
      fs.rmSync(td4, { recursive: true, force: true });
    }

    // Route kage architecture
    const td5 = fs.mkdtempSync(path.join(os.tmpdir(), 'chain-test-'));
    try {
      const prompt5 = 'Architecture trade-offs and scalability risk assessment of the system';
      const [resp] = await client.callTool('sannin', { prompt: prompt5, task_dir: td5 });
      assert.strictEqual(resp.selected_agent, 'kage');
    } finally {
      fs.rmSync(td5, { recursive: true, force: true });
    }

    // 5b. Route akatsuki security
    const td5b = fs.mkdtempSync(path.join(os.tmpdir(), 'chain-test-'));
    try {
      const prompt5b = 'Security audit, vulnerability scan, and penetration test of the auth system';
      const [resp] = await client.callTool('sannin', { prompt: prompt5b, task_dir: td5b });
      assert.strictEqual(resp.selected_agent, 'akatsuki');
    } finally {
      fs.rmSync(td5b, { recursive: true, force: true });
    }

    // Route default kage no keywords
    const td6 = fs.mkdtempSync(path.join(os.tmpdir(), 'chain-test-'));
    try {
      const prompt6 = 'do something complicated with no keywords';
      const [resp] = await client.callTool('sannin', { prompt: prompt6, task_dir: td6 });
      assert.strictEqual(resp.selected_agent, 'kage');
    } finally {
      fs.rmSync(td6, { recursive: true, force: true });
    }

    // Route tokubetsu_jonin docs
    const td7 = fs.mkdtempSync(path.join(os.tmpdir(), 'chain-test-'));
    try {
      const prompt7 = 'Write a PRD and technical documentation for the new feature';
      const [resp] = await client.callTool('sannin', { prompt: prompt7, task_dir: td7 });
      assert.strictEqual(resp.selected_agent, 'tokubetsu_jonin');
    } finally {
      fs.rmSync(td7, { recursive: true, force: true });
    }

    // Route genin explore
    const td8 = fs.mkdtempSync(path.join(os.tmpdir(), 'chain-test-'));
    try {
      const prompt8 = 'explore the codebase trace the auth flow find call graph';
      const [resp] = await client.callTool('sannin', { prompt: prompt8, task_dir: td8 });
      assert.strictEqual(resp.selected_agent, 'genin');
    } finally {
      fs.rmSync(td8, { recursive: true, force: true });
    }

    // Agent requires task / rejects missing task
    const td9 = fs.mkdtempSync(path.join(os.tmpdir(), 'chain-test-'));
    try {
      const [resp, err] = await client.callTool('kage', { task_dir: td9 });
      assert.ok(err || resp.status === 'error');
    } finally {
      fs.rmSync(td9, { recursive: true, force: true });
    }

    // Agent loads persona from db with direct task
    const td10 = fs.mkdtempSync(path.join(os.tmpdir(), 'chain-test-'));
    try {
      const [resp, err] = await client.callTool('kage', { task: 'Analyze database migration.', task_dir: td10 });
      assert.strictEqual(err, false);
      assert.strictEqual(resp.status, 'ready');
      assert.ok(resp.agent.includes('kage'));
      const instructions = resp.instructions || '';
      assert.ok(instructions.includes('Instructions:'));
      assert.ok(instructions.includes('Village Leader'));
      assert.strictEqual(instructions.includes('.cursor/skills'), false);
      assert.strictEqual(instructions.includes('.claude/skills'), false);
    } finally {
      fs.rmSync(td10, { recursive: true, force: true });
    }

    // Anbu loads skills from sqlite with direct task
    const td11 = fs.mkdtempSync(path.join(os.tmpdir(), 'chain-test-'));
    try {
      const [resp, err] = await client.callTool('anbu', { task: 'Implement database migration.', task_dir: td11 });
      assert.strictEqual(err, false);
      assert.strictEqual(resp.status, 'ready');
      const instructions = resp.instructions || '';
      assert.ok(instructions.includes('Available Skills') || instructions.includes('anbu-skill'));
      assert.strictEqual(instructions.includes('.cursor/skills'), false);
      assert.strictEqual(instructions.includes('.claude/skills'), false);
    } finally {
      fs.rmSync(td11, { recursive: true, force: true });
    }

    // Agent returns long enriched instructions
    const td12 = fs.mkdtempSync(path.join(os.tmpdir(), 'chain-test-'));
    try {
      const [resp] = await client.callTool('anbu', { task: 'Fix the login endpoint bug.', task_dir: td12 });
      assert.ok((resp.instructions || '').length > 500);
    } finally {
      fs.rmSync(td12, { recursive: true, force: true });
    }

    // Genin reads from skills db
    const td13 = fs.mkdtempSync(path.join(os.tmpdir(), 'chain-test-'));
    try {
      const [resp, err] = await client.callTool('genin', { task: 'Explore the auth flow codebase.', task_dir: td13 });
      assert.strictEqual(err, false);
      const instructions = resp.instructions || '';
      assert.strictEqual(instructions.includes('.cursor/skills'), false);
      assert.strictEqual(instructions.includes('.claude/skills'), false);
    } finally {
      fs.rmSync(td13, { recursive: true, force: true });
    }

    // Sannin result phase
    const td14 = fs.mkdtempSync(path.join(os.tmpdir(), 'chain-test-'));
    try {
      fs.writeFileSync(path.join(td14, 'status.json'), JSON.stringify({ status: 'completed', phase: 'done', result: 'Task completed successfully' }), 'utf8');
      const [resp] = await client.callTool('sannin', { prompt: 'Build a feature', task_dir: td14 });
      assert.strictEqual(resp.status, 'completed');
      assert.strictEqual(resp.phase, 'done');
    } finally {
      fs.rmSync(td14, { recursive: true, force: true });
    }

    console.log('✓ All delegation chain tests passed cleanly!');
  } finally {
    client.stop();
  }
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
