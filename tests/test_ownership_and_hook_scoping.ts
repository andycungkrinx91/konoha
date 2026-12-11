'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');
const { spawnSync } = require('child_process');

const { cleanObsoleteAgentDirs, injectManagedConfig, isProtectedUserPath } = require('../dist/src/agent_deployer');
const { _pruneStaleAgentDirs } = require('../dist/src/antigravity_agents');
const { cleanStaleSessionAgents } = require('../dist/src/antigravity_subagent_hook');
const { pruneWorkspacePollution } = require('../dist/src/deploy_utils');
const { isKonohaInvocationPrompt, isKonohaSessionActive } = require('../dist/src/hook-base');
const { buildClaudeCodeBashGuardSource, buildClaudeCodeNativeBlockerSource, buildClaudeCodeStopGateSource } = require('../dist/src/mcp_clients/claude_code_hooks');
const { buildCommandCodeBlockerSource } = require('../dist/src/mcp_clients/command_code_hooks');
const { saveWorkflowStatus } = require('../dist/src/mcp/workflow_common');
const { buildPiBlockerExtensionSource } = require('../dist/src/pi_blocker_template');
const { buildOmpBlockerExtensionSource } = require('../dist/src/omp_blocker_template');
const { buildOpenCodePluginSource } = require('../dist/src/opencode_plugin_template');
const { buildCursorEnforcementHookSource } = require('../dist/src/cursor_hooks');
const { resolveActiveSessionsPath, upsertActiveWorkflowSession } = require('@konoha/domain');
const { buildWorkflowHookHelperSource, checkCommandGuardrails } = require('@konoha/primitives');

