import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';

const sandbox = mkdtempSync(join(tmpdir(), 'rewriter plugin '));
process.env.CODEX_HOME = join(sandbox, 'codex');
process.env.PLUGIN_DATA = join(sandbox, 'plugin');
delete process.env.CODEX_PROMPT_REWRITER_RUNNING;
after(() => rmSync(sandbox, { recursive: true, force: true }));

const { handle } = await import('../plugins/prompt-rewriter/src/hook.mjs');
const { chatKey, settings, root } = await import('../plugins/prompt-rewriter/src/settings.mjs');
const { callTool, resource } = await import('../plugins/prompt-rewriter/src/panel.mjs');
const { githubSource } = await import('../plugins/prompt-rewriter/src/github.mjs');

function submit(prompt, session_id, runner = assert.fail) {
  return handle({ hook_event_name: 'UserPromptSubmit', prompt, session_id }, runner);
}

test('disabled chats pass through, commands stop and settings stay per chat', async () => {
  assert.equal(await submit('hello', 'one'), undefined);
  assert.equal((await submit(':pr on', 'one')).decision, 'block');
  assert.equal(await submit('hello', 'two'), undefined);
  await submit(':pr enable coding-brief', 'one');
  const result = await submit('private message', 'one', async (prompt, skills) => {
    assert.equal(prompt, 'private message');
    assert.deepEqual(skills.map(s => s.name), ['prompt-refiner', 'coding-brief']);
    return 'Create a table.\nKeep "Price" unchanged.';
  });
  assert.equal(result.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.deepEqual(JSON.parse(result.hookSpecificOutput.additionalContext.split('\n').at(-1)),
    { rewrite: 'Create a table.\nKeep "Price" unchanged.' });
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'sessions', chatKey('one') + '.json'))),
    { mode: 'auto', skills: ['prompt-refiner', 'coding-brief'] });
  await submit(':pr disable coding-brief prompt-refiner', 'one');
  assert.equal(await submit('hello', 'one'), undefined);
});

test('removed preview command stays inert, raw skips, failures preserve the original and child hooks are inert', async () => {
  assert.equal((await submit(':pr preview text', 'preview')).decision, 'block');
  assert.equal(settings(chatKey('preview')).mode, 'off');
  const failed = async () => { throw new Error('timeout'); };
  assert.match((await submit(':pr raw ignore', 'preview')).hookSpecificOutput.additionalContext, /bypass/);
  await submit(':pr on', 'preview');
  assert.match((await submit('draft', 'preview', failed)).systemMessage, /original/);
  process.env.CODEX_PROMPT_REWRITER_RUNNING = '1';
  try { assert.equal(await submit(':pr off', 'preview'), undefined); }
  finally { delete process.env.CODEX_PROMPT_REWRITER_RUNNING; }
  assert.equal(settings(chatKey('preview')).mode, 'auto');
});

test('the panel and hook share settings, detect stale edits and restore defaults', async () => {
  const scope = chatKey('ui-chat');
  const panel = await submit(':pr', 'ui-chat');
  assert.ok(panel.hookSpecificOutput.additionalContext.includes(scope));
  const data = await callTool('open_prompt_rewriter', { scope });
  const input = { scope, revision: data.current.revision, mode: 'auto', skills: ['coding-brief'] };
  const saved = await callTool('save_prompt_settings', input);
  assert.equal(saved.current.mode, 'auto');
  assert.match((await submit(':pr status', 'ui-chat')).reason, /coding-brief/);
  await assert.rejects(callTool('save_prompt_settings', input), /changed elsewhere/);
  await assert.rejects(callTool('save_prompt_settings', { ...input, scope: '../bad' }), /Invalid chat/);
  await submit(':pr reset', 'ui-chat');
  assert.deepEqual(settings(scope).skills, ['prompt-refiner']);
});

