#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const db = require('../dist/src/db');
const server = require('../dist/src/server');
const personaMemory = require('@konoha/domain').personaMemory;

async function testStructuredDelegation() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-struct-del-'));
  const dbPath = path.join(tmpDir, 'test_skills.db');
  const prevDbPath = db.DB_PATH;
  const prevServerDb = server.DB_PATH;
  const prevPersonaDb = personaMemory.DB_PATH;

  try {
    db.DB_PATH = dbPath;
    server.DB_PATH = dbPath;
    personaMemory.DB_PATH = dbPath;

    const conn = db.getConnection(dbPath);
    conn.prepare(`
      CREATE TABLE IF NOT EXISTS agents (
        name TEXT PRIMARY KEY,
        title TEXT,
        purpose TEXT,
        skills TEXT,
        constraints_text TEXT,
        instructions TEXT,
        model_tier TEXT
      )
    `).run();

    conn.prepare(`
      INSERT OR REPLACE INTO agents (name, title, purpose, skills, constraints_text, instructions, model_tier)
      VALUES ('jonin', 'Jonin UI Master', 'Frontend implementation', '[]', 'Light mode only', 'Build clean UI', 'Pro')
    `).run();

    conn.prepare(`
      INSERT OR REPLACE INTO agents (name, title, purpose, skills, constraints_text, instructions, model_tier)
      VALUES ('anbu', 'Anbu Backend & DevOps', 'Backend & DevOps', '[]', 'Zero CVEs', 'Write secure APIs', 'Pro')
    `).run();

    conn.close();

    // Direct structured delegation jonin
    const projectDir1 = path.join(tmpDir, 'test_project_1');
    fs.mkdirSync(projectDir1, { recursive: true });
    fs.writeFileSync(path.join(projectDir1, 'package.json'), JSON.stringify({
      name: 'konoha-showroom',
      dependencies: { next: '16.0.0', tailwindcss: '^4.0.0' }
    }, null, 2));

    const resJoninStr = server.runMcpAgent('jonin', 'Build a responsive showroom header with Geist typography', 'File path: src/components/Header.tsx', 'Must use Tailwind v4 and light mode', null, { design_variance: 9, motion_intensity: 8, visual_density: 6 }, projectDir1);
    const resJonin = JSON.parse(resJoninStr);
    assert.strictEqual(resJonin.status, 'ready');
    assert.strictEqual(resJonin.agent, 'jonin');
    assert.ok(resJonin.instructions.includes('Build a responsive showroom header'));
    assert.ok(resJonin.instructions.includes('Geist typography'));
    assert.ok(resJonin.instructions.includes('Persistent Project Context'));
    assert.ok(resJonin.instructions.includes('Taste-Skill Design Engine'));
    assert.ok(resJonin.instructions.includes('DESIGN_VARIANCE=9/10'));

    // Direct structured delegation anbu
    const projectDir2 = path.join(tmpDir, 'test_project_2');
    fs.mkdirSync(projectDir2, { recursive: true });
    fs.writeFileSync(path.join(projectDir2, 'package.json'), JSON.stringify({
      name: 'konoha-showroom-2',
      dependencies: { express: '4.18.0' }
    }, null, 2));

    const resAnbuStr = server.runMcpAgent('anbu', 'Implement SQLite connection pool and safe migration', null, null, null, null, projectDir2);
    const resAnbu = JSON.parse(resAnbuStr);
    assert.strictEqual(resAnbu.status, 'ready');
    assert.strictEqual(resAnbu.agent, 'anbu');
    assert.ok(resAnbu.instructions.includes('SQLite connection pool'));
    assert.ok(resAnbu.instructions.includes('Persistent Project Context'));

    // Report from agent & auto-checkpointing
    const projectDir = path.join(tmpDir, 'test_project_3');
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'package.json'), JSON.stringify({
      name: 'konoha-showroom-3',
      dependencies: { next: '16.0.0' }
    }, null, 2));
    fs.mkdirSync(path.join(projectDir, 'src', 'components'), { recursive: true });
    fs.mkdirSync(path.join(projectDir, 'src', 'app'), { recursive: true });
    const compliantUiFixture = [
      "'use client';",
      "import { motion, AnimatePresence, LayoutGroup, useScroll } from 'motion/react';",
      'const tokens = `:root, [data-theme="light"] { --g1: #e8c6a6; --g2: #c7966c; --g3: #9e6c43; --g4: #704624; --bg: #f6f1eb; --text: #1c140e; --glass-bg: rgba(244, 236, 227, 0.80); --glass-border: rgba(28, 20, 14, 0.16); --glass-blur: 20px; --glass-highlight: rgba(250, 245, 240, 0.72); --grad-1: var(--g1); --grad-2: var(--g2); --grad-3: var(--g3); --grad-4: var(--g4); --bg-canvas: var(--bg); --text-primary: var(--text); --bg-glass: var(--glass-bg); --border-hairline: var(--glass-border); --glass-specular: inset 0 1px 0 var(--glass-highlight); --grad-mesh: radial-gradient(circle, var(--grad-1), var(--grad-2)); --grad-ambient: linear-gradient(120deg, var(--grad-3), var(--grad-4)); } [data-theme="dark"] { --g1: #2d1b0e; --g2: #553720; --g3: #835835; --g4: #b5845c; --bg: #14100d; --text: #f3ece5; --glass-bg: rgba(24, 19, 15, 0.78); --glass-border: rgba(243, 236, 229, 0.18); --glass-blur: 24px; --glass-highlight: rgba(243, 236, 229, 0.22); } .glass-nav, .glass-card, article, .bottom-dock { backdrop-filter: blur(var(--glass-blur)) saturate(180%); background: var(--glass-bg); border: 1px solid var(--glass-border); box-shadow: var(--glass-specular); } @supports not (backdrop-filter: blur(1px)) { .glass-nav, .glass-card, article, .bottom-dock { background: var(--bg-canvas); } } .bottom-dock { position: fixed; bottom: calc(12px + env(safe-area-inset-bottom)); display: flex; gap: 8px; } .bottom-dock a, nav a, button { min-height: 44px; font-size: 15px; display: inline-flex; align-items: center; } @media (prefers-reduced-motion: reduce) { * { animation: none !important; transition: none !important; } }`;',
      'export const FilterBar = () => { const { scrollYProgress } = useScroll(); const toggleTheme = () => { const next = localStorage.getItem("theme") === "dark" ? "light" : "dark"; localStorage.setItem("theme", next); document.documentElement.setAttribute("data-theme", next); }; return (<LayoutGroup><motion.section whileInView={{ opacity: 1 }} transition={{ type: "spring", stiffness: 280, damping: 24 }} style={{ backgroundImage: "var(--grad-mesh)", opacity: scrollYProgress }}><nav aria-label="Primary" className="glass-nav"><a href="#hero">Nav</a><button type="button" data-theme-toggle data-theme="light" onClick={toggleTheme}>Theme</button></nav><div className="w-full" aria-roledescription="carousel" style={{ perspective: "1200px" }} onKeyDown={() => {}}><AnimatePresence><img className="w-full" src="/hero.jpg" alt="Hero banner" /></AnimatePresence><div role="tablist"><button role="tab">1</button><button role="tab">2</button><button role="tab">3</button></div><button aria-label="Next slide">Next</button></div><motion.article layoutId="card-1" whileHover={{ y: -4 }} className="glass-card">Studio</motion.article><nav data-bottom-dock aria-label="Bottom dock" className="bottom-dock"><a href="#hero">Home</a><a href="#items">Items</a></nav></motion.section></LayoutGroup>); };'
    ].join('\n');
    fs.writeFileSync(path.join(projectDir, 'src', 'components', 'FilterBar.tsx'), compliantUiFixture, 'utf8');
    fs.writeFileSync(path.join(projectDir, 'src', 'app', 'page.tsx'), compliantUiFixture.replace('export const FilterBar', 'export default function Page'), 'utf8');
    const repJson = server.reportFromAgent('jonin', 'Completed showroom filter bar with 3D perspective cards', 'completed', ['src/components/FilterBar.tsx'], ['src/app/page.tsx'], [
      'Showroom uses CSS Grid 12-column layout with max-w-[1400px]',
      'Primary brand color is Emerald 600 with slate backdrop'
    ], projectDir, null, null, ['pnpm run build exited 0', 'vitest: 12 passed']);
    const rep = JSON.parse(repJson);
    assert.strictEqual(rep.status, 'recorded');
    assert.strictEqual(rep.task_status, 'completed', JSON.stringify(rep));
    assert.ok(rep.verified !== false);
    assert.strictEqual(rep.learnings_saved_count, 2);

    const mems = personaMemory.listMemories({ project_path: projectDir, db_path: dbPath, allSessions: true });
    assert.strictEqual(mems.length, 2);
    const contents = mems.map(m => m.content);
    assert.ok(contents.includes('Showroom uses CSS Grid 12-column layout with max-w-[1400px]'));

    // Reporting same learnings again must not duplicate
    const repDupJson = server.reportFromAgent('jonin', 'Re-report with identical learnings', 'completed', null, null, [
      'Showroom uses CSS Grid 12-column layout with max-w-[1400px]',
      'Primary brand color is Emerald 600 with slate backdrop'
    ], projectDir, null, null, ['pnpm run build exited 0']);
    const repDup = JSON.parse(repDupJson);
    assert.strictEqual(repDup.learnings_saved_count, 0);
    const memsAfter = personaMemory.listMemories({ project_path: projectDir, db_path: dbPath, allSessions: true });
    assert.strictEqual(memsAfter.length, 2);

    // Unverified report defers learnings
    const repUnvJson = server.reportFromAgent('jonin', 'Claimed completion without evidence', 'completed', null, null, ['DB9 is caused by the collections Map mismatch'], projectDir);
    const repUnv = JSON.parse(repUnvJson);
    assert.strictEqual(repUnv.status, 'recorded');
    assert.strictEqual(repUnv.task_status, 'unverified');
    assert.strictEqual(repUnv.verified, false);
    assert.ok(repUnv.remediation);
    assert.strictEqual(repUnv.learnings_saved_count, 0);

    // Direct structured task execution & retired file IPC rejection
    const directResStr = server.runMcpAgent('jonin', 'Direct structured task test', 'None', 'None', ['jonin-skill'], null, projectDir);
    const directRes = JSON.parse(directResStr);
    assert.strictEqual(directRes.status, 'ready');
    assert.ok(directRes.instructions.includes('Direct structured task test'));

    const taskDir = path.join(tmpDir, 'legacy_task');
    fs.mkdirSync(taskDir, { recursive: true });
    // No delegate.md fixture: file-based IPC is retired; a bare call must be rejected.
    const legacyResStr = server.runMcpAgent('jonin', null, null, null, null, null, projectDir, taskDir);
    const legacyRes = JSON.parse(legacyResStr);
    assert.strictEqual(legacyRes.status, 'error');
    assert.strictEqual(legacyRes.reason, 'retired_file_ipc');

    console.log('✓ testStructuredDelegation passed');
  } finally {
    db.DB_PATH = prevDbPath;
    server.DB_PATH = prevServerDb;
    personaMemory.DB_PATH = prevPersonaDb;
    tryRmSyncWithRetry(tmpDir, {
      label: 'konoha-struct-del',
      maxRetries: 40,
      retryDelayMs: 250,
      ignoreRetryablePlatforms: ['win32']
    });
  }
}

testStructuredDelegation().catch(err => {
  console.error(err);
  process.exit(1);
});