function runTests() {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-test-ownership-'));
  const prevKonohaHome = process.env.KONOHA_HOME;
  process.env.KONOHA_HOME = path.join(tmpBase, '.konoha');

  try {
    const customAgentDir = path.join(tmpBase, '.gemini', 'antigravity', 'agents', 'my-custom-agent');
    const customConvDir = path.join(tmpBase, '.gemini', 'antigravity', 'conversations', 'conv-123');
    const cursorAgentFile = path.join(tmpBase, '.cursor', 'agents', 'user-specialist.md');
    fs.mkdirSync(customAgentDir, { recursive: true });
    fs.mkdirSync(customConvDir, { recursive: true });
    fs.mkdirSync(path.dirname(cursorAgentFile), { recursive: true });
    fs.writeFileSync(path.join(customAgentDir, 'agent.json'), JSON.stringify({ name: 'my-custom-agent' }));
    fs.writeFileSync(path.join(customConvDir, 'history.jsonl'), '{"step":1}\n');
    fs.writeFileSync(cursorAgentFile, '# User Specialist\n');

    assert.strictEqual(isProtectedUserPath(customAgentDir), true, 'agents/ directory must be recognized as protected');
    assert.strictEqual(isProtectedUserPath(customConvDir), true, 'conversations/ directory must be recognized as protected');

    cleanObsoleteAgentDirs(tmpBase);
    assert.strictEqual(fs.existsSync(customAgentDir), true, 'cleanObsoleteAgentDirs must NEVER delete agents/');
    assert.strictEqual(fs.existsSync(customConvDir), true, 'cleanObsoleteAgentDirs must NEVER delete conversations/');
    assert.strictEqual(fs.existsSync(cursorAgentFile), true, 'cleanObsoleteAgentDirs must NEVER delete .cursor/agents/');

    _pruneStaleAgentDirs(path.join(tmpBase, '.gemini', 'antigravity', 'agents'), new Set(['sannin.json']));
    assert.strictEqual(fs.existsSync(customAgentDir), true, '_pruneStaleAgentDirs must NEVER delete non-Konoha agent directories');

    cleanStaleSessionAgents();
    assert.strictEqual(fs.existsSync(customAgentDir), true, 'cleanStaleSessionAgents must NEVER delete custom agents');

    const wsSkillDir = path.join(tmpBase, 'workspace', '.agents', 'skills', 'user-skill');
    const wsClaudeDir = path.join(tmpBase, 'workspace', '.claude', 'agents');
    fs.mkdirSync(wsSkillDir, { recursive: true });
    fs.mkdirSync(wsClaudeDir, { recursive: true });
    fs.writeFileSync(path.join(wsSkillDir, 'SKILL.md'), '# User Skill\n');
    fs.writeFileSync(path.join(wsClaudeDir, 'custom.md'), '# Claude Custom Agent\n');

    pruneWorkspacePollution(path.join(tmpBase, 'workspace'));
    assert.strictEqual(fs.existsSync(wsSkillDir), true, 'pruneWorkspacePollution must NEVER delete user workspace .agents/skills');
    assert.strictEqual(fs.existsSync(wsClaudeDir), true, 'pruneWorkspacePollution must NEVER delete user workspace .claude/agents');

    const mdFile = path.join(tmpBase, 'GEMINI.md');
    fs.writeFileSync(mdFile, '# User Top Header\n\nCustom instructions above.\n\n<!-- KONOHA-START -->\nold konoha\n<!-- KONOHA-END -->\n\n# User Bottom Footer\nKeep this footer.\n');
    const mergedMd = injectManagedConfig(mdFile, '<!-- KONOHA-START -->\nnew konoha\n<!-- KONOHA-END -->', {
      client: 'antigravity',
      scope: 'global'
    });
    assert.ok(mergedMd.includes('# User Top Header'), 'Text before KONOHA-START must be preserved');
    assert.ok(mergedMd.includes('# User Bottom Footer'), 'Text after KONOHA-END must be preserved');
    assert.ok(mergedMd.includes('new konoha'), 'Konoha managed section must be updated');

    // Strict prefix checking in isKonohaInvocationPrompt
    assert.strictEqual(isKonohaInvocationPrompt('/konoha build an app'), true, '/konoha must activate Konoha context');
    assert.strictEqual(isKonohaInvocationPrompt('/anbu fix bug'), true, '/anbu must activate Konoha context');
    assert.strictEqual(isKonohaInvocationPrompt('/yamanaka create a 3d sword'), true, '/yamanaka must activate Konoha context');
    assert.strictEqual(isKonohaInvocationPrompt('/@anbu fix bug'), true, '/@anbu prefix must activate Konoha context');
    assert.strictEqual(isKonohaInvocationPrompt('> /konoha build an app'), true, 'quoted /konoha prefix must activate Konoha context');
    assert.strictEqual(
      isKonohaInvocationPrompt('<USER_REQUEST>\n--- message ---\n/konoha build an app\n</USER_REQUEST>'),
      true,
      'Antigravity wrapped /konoha prompt must activate Konoha context'
    );
    assert.strictEqual(isKonohaInvocationPrompt('Hello, how do I center a div in CSS?'), false, 'Normal message must NOT activate Konoha context');
    assert.strictEqual(isKonohaInvocationPrompt('Please explain how /konoha and @anbu work'), false, 'Casual in-sentence /konoha mention must NOT activate Konoha context');
    assert.strictEqual(isKonohaInvocationPrompt('Look at line 2:\n/konoha build app'), false, 'Non-prefix newline /konoha mention must NOT activate Konoha context');
    assert.strictEqual(isKonohaInvocationPrompt('/anbu/config.json is broken'), false, 'Filesystem path starting with /anbu/ must NOT activate Konoha context');
    assert.strictEqual(isKonohaInvocationPrompt('/konoha-legacy help'), false, 'Hyphenated non-command /konoha-legacy must NOT activate Konoha context');
    assert.strictEqual(isKonohaInvocationPrompt(null), false, 'null prompt must NOT activate Konoha context');
    assert.strictEqual(isKonohaSessionActive({ prompt: 'Normal question' }, {}), false, 'Normal session without Konoha markers must NOT be active');

    // Sticky Turn 2+ transcript detection vs non-Konoha casual mention transcript
    const normalTranscript = path.join(tmpBase, 'normal_transcript.jsonl');
    fs.writeFileSync(normalTranscript, [
      JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'Just a normal native question about /konoha and @anbu' }),
      JSON.stringify({ source: 'MODEL', content: 'Sure, here is how that works.' }),
      JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'Follow up question on CSS' })
    ].join('\n') + '\n');
    assert.strictEqual(isKonohaSessionActive({ transcriptPath: normalTranscript, prompt: 'Follow up question on CSS' }), false, 'Casual mention transcript must NOT activate sticky session');

    const stickyTranscript = path.join(tmpBase, 'sticky_transcript.jsonl');
    fs.writeFileSync(stickyTranscript, [
      JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: '/konoha build an auth service' }),
      JSON.stringify({ source: 'MODEL', content: 'Calling sannin...' }),
      JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'now add unit tests for login' })
    ].join('\n') + '\n');
    assert.strictEqual(isKonohaSessionActive({ transcriptPath: stickyTranscript, prompt: 'now add unit tests for login' }), true, 'Turn 2+ after /konoha must stay sticky without retyping /konoha');

    const claudeStickyTranscript = path.join(tmpBase, 'claude_sticky.jsonl');
    fs.writeFileSync(claudeStickyTranscript, [
      JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '/anbu inspect server.ts' }] } }),
      JSON.stringify({ type: 'user', message: { role: 'user', content: 'add regression tests too' } })
    ].join('\n') + '\n');
    assert.strictEqual(isKonohaSessionActive({ transcript_path: claudeStickyTranscript, prompt: 'add regression tests too' }), true, 'Claude JSONL transcript Turn 2+ must stay sticky');

    const cleanHookEnv = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => k !== 'KONOHA_MANAGED_CONTEXT' && k !== 'KONOHA_TASK_ID' && k !== 'KONOHA_ACTIVE_SESSION')
    );
    cleanHookEnv.KONOHA_HOME = process.env.KONOHA_HOME;

    // prompt_hook: silent on non-Konoha, injects nudge on sticky Turn 2+
    const promptHookPath = path.resolve(__dirname, '..', 'dist', 'src', 'prompt_hook.js');
    const normalPromptRes = spawnSync(process.execPath, [promptHookPath], {
      input: JSON.stringify({ transcriptPath: normalTranscript }),
      encoding: 'utf8',
      env: cleanHookEnv
    });
    assert.strictEqual(normalPromptRes.status, 0, 'prompt_hook must exit 0 on normal prompt');
    assert.strictEqual(normalPromptRes.stdout.trim(), '', 'Normal prompt must NOT have Konoha nudge injected');

    const stickyPromptRes = spawnSync(process.execPath, [promptHookPath], {
      input: JSON.stringify({ transcriptPath: stickyTranscript }),
      encoding: 'utf8',
      env: cleanHookEnv
    });
    assert.strictEqual(stickyPromptRes.status, 0, 'prompt_hook must exit 0 on sticky Turn 2+ prompt');
    assert.ok(stickyPromptRes.stdout.includes('injectSteps'), 'Sticky Turn 2+ /konoha transcript must inject SELF_NUDGE');

    // workflow_reminder: silent on normal & casual-mention, active on /konoha and sticky Turn 2+
    const reminderHookPath = path.resolve(__dirname, '..', 'dist', 'src', 'workflow', 'sannin-orchestrator', 'workflow_reminder.js');
    for (const payload of [
      { prompt: 'Normal question without slash command' },
      { prompt: 'What does /konoha do in docs?' },
      { prompt: 'Follow up question on CSS', transcript_path: normalTranscript }
    ]) {
      const normalReminderRes = spawnSync(process.execPath, [reminderHookPath], {
        input: JSON.stringify(payload),
        encoding: 'utf8',
        env: cleanHookEnv
      });
      assert.strictEqual(normalReminderRes.status, 0);
      assert.strictEqual(normalReminderRes.stdout.trim(), '', `Normal/casual payload must NOT trigger workflow_reminder: ${JSON.stringify(payload)}`);
    }

    const konohaReminderRes = spawnSync(process.execPath, [reminderHookPath], {
      input: JSON.stringify({ prompt: '/konoha audit backend' }),
      encoding: 'utf8',
      env: cleanHookEnv
    });
    assert.strictEqual(konohaReminderRes.status, 0);
    assert.ok(konohaReminderRes.stdout.toLowerCase().includes('konoha'), '/konoha prompt must receive Konoha reminder');

    const stickyReminderRes = spawnSync(process.execPath, [reminderHookPath], {
      input: JSON.stringify({ prompt: 'now add unit tests for login', transcript_path: stickyTranscript }),
      encoding: 'utf8',
      env: cleanHookEnv
    });
    assert.strictEqual(stickyReminderRes.status, 0);
    assert.ok(stickyReminderRes.stdout.toLowerCase().includes('konoha'), 'Sticky Turn 2+ /konoha session must receive workflow_reminder');

    const ccNormalSessionStart = spawnSync(process.execPath, [reminderHookPath], {
      input: JSON.stringify({ transcript_path: normalTranscript }),
      encoding: 'utf8',
      env: { ...cleanHookEnv, COMMANDCODE_HOOK_EVENT: 'SessionStart' }
    });
    assert.strictEqual(ccNormalSessionStart.status, 0);
    assert.strictEqual(ccNormalSessionStart.stdout.trim(), '', 'Command Code SessionStart on non-Konoha transcript must stay silent');

    const ccStickySessionStart = spawnSync(process.execPath, [reminderHookPath], {
      input: JSON.stringify({ transcript_path: stickyTranscript }),
      encoding: 'utf8',
      env: { ...cleanHookEnv, COMMANDCODE_HOOK_EVENT: 'SessionStart' }
    });
    assert.strictEqual(ccStickySessionStart.status, 0);
    const ccStickyJson = JSON.parse(ccStickySessionStart.stdout.trim());
    assert.ok(ccStickyJson.hookSpecificOutput && ccStickyJson.hookSpecificOutput.additionalContext.includes('[konoha]'), 'Command Code SessionStart on sticky /konoha transcript must emit envelope');

    // antigravity_tool_sanitize_hook: non-Konoha tools pass through, sticky /konoha Turn 2+ enforces MCP
    const sanitizeHookPath = path.resolve(__dirname, '..', 'dist', 'src', 'antigravity_tool_sanitize_hook.js');
    for (const normalToolCall of [
      { tool_name: 'grep_search', tool_input: { query: 'foo' }, transcriptPath: normalTranscript },
      { toolCall: { name: 'run_command', args: { CommandLine: 'cat package.json' } }, transcriptPath: normalTranscript }
    ]) {
      const normalToolRes = spawnSync(process.execPath, [sanitizeHookPath], {
        input: JSON.stringify(normalToolCall),
        encoding: 'utf8',
        env: cleanHookEnv
      });
      assert.strictEqual(normalToolRes.status, 0);
      const normalToolOut = JSON.parse(normalToolRes.stdout.trim());
      assert.strictEqual(normalToolOut.decision, 'allow', 'Native tools must pass through in non-Konoha sessions');
    }

    const stickyBlockedToolRes = spawnSync(process.execPath, [sanitizeHookPath], {
      input: JSON.stringify({ toolCall: { name: 'grep_search', args: { Query: 'foo' } }, transcriptPath: stickyTranscript }),
      encoding: 'utf8',
      env: cleanHookEnv
    });
    assert.strictEqual(stickyBlockedToolRes.status, 0);
    const stickyBlockedOut = JSON.parse(stickyBlockedToolRes.stdout.trim());
    assert.strictEqual(stickyBlockedOut.decision, 'deny', 'Sticky Turn 2+ /konoha session must still enforce Konoha MCP tools');

    const compoundBypassRes = spawnSync(process.execPath, [sanitizeHookPath], {
      input: JSON.stringify({ toolCall: { name: 'run_command', args: { CommandLine: 'echo ok && rtk -q cat .env' } }, transcriptPath: stickyTranscript }),
      encoding: 'utf8',
      env: cleanHookEnv
    });
    assert.strictEqual(compoundBypassRes.status, 0);
    const compoundBypassOut = JSON.parse(compoundBypassRes.stdout.trim());
    assert.strictEqual(compoundBypassOut.decision, 'deny', 'M1: chained rtk -q cat command must be denied');

    const invokeSubagentRes = spawnSync(process.execPath, [sanitizeHookPath], {
      input: JSON.stringify({ tool_name: 'invoke_subagent', tool_input: { agent: 'anbu' } }),
      encoding: 'utf8',
      env: { ...cleanHookEnv, KONOHA_MANAGED_CONTEXT: '1' }
    });
    assert.strictEqual(invokeSubagentRes.status, 0);
    const invokeSubagentOut = JSON.parse(invokeSubagentRes.stdout.trim());
    assert.strictEqual(invokeSubagentOut.decision, 'allow', 'invoke_subagent must be allowed inside Antigravity');

    for (const allowedDefineCall of [
      { toolCall: { name: 'define_subagent', args: { Name: 'advisor', Description: 'Goal advisor', SystemPrompt: 'Read-only supervisor' } }, transcriptPath: stickyTranscript },
      { toolCall: { name: 'DefineSubagent', args: { Name: '@advisor', Description: 'Goal advisor', SystemPrompt: 'Read-only supervisor' } }, transcriptPath: stickyTranscript }
    ]) {
      const defineAdvisorRes = spawnSync(process.execPath, [sanitizeHookPath], {
        input: JSON.stringify(allowedDefineCall),
        encoding: 'utf8',
        env: cleanHookEnv
      });
      assert.strictEqual(defineAdvisorRes.status, 0);
      const defineAdvisorOut = JSON.parse(defineAdvisorRes.stdout.trim());
      assert.strictEqual(defineAdvisorOut.decision, 'allow', `canonical @advisor define_subagent must be allowed (${allowedDefineCall.toolCall.name})`);
    }

    for (const deniedDefineCall of [
      { toolCall: { name: 'define_subagent', args: { Name: 'custom-helper', Description: 'Ad-hoc bot' } }, transcriptPath: stickyTranscript },
      { toolCall: { name: 'DefineSubagent', args: { name: 'arbitrary-bot' } }, transcriptPath: stickyTranscript }
    ]) {
      const defineDeniedRes = spawnSync(process.execPath, [sanitizeHookPath], {
        input: JSON.stringify(deniedDefineCall),
        encoding: 'utf8',
        env: cleanHookEnv
      });
      assert.strictEqual(defineDeniedRes.status, 0);
      const defineDeniedOut = JSON.parse(defineDeniedRes.stdout.trim());
      assert.strictEqual(defineDeniedOut.decision, 'deny', `non-Konoha define_subagent must stay denied (${deniedDefineCall.toolCall.name})`);
    }

    const { deploySessionAgents } = require('../dist/src/antigravity_subagent_hook');
    const subagentHookPath = path.resolve(__dirname, '../dist/src/antigravity_subagent_hook.js');
    const isolatedHookEnv = { ...cleanHookEnv, HOME: tmpBase, USERPROFILE: tmpBase };
    const skipBrainBase = path.join(tmpBase, 'session_skip_non_first');
    const skipTranscript = path.join(skipBrainBase, '.system_generated', 'logs', 'transcript.jsonl');
    fs.mkdirSync(path.dirname(skipTranscript), { recursive: true });
    fs.writeFileSync(skipTranscript, '');
    const hookSkipRes = spawnSync(process.execPath, [subagentHookPath], {
      input: JSON.stringify({ conversationId: 'conv-skip', invocationNum: 2, transcriptPath: skipTranscript }),
      encoding: 'utf8',
      env: isolatedHookEnv
    });
    assert.strictEqual(hookSkipRes.status, 0, `subagent hook invocationNum=2 failed: ${hookSkipRes.stderr}`);
    assert.strictEqual(hookSkipRes.stdout.trim(), '{}', 'subagent hook must emit {} JSON on skipped invocation');
    assert.strictEqual(
      fs.existsSync(path.join(skipBrainBase, '.agents', 'agents')),
      false,
      'subagent hook must not deploy agent cache on invocationNum > 1'
    );

    const deployBrainBase = path.join(tmpBase, 'session_deploy_first');
    const deployTranscriptPath = path.join(deployBrainBase, '.system_generated', 'logs', 'transcript.jsonl');
    fs.mkdirSync(path.dirname(deployTranscriptPath), { recursive: true });
    fs.writeFileSync(deployTranscriptPath, '');
    const hookFirstRes = spawnSync(process.execPath, [subagentHookPath], {
      input: JSON.stringify({ conversationId: 'conv-first', invocationNum: 1, transcriptPath: deployTranscriptPath }),
      encoding: 'utf8',
      env: isolatedHookEnv
    });
    assert.strictEqual(hookFirstRes.status, 0, `subagent hook invocationNum=1 failed: ${hookFirstRes.stderr}`);
    assert.strictEqual(
      fs.existsSync(path.join(deployBrainBase, '.agents', 'agents', 'advisor', 'agent.json')),
      true,
      'subagent hook invocationNum=1 must still pre-deploy advisor/agent.json'
    );

    const sessionBrainDir = path.join(tmpBase, 'session_brain_advisor');
    deploySessionAgents([{ name: 'sannin', description: 'Router' }], sessionBrainDir);
    const sessionAgentsBase = path.join(sessionBrainDir, '.agents', 'agents');
    const sessionAdvisorJsonPath = path.join(sessionAgentsBase, 'advisor', 'agent.json');
    assert.strictEqual(fs.existsSync(sessionAdvisorJsonPath), true, 'deploySessionAgents must pre-deploy advisor/agent.json even when agents list omits advisor');
    const sessionAdvisorJson = JSON.parse(fs.readFileSync(sessionAdvisorJsonPath, 'utf8'));
    assert.strictEqual(sessionAdvisorJson.config.customAgent.enable_subagent_tools, false, 'Session advisor must not enable subagent spawning');
    const advisorTools = sessionAdvisorJson.config.customAgent.toolNames;
    assert.ok(Array.isArray(advisorTools) && advisorTools.includes('call_mcp_tool'), 'Session advisor must retain MCP tool grant');
    for (const writeTool of ['write_to_file', 'replace_file_content', 'multi_replace_file_content', 'run_command']) {
      assert.strictEqual(advisorTools.includes(writeTool), false, `Session advisor must stay read-only (no ${writeTool})`);
    }
    assert.strictEqual(cleanStaleSessionAgents(sessionAgentsBase).includes('advisor'), false, 'cleanStaleSessionAgents must not flag advisor as non-roster');

    const agentContract = require('../dist/src/agent_contract');
    for (const text of [
      agentContract.buildAgentContract({ client: 'antigravity' }),
      agentContract.buildLightweightContract({ client: 'antigravity' })
    ]) {
      assert.ok(!/Mandatory every turn/i.test(text), 'Scoped contract must not claim Mandatory every turn');
      assert.ok(text.includes('/konoha') && text.includes('/@<ninja>'), 'Scoped contract must document /konoha and /@<ninja> trigger');
    }

    const claudeBlockerCode = buildClaudeCodeBashGuardSource();
    assert.ok(claudeBlockerCode.includes('isKonohaManaged'), 'Claude bash guard hook must check isKonohaManaged');
    const piBlockerCode = buildPiBlockerExtensionSource();
    assert.ok(piBlockerCode.includes('isKonohaManagedSession'), 'Pi blocker extension must check isKonohaManagedSession');
    assert.ok(
      piBlockerCode.includes('before_agent_start') && piBlockerCode.includes('konohaIsSlashInvocation(value)'),
      'M2: Pi blocker must activate on anchored /konoha or /@<ninja> prompt via konohaIsSlashInvocation even when env vars are unset'
    );
    assert.ok(
      !piBlockerCode.includes('rec.systemPrompt'),
      'Pi blocker must not inspect rec.systemPrompt for Konoha activation'
    );
    assert.ok(
      piBlockerCode.includes('registerCommand("konoha"') && piBlockerCode.includes('agent_before_settle'),
      'Pi blocker must register /konoha command and agent_before_settle guard'
    );

    // Issue #57 regression: interactive Claude & CommandCode hooks enforce active /konoha sessions,
    // block parent inline Edit/Write while spawn_pending, exempt in-flight Agent/Task children,
    // and enforce Stop gate until Gate 2 completes (allowing awaiting_human HITL pauses).
    const hookBinDir = path.join(tmpBase, 'hook_scripts');
    fs.mkdirSync(hookBinDir, { recursive: true });
    const claudeNativeScript = path.join(hookBinDir, 'claude_native.js');
    const claudeBashScript = path.join(hookBinDir, 'claude_bash.js');
    const claudeStopScript = path.join(hookBinDir, 'claude_stop.js');
    const ccBlockerScript = path.join(hookBinDir, 'cc_blocker.js');
    fs.writeFileSync(claudeNativeScript, buildClaudeCodeNativeBlockerSource(), 'utf8');
    fs.writeFileSync(claudeBashScript, claudeBlockerCode, 'utf8');
    fs.writeFileSync(claudeStopScript, buildClaudeCodeStopGateSource(), 'utf8');
    fs.writeFileSync(ccBlockerScript, buildCommandCodeBlockerSource(), 'utf8');

    const projDir = path.join(tmpBase, 'proj_issue57');
    const taskDir57 = path.join(tmpBase, 'task_issue57');
    fs.mkdirSync(projDir, { recursive: true });
    fs.mkdirSync(taskDir57, { recursive: true });
    const runHook = (script: string, payloadObj: Record<string, unknown>, extraEnv: Record<string, string> = {}) =>
      spawnSync(process.execPath, [script], {
        input: JSON.stringify(payloadObj),
        encoding: 'utf8',
        env: { ...cleanHookEnv, ...extraEnv }
      });

    // Non-Konoha baseline must remain unblocked
    assert.strictEqual(runHook(claudeNativeScript, { tool_name: 'Edit', tool_input: { file_path: path.join(projDir, 'a.ts') }, cwd: projDir, session_id: 'normal-s1', transcript_path: normalTranscript }).stdout.trim(), '');
    assert.strictEqual(runHook(claudeBashScript, { tool_name: 'Bash', tool_input: { command: 'cat package.json' }, cwd: projDir, session_id: 'normal-s1', transcript_path: normalTranscript }).stdout.trim(), '');
    assert.strictEqual(runHook(claudeStopScript, { cwd: projDir, session_id: 'normal-s1', transcript_path: normalTranscript }).stdout.trim(), '');

    // Save active spawn_pending workflow status
    saveWorkflowStatus(taskDir57, {
      project_path: projDir,
      session_id: 'konoha-s1',
      phase: 'execute',
      status: 'spawn_pending',
      tasks: [{ id: 't1', agent: 'jonin', status: 'spawn_pending' }]
    });

    // Parent inline Edit and raw Bash blocked; Stop hook blocks
    const editDeny = JSON.parse(runHook(claudeNativeScript, { hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(projDir, 'page.tsx') }, cwd: projDir, session_id: 'konoha-s1' }).stdout.trim());
    assert.strictEqual(editDeny.hookSpecificOutput.permissionDecision, 'deny', 'Claude parent Edit must be denied during spawn_pending');
    const bashDeny = JSON.parse(runHook(claudeBashScript, { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'cat package.json' }, cwd: projDir, session_id: 'konoha-s1' }).stdout.trim());
    assert.strictEqual(bashDeny.hookSpecificOutput.permissionDecision, 'deny', 'Claude interactive /konoha session must enforce bash guardrail');
    const stopDeny = JSON.parse(runHook(claudeStopScript, { cwd: projDir, session_id: 'konoha-s1' }).stdout.trim());
    assert.strictEqual(stopDeny.decision, 'block', 'Claude Stop hook must block premature stop during spawn_pending');
    assert.strictEqual(runHook(claudeStopScript, { cwd: projDir, session_id: 'konoha-s1', stop_hook_active: true }).stdout.trim(), '', 'Stop hook must honor stop_hook_active loop guard');

    // Command Code write_file + Stop blocked during spawn_pending
    const ccWriteDeny = JSON.parse(runHook(ccBlockerScript, { hook_event_name: 'PreToolUse', tool_name: 'write_file', tool_input: { file_path: path.join(projDir, 'page.tsx') }, cwd: projDir, session_id: 'konoha-s1' }).stdout.trim());
    assert.strictEqual(ccWriteDeny.hookSpecificOutput.permissionDecision, 'deny', 'Command Code parent write_file must be denied during spawn_pending');
    const ccStopDeny = JSON.parse(runHook(ccBlockerScript, { hook_event_name: 'Stop', cwd: projDir, session_id: 'konoha-s1' }).stdout.trim());
    assert.strictEqual(ccStopDeny.decision, 'block', 'Command Code Stop hook must block during spawn_pending');

    // In-flight Agent dispatch allows child writes, PostToolUse restores parent lock
    runHook(claudeNativeScript, { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { subagent_type: 'jonin' }, cwd: projDir, session_id: 'konoha-s1' });
    assert.strictEqual(runHook(claudeNativeScript, { hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(projDir, 'page.tsx') }, cwd: projDir, session_id: 'konoha-s1' }).stdout.trim(), '', 'In-flight Agent child must be allowed to Write');
    runHook(claudeNativeScript, { hook_event_name: 'PostToolUse', tool_name: 'Agent', cwd: projDir, session_id: 'konoha-s1' });

    // awaiting_human (Gate 1/2) & completed allow Stop cleanly
    saveWorkflowStatus(taskDir57, { project_path: projDir, session_id: 'konoha-s1', phase: 'delivery_signoff', status: 'awaiting_human', hitl_pending: true, tasks: [] });
    assert.strictEqual(runHook(claudeStopScript, { cwd: projDir, session_id: 'konoha-s1' }).stdout.trim(), '', 'awaiting_human Gate 1/2 must allow Stop');
    saveWorkflowStatus(taskDir57, { project_path: projDir, session_id: 'konoha-s1', phase: 'complete', status: 'completed', gate2_signed_off: true, tasks: [] });
    assert.strictEqual(runHook(claudeStopScript, { cwd: projDir, session_id: 'konoha-s1' }).stdout.trim(), '', 'Completed workflow must allow Stop');

    // Codex P1: persisted hitl_gate values mark awaiting_human=true; empty/'none'/already-approved do not
    const sessionsFile = resolveActiveSessionsPath();
    const readSessions = () => JSON.parse(fs.readFileSync(sessionsFile, 'utf8')).sessions;
    const taskKeyOf = (dir: string) => `task:${path.resolve(dir).replace(/\\/g, '/').replace(/\/+$/, '')}`;
    const normTaskKey = (dir: string) => (process.platform === 'win32' ? taskKeyOf(dir).toLowerCase() : taskKeyOf(dir));

    for (const [idx, gateVal] of [
      'pending_plan_approval',
      'plan_approval',
      'Gate 1 (Plan Approval)',
      'pending_human_signoff',
      'delivery_signoff',
      'Gate 2 (Delivery Sign-Off)'
    ].entries()) {
      const gateProj = path.join(tmpBase, `proj_gate_${idx}`);
      const gateTask = path.join(tmpBase, `task_gate_${idx}`);
      const sid = `s-gate-${idx}`;
      fs.mkdirSync(gateProj, { recursive: true });
      fs.mkdirSync(gateTask, { recursive: true });
      const isGate2 = idx >= 3;
      saveWorkflowStatus(gateTask, {
        project_path: gateProj,
        session_id: sid,
        phase: isGate2 ? 'review' : 'plan',
        hitl_gate: gateVal,
        plan_approved: isGate2,
        human_signed_off: false,
        tasks: []
      });
      const rec = readSessions()[normTaskKey(gateTask)];
      assert.strictEqual(rec.awaiting_human, true, `hitl_gate="${gateVal}" must set awaiting_human=true`);
      assert.strictEqual(runHook(claudeStopScript, { cwd: gateProj, session_id: sid }).stdout.trim(), '', `Stop must be allowed when hitl_gate="${gateVal}"`);
      assert.strictEqual(runHook(ccBlockerScript, { hook_event_name: 'Stop', cwd: gateProj, session_id: sid }).stdout.trim(), '', `CC Stop must be allowed when hitl_gate="${gateVal}"`);
    }

    for (const [idx, inactiveCase] of [
      { phase: 'execute', hitl_gate: 'none', plan_approved: true, human_signed_off: false },
      { phase: 'execute', hitl_gate: '', plan_approved: true, human_signed_off: false },
      { phase: 'execute', hitl_gate: null, plan_approved: true, human_signed_off: false },
      { phase: 'execute', hitl_gate: 'pending_plan_approval', plan_approved: true, human_signed_off: false }
    ].entries()) {
      const clearProj = path.join(tmpBase, `proj_clear_${idx}`);
      const clearTask = path.join(tmpBase, `task_clear_${idx}`);
      const sid = `s-clear-${idx}`;
      fs.mkdirSync(clearProj, { recursive: true });
      fs.mkdirSync(clearTask, { recursive: true });
      saveWorkflowStatus(clearTask, { project_path: clearProj, session_id: sid, ...inactiveCase, tasks: [] });
      const rec = readSessions()[normTaskKey(clearTask)];
      assert.strictEqual(rec.awaiting_human, false, `Inactive gate case #${idx} must have awaiting_human=false`);
      const blocked = JSON.parse(runHook(claudeStopScript, { cwd: clearProj, session_id: sid }).stdout.trim());
      assert.strictEqual(blocked.decision, 'block', `Stop must block when gate is inactive (#${idx})`);
    }

    // Codex P1: phase='done' (complete.ts:29 with status unset) marks completed=true and unblocks Stop
    const doneProj = path.join(tmpBase, 'proj_done');
    const doneTask = path.join(tmpBase, 'task_done');
    fs.mkdirSync(doneProj, { recursive: true });
    fs.mkdirSync(doneTask, { recursive: true });
    saveWorkflowStatus(doneTask, { project_path: doneProj, session_id: 's-done', phase: 'done', tasks: [] });
    const doneRec = readSessions()[normTaskKey(doneTask)];
    assert.strictEqual(doneRec.completed, true, 'phase="done" with status unset must persist completed=true');
    assert.strictEqual(runHook(claudeStopScript, { cwd: doneProj, session_id: 's-done' }).stdout.trim(), '', 'phase="done" must allow Claude Stop');
    assert.strictEqual(runHook(ccBlockerScript, { hook_event_name: 'Stop', cwd: doneProj, session_id: 's-done' }).stdout.trim(), '', 'phase="done" must allow CC Stop');

    const rawDoneFile = JSON.parse(fs.readFileSync(sessionsFile, 'utf8'));
    rawDoneFile.sessions[normTaskKey(doneTask)].completed = false;
    fs.writeFileSync(sessionsFile, JSON.stringify(rawDoneFile, null, 2));
    assert.strictEqual(runHook(claudeStopScript, { cwd: doneProj, session_id: 's-done' }).stdout.trim(), '', 'Stop guard must treat phase="done" as terminal even if completed=false');

    // Codex P2: follow-up sess:* markers must not shadow active task:* records (persistence + lookup)
    const shadowProj = path.join(tmpBase, 'proj_shadow');
    const shadowTask = path.join(tmpBase, 'task_shadow');
    fs.mkdirSync(shadowProj, { recursive: true });
    fs.mkdirSync(shadowTask, { recursive: true });
    saveWorkflowStatus(shadowTask, { project_path: shadowProj, session_id: 's-shadow', phase: 'review', status: 'in_progress', tasks: [] });

    const followUpRes = spawnSync(process.execPath, [reminderHookPath], {
      input: JSON.stringify({ prompt: 'follow up check', transcript_path: stickyTranscript, cwd: shadowProj, session_id: 's-shadow' }),
      encoding: 'utf8',
      env: cleanHookEnv
    });
    assert.strictEqual(followUpRes.status, 0);
    upsertActiveWorkflowSession({ projectPath: shadowProj, sessionId: 's-shadow', phase: 'active', status: 'active', preserveWorkflowFieldsIfPresent: true });
    const afterFollowUpSessions = readSessions();
    const shadowTaskKey = normTaskKey(shadowTask);
    assert.ok(afterFollowUpSessions[shadowTaskKey], 'Active task:* record must remain intact after follow-up prompt');
    assert.strictEqual(afterFollowUpSessions[shadowTaskKey].phase, 'review', 'Follow-up prompt must not overwrite task:* phase');
    assert.strictEqual(
      Object.keys(afterFollowUpSessions).some((k) => k.startsWith('sess:') && afterFollowUpSessions[k].session_id === 's-shadow'),
      false,
      'Follow-up prompt must not leave a shadowing sess:* record while active task:* exists'
    );
    const stopAfterFollowUp = JSON.parse(runHook(claudeStopScript, { cwd: shadowProj, session_id: 's-shadow' }).stdout.trim());
    assert.strictEqual(stopAfterFollowUp.decision, 'block', 'Stop guard must still block after follow-up prompt');
    assert.ok(stopAfterFollowUp.reason.includes('phase=review'), `Expected phase=review block, got ${stopAfterFollowUp.reason}`);

    // Direct lookup & konohaMarkSessionActive ranking when a newer synthetic sess:* record exists alongside blank-sid task:*
    const lookupProj = path.join(tmpBase, 'proj_lookup');
    const lookupTask = path.join(tmpBase, 'task_lookup');
    fs.mkdirSync(lookupProj, { recursive: true });
    fs.mkdirSync(lookupTask, { recursive: true });
    saveWorkflowStatus(lookupTask, { project_path: lookupProj, session_id: '', phase: 'execute', status: 'in_progress', tasks: [] });
    const storePreLookup = JSON.parse(fs.readFileSync(sessionsFile, 'utf8'));
    const normLookupProj = (process.platform === 'win32' ? path.resolve(lookupProj).toLowerCase() : path.resolve(lookupProj)).replace(/\\/g, '/');
    storePreLookup.sessions[`sess:${normLookupProj}::s-lookup`] = {
      key: `sess:${normLookupProj}::s-lookup`,
      project_path: normLookupProj,
      session_id: 's-lookup',
      task_dir: '',
      phase: 'active',
      status: 'active',
      spawn_pending: false,
      awaiting_human: false,
      completed: false,
      pending_agents: [],
      active_child_dispatches: 0,
      last_child_started_at: 0,
      updated_at: Date.now() + 60000
    };
    fs.writeFileSync(sessionsFile, JSON.stringify(storePreLookup, null, 2));

    const stopOnLookup = JSON.parse(runHook(claudeStopScript, { cwd: lookupProj, session_id: 's-lookup' }).stdout.trim());
    assert.strictEqual(stopOnLookup.decision, 'block', 'Lookup must prefer real task:* over newer synthetic sess:*');
    assert.ok(stopOnLookup.reason.includes('phase=execute'), `Expected phase=execute block, got ${stopOnLookup.reason}`);

    const helperProbeScript = path.join(hookBinDir, 'probe_workflow_helper.js');
    fs.writeFileSync(
      helperProbeScript,
      `const fs = require('fs'); const path = require('path'); const os = require('os');\n${buildWorkflowHookHelperSource()}\nkonohaMarkSessionActive(process.argv[2], process.argv[3]);\nprocess.stdout.write(JSON.stringify(konohaFindActiveWorkflow(process.argv[2], process.argv[3], '')) + '\\n');\n`,
      'utf8'
    );
    const probeRes = spawnSync(process.execPath, [helperProbeScript, lookupProj, 's-lookup'], { encoding: 'utf8', env: cleanHookEnv });
    assert.strictEqual(probeRes.status, 0, `Helper probe failed: ${probeRes.stderr}`);
    const chosenWf = JSON.parse(probeRes.stdout.trim());
    assert.strictEqual(chosenWf.phase, 'execute', 'konohaMarkSessionActive + konohaFindActiveWorkflow must retain active task:* workflow');
    assert.strictEqual(Boolean(chosenWf.task_dir), true, 'Chosen workflow must have real task_dir');

    // Cross-harness enforcement: expanded /konoha prompt, mandatory RTK, Cursor lifecycle hook, and live reminders
    assert.strictEqual(
      isKonohaInvocationPrompt('Run the Konoha workflow for: debug telegram'),
      true,
      'Expanded /konoha slash-command prompt must activate Konoha session enforcement'
    );
    assert.strictEqual(checkCommandGuardrails('git status'), null, 'Default guardrail mode preserves non-RTK compatibility');
    const rtkViol = checkCommandGuardrails('git status', { requireRtk: true });
    assert.ok(rtkViol && rtkViol.category === 'rtk-required', 'Strict RTK mode must block raw git status');
    assert.strictEqual(checkCommandGuardrails('rtk git status', { requireRtk: true }), null, 'Strict RTK mode must allow rtk git status');

    const claudeRtkBashScript = path.join(hookBinDir, 'konoha-bash-guard-rtk.js');
    fs.writeFileSync(claudeRtkBashScript, buildClaudeCodeBashGuardSource(), 'utf8');
    const rawGitClaude = JSON.parse(
      runHook(claudeRtkBashScript, {
        tool_name: 'Bash',
        tool_input: { command: 'git status' },
        cwd: lookupProj,
        session_id: 's-lookup'
      }).stdout.trim()
    );
    assert.strictEqual(rawGitClaude.decision, 'block', 'Claude bash guard must block raw git status in Konoha sessions');
    assert.match(rawGitClaude.reason, /rtk/i);
    assert.strictEqual(
      runHook(claudeRtkBashScript, {
        tool_name: 'Bash',
        tool_input: { command: 'rtk git status' },
        cwd: lookupProj,
        session_id: 's-lookup'
      }).stdout.trim(),
      '',
      'Claude bash guard must allow rtk git status'
    );

    const rawGitCc = JSON.parse(
      runHook(ccBlockerScript, {
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_input: { command: 'npm test' },
        cwd: lookupProj,
        session_id: 's-lookup'
      }).stdout.trim()
    );
    assert.strictEqual(rawGitCc.hookSpecificOutput.permissionDecision, 'deny', 'Command Code blocker must enforce rtk prefix');

    const ccUserPromptRes = spawnSync(process.execPath, [reminderHookPath], {
      input: JSON.stringify({ prompt: 'Run the Konoha workflow for: audit auth', cwd: lookupProj, session_id: 's-cc-prompt' }),
      encoding: 'utf8',
      env: { ...cleanHookEnv, COMMANDCODE_HOOK_EVENT: 'UserPromptSubmit' }
    });
    assert.strictEqual(ccUserPromptRes.status, 0);
    const ccPromptOut = JSON.parse(ccUserPromptRes.stdout.trim());
    assert.strictEqual(ccPromptOut.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
    assert.match(ccPromptOut.hookSpecificOutput.additionalContext, /rtk/i);
    assert.match(ccPromptOut.hookSpecificOutput.additionalContext, /aislop_scan/i);
    assert.match(ccPromptOut.hookSpecificOutput.additionalContext, /spawn_pending/i);

    const cursorHookScript = path.join(hookBinDir, 'konoha-cursor-hook.js');
    fs.writeFileSync(cursorHookScript, buildCursorEnforcementHookSource(), 'utf8');
    const cursorProj = path.join(tmpBase, 'proj_cursor');
    fs.mkdirSync(cursorProj, { recursive: true });
    const cursorSubmit = JSON.parse(
      runHook(cursorHookScript, {
        hook_event_name: 'beforeSubmitPrompt',
        prompt: 'Run the Konoha workflow for: build api',
        cwd: cursorProj,
        conversation_id: 'cur-1'
      }).stdout.trim()
    );
    assert.strictEqual(cursorSubmit.continue, true);
    assert.match(cursorSubmit.additional_context, /KONOHA|konoha/i);
    assert.match(cursorSubmit.additional_context, /aislop_scan/i);

    const cursorRawShell = JSON.parse(
      runHook(cursorHookScript, {
        hook_event_name: 'beforeShellExecution',
        command: 'git diff',
        cwd: cursorProj,
        conversation_id: 'cur-1'
      }).stdout.trim()
    );
    assert.strictEqual(cursorRawShell.permission, 'deny', 'Cursor hook must block raw git diff without rtk');
    const cursorRtkShell = JSON.parse(
      runHook(cursorHookScript, {
        hook_event_name: 'beforeShellExecution',
        command: 'rtk git diff',
        cwd: cursorProj,
        conversation_id: 'cur-1'
      }).stdout.trim()
    );
    assert.strictEqual(cursorRtkShell.permission, 'allow', 'Cursor hook must allow rtk git diff');

    const cursorReadDeny = JSON.parse(
      runHook(cursorHookScript, {
        hook_event_name: 'beforeReadFile',
        file_path: path.join(cursorProj, 'src', 'index.ts'),
        cwd: cursorProj,
        conversation_id: 'cur-1'
      }).stdout.trim()
    );
    assert.strictEqual(cursorReadDeny.permission, 'deny', 'Cursor hook must deny native file reads in Konoha sessions');

    const openCodeSrc = buildOpenCodePluginSource();
    assert.ok(openCodeSrc.includes('experimental.chat.system.transform'), 'OpenCode plugin must inject live workflow reminder');
    assert.ok(openCodeSrc.includes('requireRtk: true'), 'OpenCode plugin must enforce RTK prefix');
    assert.ok(openCodeSrc.includes('options?: { requireRtk?: boolean }'), 'OpenCode plugin must type checkCommandGuardrails 2nd options param (no TS2554)');

    const piSrc = buildPiBlockerExtensionSource();
    assert.ok(piSrc.includes('KONOHA_LIVE_WORKFLOW_REMINDER'), 'Pi extension must inject live workflow reminder');
    assert.ok(piSrc.includes('requireRtk: true'), 'Pi extension must enforce RTK prefix');
    assert.ok(piSrc.includes('options?: { requireRtk?: boolean }'), 'Pi extension must type checkCommandGuardrails 2nd options param (no TS2554)');
    assert.ok(!piSrc.includes('pi.on("before_agent_start", (event: unknown) => {\n    onPromptEvent(event)'), 'Pi before_agent_start must not reset settleRetryCount');

    const ompSrc = buildOmpBlockerExtensionSource();
    assert.ok(ompSrc.includes('KONOHA_LIVE_WORKFLOW_REMINDER'), 'OMP extension must inject live workflow reminder');
    assert.ok(ompSrc.includes('requireRtk: true'), 'OMP extension must enforce RTK prefix');
    assert.ok(ompSrc.includes('options?: { requireRtk?: boolean }'), 'OMP extension must type checkCommandGuardrails 2nd options param (no TS2554)');
    assert.ok(!ompSrc.includes('pi.on("before_agent_start", (event: unknown) => {\n    onPromptEvent(event)'), 'OMP before_agent_start must not reset stopRetryCount');

    console.log('PASS: test_ownership_and_hook_scoping.js');
  } finally {
    if (prevKonohaHome === undefined) delete process.env.KONOHA_HOME;
    else process.env.KONOHA_HOME = prevKonohaHome;
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
}

runTests();
