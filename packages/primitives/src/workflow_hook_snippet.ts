/**
 * Shared standalone-safe JavaScript helper snippet injected into client hooks,
 * Pi/OMP extensions, and OpenCode plugins so all harnesses share identical
 * `/konoha` session detection, `spawn_pending` parent-write blocking, and Gate 2
 * stop/settle enforcement without runtime dependencies back into the repo.
 */
export function buildWorkflowHookHelperSource(): string {
  return `
const KONOHA_SLASH_RE = /^(?:\\/konoha|@konoha|\\/(?:@)?(?:sannin|kage|jonin|anbu|genin|chunin|tokubetsu[-_]jonin|akatsuki|yamanaka|advisor))(?::|\\s|$)/i;
const KONOHA_EXPANDED_COMMAND_RE = /^Run the Konoha workflow for:/i;
const KONOHA_XML_COMMAND_RE = /<command-name>\\s*\\/(?:@)?(?:konoha|sannin|kage|jonin|anbu|genin|chunin|tokubetsu[-_]jonin|akatsuki|yamanaka|advisor)\\s*<\\/command-name>|<command-message>\\s*(?:konoha|sannin|kage|jonin|anbu|genin|chunin|tokubetsu[-_]jonin|akatsuki|yamanaka|advisor)\\s*<\\/command-message>/i;
const KONOHA_SKILL_BANNER_RE = /Base directory for this skill:[^\\n]*\\/skills\\/konoha\\b/i;
const TRUSTED_KONOHA_TASK_FILE_RE = /(?:^|\\/)(?:\\.konoha\\/tmp|konoha-tmp)\\/([a-zA-Z0-9_-]{1,32})\\/([a-zA-Z0-9._-]{1,64})\\/([a-zA-Z0-9._-]{1,96})\\/scratch\\/tasks\\/([a-zA-Z0-9._-]{1,96})\\/(walkthrough_todos\\.json|status\\.json|walkthrough\\.md|compact_checkpoint\\.json|plan\\.md|final_report\\.md)$/;
const SCOPED_KONOHA_SCRATCH_FILE_RE = /(?:^|\\/)(?:\\.konoha\\/tmp|konoha-tmp)\\/([a-zA-Z0-9_-]{1,32})\\/([a-zA-Z0-9._-]{1,64})\\/([a-zA-Z0-9._-]{1,96})\\/scratch\\/.+\\.(?:json|jsonl|md|txt|log|csv|ya?ml|xml|diff|patch)$/i;
const SCRATCH_SECRET_SEGMENT_RE = /(?:^|\\/)(?:\\.env(?:\\.|$)|secrets\\.(?:ya?ml|json|toml|ini|env)$|credentials(?:\\.|\\b)|konoha\\.db|\\.vault|\\.fingerprint_key$|leak_latches(?:\\/|$)|.*\\.(?:pem|key|p12|pfx|p8|ppk|tfvars|keystore|jks|kubeconfig)$)/i;
const KONOHA_LIVE_WORKFLOW_REMINDER = [
  '[konoha] ACTIVE WORKFLOW ENFORCEMENT:',
  '1) Call konoha.find_skill+get_skill, then konoha.sannin({prompt:"/konoha ..."}).',
  '2) On status="awaiting_human", STOP and resume ONLY via sannin({task_dir,choice,refinement}).',
  '3) On status="spawn_pending", spawn EVERY specialist (no inline project edits).',
  '4) Use konoha bounded tools + rtk <cmd>, aislop_scan (0 findings), report_from_agent, then sannin({task_dir}) for Gate 2.'
].join(' ');

function konohaIsSlashInvocation(rawText) {
  if (typeof rawText !== 'string') return false;
  const trimmed = rawText.trim();
  if (!trimmed) return false;
  if (KONOHA_XML_COMMAND_RE.test(trimmed) || KONOHA_SKILL_BANNER_RE.test(trimmed)) return true;
  const lines = trimmed.split(/\\r?\\n/).map(function (l) { return l.replace(/^>+\\s*/, '').trim(); }).filter(Boolean);
  if (lines.length === 0) return false;
  if (KONOHA_SLASH_RE.test(lines[0]) || KONOHA_EXPANDED_COMMAND_RE.test(lines[0])) return true;
  if (trimmed.indexOf('<USER_REQUEST>') !== -1 || trimmed.indexOf('--- message ---') !== -1) {
    return lines.some(function (l) { return KONOHA_SLASH_RE.test(l) || KONOHA_EXPANDED_COMMAND_RE.test(l); });
  }
  return false;
}

function konohaExtractText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map(function (item) {
    if (typeof item === 'string') return item;
    if (item && typeof item === 'object') return String(item.text || item.content || '');
    return '';
  }).join(' ');
}

function konohaReadTranscriptStats(transcriptPath) {
  const result = { hasKonoha: false, hasUserMessages: false };
  if (typeof transcriptPath !== 'string' || !transcriptPath.trim()) return result;
  const fullPath = transcriptPath.endsWith('transcript.jsonl')
    ? transcriptPath.replace(/transcript\\.jsonl$/, 'transcript_full.jsonl')
    : transcriptPath;
  const target = fs.existsSync(fullPath) ? fullPath : transcriptPath;
  if (!fs.existsSync(target)) return result;
  try {
    const lines = fs.readFileSync(target, 'utf8').split('\\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      let row = null;
      try { row = JSON.parse(line); } catch (_) { continue; }
      if (!row || typeof row !== 'object') continue;
      const msgObj = row.message && typeof row.message === 'object' ? row.message : null;
      const isUser = row.type === 'USER_INPUT' || row.type === 'user' || row.role === 'user' || Boolean(msgObj && msgObj.role === 'user');
      if (!isUser || row.isMeta === true) continue;
      if (row.source && row.source !== 'USER_EXPLICIT' && row.source !== 'user') continue;
      const txt = konohaExtractText(row.content !== undefined ? row.content : (row.text !== undefined ? row.text : (msgObj ? msgObj.content : '')));
      if (txt && txt.trim()) {
        result.hasUserMessages = true;
        if (konohaIsSlashInvocation(txt)) {
          result.hasKonoha = true;
          return result;
        }
      }
    }
  } catch (_) { /* best-effort transcript read */ }
  return result;
}

function konohaResolveActiveSessionsFile() {
  const konohaHome = (typeof process !== 'undefined' && process.env && process.env.KONOHA_HOME)
    ? path.resolve(process.env.KONOHA_HOME)
    : path.join((typeof process !== 'undefined' && process.env && (process.env.HOME || process.env.USERPROFILE)) || os.homedir(), '.konoha');
  return path.join(konohaHome, 'runtime', 'active_sessions.json');
}

function konohaNormalizeProject(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return '';
  let resolved = path.resolve(rawPath.trim());
  try {
    if (fs.existsSync(resolved) && fs.realpathSync && typeof fs.realpathSync.native === 'function') {
      resolved = fs.realpathSync.native(resolved);
    }
  } catch (err) {
    if (err && err.code !== 'ENOENT' && typeof process !== 'undefined' && process.stderr) {
      process.stderr.write('[konoha hook] realpath fallback: ' + (err.message || String(err)) + '\\n');
    }
  }
  const normalized = resolved.replace(/\\\\/g, '/').replace(/\\/+$/, '');
  return (typeof process !== 'undefined' && process.platform === 'win32') ? normalized.toLowerCase() : normalized;
}

function konohaReadActiveSessionsStore() {
  const filePath = konohaResolveActiveSessionsFile();
  try {
    if (!fs.existsSync(filePath) || fs.lstatSync(filePath).isSymbolicLink()) return { filePath, store: { sessions: {} } };
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && parsed.sessions && typeof parsed.sessions === 'object') {
      return { filePath, store: { sessions: parsed.sessions } };
    }
  } catch (_) { /* fallback empty store */ }
  return { filePath, store: { sessions: {} } };
}

function konohaWriteActiveSessionsStore(filePath, store) {
  try {
    if (fs.existsSync(filePath) && fs.lstatSync(filePath).isSymbolicLink()) return;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = filePath + '.tmp.' + process.pid + '.' + Math.random().toString(36).slice(2, 8);
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(tmp, filePath);
  } catch (_) { /* best-effort state write */ }
}

function konohaNormalizeClient(rawClient) {
  const c = typeof rawClient === 'string' ? rawClient.trim().toLowerCase() : '';
  if (!c || c === 'generic' || c === 'universal' || c === 'unattributed' || c === 'unknown') return '';
  if (c === 'claude' || c === 'claudecode' || c === 'claude-code') return 'claudecode';
  if (c === 'command-code' || c === 'commandcode') return 'commandcode';
  if (c === 'open-code' || c === 'opencode') return 'opencode';
  if (c === 'agy' || c === 'antigravity') return 'antigravity';
  if (c === 'cursor-agent' || c === 'cursor') return 'cursor';
  return c;
}

function konohaInferClientFromTaskDir(taskDir) {
  if (typeof taskDir !== 'string' || !taskDir) return '';
  const m = taskDir.replace(/\\\\/g, '/').match(/(?:^|\\/)(?:\\.konoha\\/tmp|konoha-tmp)\\/([a-zA-Z0-9_-]{2,32})\\//);
  return m && m[1] ? konohaNormalizeClient(m[1]) : '';
}

function konohaIsTaskRecordMissingOnDisk(rec) {
  const td = rec && typeof rec.task_dir === 'string' ? rec.task_dir.trim() : '';
  if (!td) return false;
  try {
    return !fs.existsSync(path.join(td, 'status.json'));
  } catch (_) {
    return false;
  }
}

function konohaIsWorkflowRecordCompleted(rec) {
  if (!rec || typeof rec !== 'object') return false;
  if (rec.completed) return true;
  if (rec.awaiting_human) return false;
  return (
    rec.phase === 'done'
    || rec.phase === 'complete'
    || rec.phase === 'error'
    || rec.status === 'completed'
    || rec.status === 'done'
    || rec.status === 'error'
    || rec.status === 'failed'
  );
}

function konohaCompareWorkflowRecords(a, b, sid, normClient) {
  const aHasTaskDir = (typeof a.task_dir === 'string' && a.task_dir.trim().length > 0) ? 1 : 0;
  const bHasTaskDir = (typeof b.task_dir === 'string' && b.task_dir.trim().length > 0) ? 1 : 0;
  if (bHasTaskDir !== aHasTaskDir) return bHasTaskDir - aHasTaskDir;
  const aRealPhase = (a.phase && a.phase !== 'active') ? 1 : 0;
  const bRealPhase = (b.phase && b.phase !== 'active') ? 1 : 0;
  if (bRealPhase !== aRealPhase) return bRealPhase - aRealPhase;
  const aExactSid = (sid && a.session_id === sid) ? 1 : 0;
  const bExactSid = (sid && b.session_id === sid) ? 1 : 0;
  if (bExactSid !== aExactSid) return bExactSid - aExactSid;
  if (normClient) {
    const aRecClient = konohaNormalizeClient(a.client) || konohaInferClientFromTaskDir(a.task_dir);
    const bRecClient = konohaNormalizeClient(b.client) || konohaInferClientFromTaskDir(b.task_dir);
    const aExactClient = aRecClient === normClient ? 1 : 0;
    const bExactClient = bRecClient === normClient ? 1 : 0;
    if (bExactClient !== aExactClient) return bExactClient - aExactClient;
  }
  return (b.updated_at || 0) - (a.updated_at || 0);
}

function konohaFindActiveWorkflow(cwd, sessionId, transcriptPath, client, preloaded) {
  const loaded = preloaded || konohaReadActiveSessionsStore();
  const now = Date.now();
  const normCwd = konohaNormalizeProject(cwd);
  const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
  const normClient = konohaNormalizeClient(client);
  const stats = transcriptPath ? konohaReadTranscriptStats(transcriptPath) : { hasKonoha: false, hasUserMessages: false };
  const entries = Object.values(loaded.store.sessions || {}).filter(function (rec) {
    if (!rec || typeof rec !== 'object' || typeof rec.updated_at !== 'number') return false;
    const age = now - rec.updated_at;
    if (age > 6 * 60 * 60 * 1000) return false;
    if (konohaIsWorkflowRecordCompleted(rec)) return false;
    if (konohaIsTaskRecordMissingOnDisk(rec)) return false;
    const recClient = konohaNormalizeClient(rec.client) || konohaInferClientFromTaskDir(rec.task_dir);
    if (normClient && recClient && recClient !== normClient) return false;
    return true;
  });
  const candidates = [];
  const seenKeys = new Set();
  function addCandidate(rec) {
    const k = rec.key || (String(rec.task_dir || '') + '::' + String(rec.project_path || '') + '::' + String(rec.session_id || ''));
    if (seenKeys.has(k)) return;
    seenKeys.add(k);
    candidates.push(rec);
  }
  let hasSessionMarker = false;
  if (sid) {
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].session_id === sid) {
        addCandidate(entries[i]);
        hasSessionMarker = true;
      }
    }
  }
  if (normCwd) {
    for (let i = 0; i < entries.length; i++) {
      const r = entries[i];
      if (r.project_path !== normCwd) continue;
      if (sid && r.session_id && r.session_id !== sid) continue;
      if (!hasSessionMarker && stats.hasUserMessages && !stats.hasKonoha && !(r.spawn_pending && (now - r.updated_at) <= 30 * 60 * 1000 && !r.session_id)) {
        continue;
      }
      addCandidate(r);
    }
  }
  if (candidates.length === 0) return null;
  candidates.sort(function (a, b) {
    return konohaCompareWorkflowRecords(a, b, sid, normClient);
  });
  return candidates[0];
}

function konohaMarkSessionActive(cwd, sessionId, client, explicitKonoha) {
  const normCwd = konohaNormalizeProject(cwd);
  const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
  const normClient = konohaNormalizeClient(client);
  if (!normCwd && !sid) return;
  const loaded = konohaReadActiveSessionsStore();
  const key = 'sess:' + (normCwd || 'global') + '::' + (sid || normClient || 'default');
  const now = Date.now();
  const activeTasks = Object.values(loaded.store.sessions || {}).filter(function (rec) {
    if (!rec || typeof rec !== 'object' || konohaIsWorkflowRecordCompleted(rec) || konohaIsTaskRecordMissingOnDisk(rec)) return false;
    const isTaskRec = Boolean(typeof rec.task_dir === 'string' && rec.task_dir.trim()) || (typeof rec.key === 'string' && rec.key.indexOf('task:') === 0);
    if (!isTaskRec) return false;
    const recClient = konohaNormalizeClient(rec.client) || konohaInferClientFromTaskDir(rec.task_dir);
    if (normClient && recClient && recClient !== normClient) return false;
    if (sid && rec.session_id) {
      if (rec.session_id !== sid) return false;
      return !normCwd || !rec.project_path || rec.project_path === normCwd;
    }
    if (normCwd && rec.project_path === normCwd) {
      return !sid || !rec.session_id || rec.session_id === sid;
    }
    return Boolean(sid && rec.session_id === sid);
  });
  if (activeTasks.length > 0) {
    for (let i = 0; i < activeTasks.length; i++) {
      activeTasks[i].updated_at = now;
      if (normClient && !activeTasks[i].client) activeTasks[i].client = normClient;
      if (sid && !activeTasks[i].session_id) activeTasks[i].session_id = sid;
      if (normCwd && !activeTasks[i].project_path) activeTasks[i].project_path = normCwd;
    }
    if (loaded.store.sessions[key] && !loaded.store.sessions[key].task_dir) {
      delete loaded.store.sessions[key];
    }
    konohaWriteActiveSessionsStore(loaded.filePath, loaded.store);
    return;
  }
  const prev = loaded.store.sessions[key];
  if (prev && !konohaIsWorkflowRecordCompleted(prev)) {
    prev.updated_at = now;
    if (normClient && !prev.client) prev.client = normClient;
    if (explicitKonoha) prev.explicit_konoha = true;
  } else {
    loaded.store.sessions[key] = {
      key: key,
      client: normClient,
      project_path: normCwd,
      session_id: sid,
      task_dir: '',
      phase: 'active',
      status: 'active',
      explicit_konoha: Boolean(explicitKonoha !== false),
      spawn_pending: false,
      awaiting_human: false,
      completed: false,
      pending_agents: [],
      active_child_dispatches: 0,
      last_child_started_at: 0,
      updated_at: now
    };
  }
  konohaWriteActiveSessionsStore(loaded.filePath, loaded.store);
}

function konohaAdjustChildDispatch(cwd, sessionId, delta, client) {
  const loaded = konohaReadActiveSessionsStore();
  const normCwd = konohaNormalizeProject(cwd);
  const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
  const normClient = konohaNormalizeClient(client);
  const now = Date.now();
  let changed = false;
  for (const rec of Object.values(loaded.store.sessions || {})) {
    if (!rec || rec.completed || konohaIsTaskRecordMissingOnDisk(rec)) continue;
    const recClient = konohaNormalizeClient(rec.client) || konohaInferClientFromTaskDir(rec.task_dir);
    if (normClient && recClient && recClient !== normClient) continue;
    const matchSid = sid && rec.session_id === sid;
    const matchCwd = normCwd && rec.project_path === normCwd && (!sid || !rec.session_id || rec.session_id === sid);
    if (!matchSid && !matchCwd) continue;
    const prevCount = typeof rec.active_child_dispatches === 'number' ? rec.active_child_dispatches : 0;
    rec.active_child_dispatches = Math.max(0, prevCount + delta);
    if (delta > 0) rec.last_child_started_at = now;
    rec.updated_at = now;
    changed = true;
  }
  if (changed) konohaWriteActiveSessionsStore(loaded.filePath, loaded.store);
}

function konohaIsTrustedTaskFile(rawPath, activeSessionId) {
  if (typeof rawPath !== 'string' || !rawPath || rawPath.indexOf('\\0') !== -1) return false;
  const trimmed = rawPath.trim().replace(/^file:\\/\\//i, '');
  if (!trimmed || /(?:^|[\\\\/])\\.\\.(?:[\\\\/]|$)/.test(trimmed)) return false;
  let expanded = trimmed;
  if (expanded.startsWith('~/') || expanded.startsWith('~\\\\')) {
    const home = (typeof process !== 'undefined' && process.env && (process.env.HOME || process.env.USERPROFILE)) || os.homedir();
    expanded = path.join(home, expanded.slice(2));
  }
  const normFwd = path.resolve(expanded).replace(/\\\\/g, '/');
  if (SCRATCH_SECRET_SEGMENT_RE.test(normFwd)) return false;
  const isTrustedTask = TRUSTED_KONOHA_TASK_FILE_RE.test(normFwd);
  const scratchMatch = normFwd.match(SCOPED_KONOHA_SCRATCH_FILE_RE);
  if (!isTrustedTask && !scratchMatch) return false;
  if (!isTrustedTask && scratchMatch && activeSessionId && typeof activeSessionId === 'string' && activeSessionId.trim()) {
    if (scratchMatch[3] !== activeSessionId.trim()) return false;
  }
  try {
    if (fs.existsSync(expanded)) {
      if (fs.lstatSync(expanded).isSymbolicLink()) return false;
      const realFwd = fs.realpathSync(expanded).replace(/\\\\/g, '/');
      if (SCRATCH_SECRET_SEGMENT_RE.test(realFwd)) return false;
      if (!TRUSTED_KONOHA_TASK_FILE_RE.test(realFwd) && !SCOPED_KONOHA_SCRATCH_FILE_RE.test(realFwd)) return false;
    }
  } catch (_) { return false; }
  return true;
}

function konohaIsSessionEnforced(input) {
  const env = (typeof process !== 'undefined' && process.env) ? process.env : {};
  if (env.KONOHA_MANAGED_CONTEXT === '1' || Boolean(env.KONOHA_TASK_ID) || env.KONOHA_ACTIVE_SESSION === '1') {
    return true;
  }
  if (input && input.konoha_managed) return true;
  const promptText = input ? (input.prompt || input.user_prompt || input.userPrompt || input.message || input.content || '') : '';
  if (typeof promptText === 'string' && konohaIsSlashInvocation(promptText)) return true;
  const tp = input ? (input.transcript_path || input.transcriptPath || '') : '';
  if (tp && konohaReadTranscriptStats(tp).hasKonoha) return true;
  const cwd = input ? (input.cwd || input.project_path || '') : '';
  const sid = input ? (input.session_id || input.sessionId || '') : '';
  const client = input ? (input.client || '') : '';
  return Boolean(konohaFindActiveWorkflow(cwd, sid, tp, client));
}

function konohaCheckPendingWorkflowBlock(wf, mode) {
  if (wf.spawn_pending) {
    const agents = Array.isArray(wf.pending_agents) && wf.pending_agents.length > 0 ? wf.pending_agents.join(', ') : 'specialist subagents';
    return {
      block: true,
      reason: mode === 'write'
        ? 'MANDATORY KONOHA WORKFLOW VIOLATION: konoha.sannin returned spawn_pending (' + agents + '). Dispatch the specialist subagent using Agent/Task/subagent instead of writing project code inline!'
        : 'KONOHA WORKFLOW INCOMPLETE (spawn_pending): Dispatch pending specialist subagents (' + agents + '), report via konoha.report_from_agent({ task_dir, ... }), and call konoha.sannin({ task_dir }) for Kage review and Gate 2 sign-off before concluding.'
    };
  }
  if (wf.phase === 'active' && !wf.task_dir && wf.explicit_konoha) {
    return {
      block: true,
      reason: mode === 'write'
        ? 'MANDATORY KONOHA WORKFLOW VIOLATION: /konoha workflow has not been triaged yet. Call konoha.find_skill + konoha.sannin({ prompt: "/konoha ...", project_path }) and complete Gate 1 + specialist spawning before modifying project files!'
        : 'KONOHA WORKFLOW NOT STARTED: You received a /konoha request but never called konoha.sannin({ prompt: "/konoha ...", project_path }). Call konoha.find_skill + konoha.sannin now to execute Gate 1, specialist spawning, Kage review, and Gate 2 before concluding.'
    };
  }
  return null;
}

function konohaEvaluateWriteGuard(ctx) {
  const env = (typeof process !== 'undefined' && process.env) ? process.env : {};
  if (ctx && ctx.targetPath && konohaIsTrustedTaskFile(ctx.targetPath)) {
    return { block: false };
  }
  const childAgent = String(env.KONOHA_CHILD_AGENT || (ctx && ctx.agentType) || '').trim().toLowerCase();
  const isReadOnly = env.KONOHA_READ_ONLY === '1' || env.KONOHA_READONLY === '1' || childAgent === 'genin' || childAgent === 'chunin' || childAgent === 'advisor';
  if (isReadOnly) {
    return { block: true, reason: 'READ_ONLY_AGENT_WRITE_DENIED: Read-only agents (genin/chunin/advisor) cannot modify or create files.' };
  }
  const tp = (ctx && ctx.transcriptPath) || '';
  const isNativeChild = Boolean(
    env.KONOHA_IS_CHILD_WORKER === '1'
    || (ctx && (ctx.agentId || ctx.agentType || ctx.subagentType))
    || (typeof tp === 'string' && /[/\\\\]subagents[/\\\\]/i.test(tp))
  );
  if (isNativeChild) return { block: false };
  const wf = konohaFindActiveWorkflow(ctx && ctx.cwd, ctx && ctx.sessionId, tp, ctx && ctx.client);
  if (!wf || konohaIsWorkflowRecordCompleted(wf)) return { block: false };
  const childCount = typeof wf.active_child_dispatches === 'number' ? wf.active_child_dispatches : 0;
  const childRecent = typeof wf.last_child_started_at === 'number' && (Date.now() - wf.last_child_started_at) < 30 * 60 * 1000;
  if (childCount > 0 && childRecent) return { block: false };
  return konohaCheckPendingWorkflowBlock(wf, 'write') || { block: false };
}

function konohaConsumeLiveReminder(cwd, sessionId, client, forceCompactOrResume) {
  const loaded = konohaReadActiveSessionsStore();
  const normCwd = konohaNormalizeProject(cwd);
  const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
  const normClient = konohaNormalizeClient(client);
  const wf = konohaFindActiveWorkflow(cwd, sessionId, '', client, loaded);
  if (!wf || konohaIsWorkflowRecordCompleted(wf)) return '';
  const targetKey = wf.key || ('sess:' + (normCwd || 'global') + '::' + (sid || normClient || 'default'));
  const target = loaded.store.sessions[targetKey];
  if (!target) return KONOHA_LIVE_WORKFLOW_REMINDER;
  const phaseSig = [target.phase || 'active', target.spawn_pending ? 'spawn' : '', target.awaiting_human ? 'gate' : ''].filter(Boolean).join(':');
  const emitted = typeof target.reminder_emitted_turn === 'number' ? target.reminder_emitted_turn : 0;
  let out = '';
  if (forceCompactOrResume || emitted < 1) {
    out = KONOHA_LIVE_WORKFLOW_REMINDER;
  } else if (target.last_reminder_phase && target.last_reminder_phase !== phaseSig) {
    const flag = target.awaiting_human ? ' (awaiting_human)' : (target.spawn_pending ? ' (spawn_pending)' : '');
    const rawDelta = '[konoha] Phase -> ' + (target.phase || 'active') + flag;
    out = rawDelta.length > 120 ? rawDelta.slice(0, 117) + '...' : rawDelta;
  } else if (target.awaiting_human || target.spawn_pending) {
    out = target.awaiting_human
      ? '[konoha] awaiting_human: STOP, answer the gate via sannin({task_dir,choice,refinement})'
      : '[konoha] spawn_pending: spawn ALL listed specialists concurrently; no inline edits';
  }
  target.reminder_emitted_turn = emitted + 1;
  target.last_reminder_phase = phaseSig;
  target.updated_at = Date.now();
  konohaWriteActiveSessionsStore(loaded.filePath, loaded.store);
  return out;
}

function konohaReadDiskTaskStatus(taskDir) {
  if (typeof taskDir !== 'string' || !taskDir.trim()) return null;
  try {
    const sp = path.join(taskDir.trim(), 'status.json');
    if (!fs.existsSync(sp) || fs.lstatSync(sp).isSymbolicLink()) return null;
    const parsed = JSON.parse(fs.readFileSync(sp, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_) {
    return null;
  }
}

function konohaEvaluateStopGuard(ctx) {
  if (ctx && ctx.stopHookActive) return null;
  const env = (typeof process !== 'undefined' && process.env) ? process.env : {};
  const tp = (ctx && ctx.transcriptPath) || '';
  if (env.KONOHA_IS_CHILD_WORKER === '1' || (typeof tp === 'string' && /[/\\\\]subagents[/\\\\]/i.test(tp))) {
    return null;
  }
  const wf = konohaFindActiveWorkflow(ctx && ctx.cwd, ctx && ctx.sessionId, tp, ctx && ctx.client);
  if (!wf || konohaIsWorkflowRecordCompleted(wf) || wf.awaiting_human) return null;
  if (wf.status === 'awaiting_human' || wf.phase === 'awaiting_human' || wf.status === 'paused' || wf.paused === true || wf.resumed === true) {
    return null;
  }
  const childCount = typeof wf.active_child_dispatches === 'number' ? wf.active_child_dispatches : 0;
  const childRecent = typeof wf.last_child_started_at === 'number' && (Date.now() - wf.last_child_started_at) < 30 * 60 * 1000;
  if (childCount > 0 && childRecent) return null;
  const diskStatus = wf.task_dir ? konohaReadDiskTaskStatus(wf.task_dir) : null;
  if (diskStatus) {
    if (
      diskStatus.completed === true
      || diskStatus.awaiting_human === true
      || diskStatus.status === 'awaiting_human'
      || diskStatus.status === 'completed'
      || diskStatus.status === 'done'
      || diskStatus.status === 'paused'
      || diskStatus.phase === 'complete'
      || diskStatus.phase === 'done'
      || diskStatus.phase === 'awaiting_human'
    ) {
      return null;
    }
  }
  const pendingBlock = konohaCheckPendingWorkflowBlock(wf, 'stop');
  if (pendingBlock) return pendingBlock;
  if (wf.phase && wf.phase !== 'complete' && wf.phase !== 'done' && wf.phase !== 'active' && wf.task_dir) {
    return {
      block: true,
      reason: 'KONOHA WORKFLOW INCOMPLETE (phase=' + wf.phase + '): Call konoha.sannin({ task_dir }) to complete Kage review and Gate 2 delivery sign-off before concluding.'
    };
  }
  return null;
}
`;
}