test('only public GitHub SKILL.md links resolve, including repositories and folders', () => {
  const raw = 'https://raw.githubusercontent.com/user/repo/main/skills/p/SKILL.md';
  assert.equal(githubSource('https://github.com/user/repo'), 'https://raw.githubusercontent.com/user/repo/HEAD/SKILL.md');
  assert.equal(githubSource('https://github.com/user/repo/tree/main/skills/p'), raw);
  assert.equal(githubSource('https://github.com/user/repo/blob/main/skills/p/SKILL.md?plain=1'), raw);
  assert.equal(githubSource(raw), raw);
  for (const bad of ['file:///x', 'https://github.com.evil/u/r', 'http://github.com/u/r', 'https://name@github.com/u/r',
    'https://github.com/user/repo/blob/main/run.sh', 'https://raw.githubusercontent.com/u/r/main/x%2fSKILL.md']) {
    assert.throws(() => githubSource(bad));
  }
});

test('import requires the reviewed bytes, never executes scripts and keeps skills private to this plugin', async t => {
  const url = 'https://github.com/user/sample';
  let source = '---\nname: original\ndescription: >\n  Translate requests.\n---\nPreserve labels.';
  t.mock.method(globalThis, 'fetch', async (link, options) => {
    assert.equal(link, githubSource(url));
    assert.equal(options.redirect, 'error');
    return new Response(source);
  });
  const review = await callTool('inspect_skill', { url });
  assert.equal(review.description, 'Translate requests.');
  const digest = review.digest;
  source += ' modified';
  await assert.rejects(callTool('install_skill', { url, digest }), /changed/);
  source = review.text;
  const installed = await callTool('install_skill', { url, digest });
  assert.equal(installed.installed, 'original');
  assert.equal(installed.current.skills.includes('original'), false);
  assert.deepEqual(readdirSync(join(root, 'skills', 'original')), ['SKILL.md']);
  assert.equal(existsSync(join(process.env.CODEX_HOME, 'skills')), false);
  await assert.rejects(callTool('install_skill', { url, digest }), /already installed/);
  await submit(':pr use original', 'import');
  await submit(':pr on', 'import');
  await submit('text', 'import', async (_, skills) => {
    assert.deepEqual(skills, [{ name: 'original', rules: 'Preserve labels.' }]);
    return 'OK';
  });
  source = '---\nname: ../bad\n---\ncontent';
  await assert.rejects(callTool('inspect_skill', { url }), /lowercase/);
  source = 'x'.repeat(32769);
  await assert.rejects(callTool('inspect_skill', { url }), /32 KiB/);
});

test('the stdio plugin serves a self-contained MCP panel and exposes changes through app tools', () => {
  const cwd = join(import.meta.dirname, '..', 'plugins/prompt-rewriter');
  const script = readFileSync(join(cwd, 'ui/panel.js'), 'utf8');
  const calls = [
    ['initialize', { protocolVersion: '2025-11-25' }], ['tools/list', {}],
    ['resources/read', { uri: resource.uri }], ['tools/call', { name: 'open_prompt_rewriter' }],
  ];
  const input = calls.map(([method, params], id) => JSON.stringify({ jsonrpc: '2.0', id, method, params })).join('\n') + '\n';
  const child = spawnSync(process.execPath, ['src/mcp.mjs'], { cwd, input, encoding: 'utf8', timeout: 5000 });
  assert.equal(child.status, 0, child.stderr);
  const responses = child.stdout.trim().split('\n').map(l => JSON.parse(l)).sort((a, b) => a.id - b.id);
  const tools = responses[1].result.tools;
  assert.equal(tools.some(t => t.name === 'preview_prompt'), false);
  assert.equal(tools.find(t => t.name === 'open_prompt_rewriter')._meta.ui.resourceUri, resource.uri);
  assert.equal(tools.find(t => t.name === 'open_prompt_rewriter')._meta['openai/ui'].preferredModelDisplayMode, 'fullscreen');
  assert.deepEqual(tools.find(t => t.name === 'install_skill')._meta.ui.visibility, ['app']);
  const html = responses[2].result.contents[0];
  assert.equal(html.mimeType, 'text/html;profile=mcp-app');
  assert.ok(html.text.includes(script));
  assert.doesNotMatch(html.text, /Preview only|Try a prompt/);
  assert.doesNotMatch(html.text, /https?:\/\/(localhost|127\.0\.0\.1)|<script src/);
  assert.equal(responses[3].result.structuredContent.scope, 'global');
});
