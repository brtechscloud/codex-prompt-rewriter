import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

// Exercise the actual embedded script over the MCP Apps message boundary.
// This minimal host has no browser APIs for storage, networking or navigation.
test('panel initializes in the chat scope and saves only fields declared by the tool', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'panel-host-'));
  process.env.PLUGIN_DATA = dir;
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { callTool, tools } = await import('../plugins/prompt-rewriter/src/panel.mjs');
  const scope = 'c'.repeat(64);
  const initial = await callTool('open_prompt_rewriter', { scope });
  const element = () => ({
    classList: { toggle() {} }, children: [], value: '', setAttribute(name, value) { this[name] = value; },
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren() { this.children = []; },
    addEventListener(event, fn) { this[event] = fn; },
  });
  const fields = new Map();
  const get = id => {
    if (!fields.has(id)) fields.set(id, element());
    return fields.get(id);
  };
  const window = element();
  const document = { getElementById: get, createElement: element, querySelectorAll: () => [] };
  const sent = [];
  const parent = { postMessage: message => sent.push(structuredClone(message)) };
  const receive = async data => {
    window.message({ source: parent, data: { jsonrpc: '2.0', ...data } });
    await new Promise(resolve => setImmediate(resolve));
  };
  const js = readFileSync(new URL('../plugins/prompt-rewriter/ui/panel.js', import.meta.url), 'utf8');
  runInNewContext(js, { window, document, parent, structuredClone, setTimeout: () => 1, clearTimeout() {} });
  assert.equal(sent[0].method, 'ui/initialize');
  await receive({ id: sent[0].id, result: {} });
  assert.equal(sent[1].method, 'ui/notifications/initialized');
  assert.deepEqual(sent[2].params, { width: 400, height: 660 });
  const display = displayMode => receive({ method: 'ui/notifications/host-context-changed', params: { displayMode } });
  await display('inline');
  assert.equal(get('panel').hidden, true);
  await display('fullscreen');
  assert.equal(get('panel').hidden, false);
  await receive({ method: 'ui/notifications/tool-result', params: { structuredContent: initial } });
  assert.equal(get('scope').value, 'chat');
  assert.equal(get('save').disabled, true);
  get('toggle').onclick();
  assert.equal(get('editor').hidden, true);
  assert.equal(get('toggle')['aria-label'], 'Show settings');
  get('toggle').onclick();
  assert.equal(get('editor').hidden, false);
  get('mode').onchange({ target: { value: 'auto' } });
  const extra = get('skills').children.map(row => row.children[0]).find(box => !box.checked);
  extra.checked = true;
  extra.change();
  assert.equal(get('save').disabled, false);
  get('save').onclick();
  const req = sent.at(-1);
  assert.equal(req.method, 'tools/call');
  const { name, arguments: args } = req.params;
  assert.equal(name, 'save_prompt_settings');
  const schema = tools.find(tool => tool.name === name).inputSchema;
  assert.deepEqual(Object.keys(args).sort(), Object.keys(schema.properties).sort());
  assert.equal(args.scope, scope);
  assert.deepEqual(args.skills, ['prompt-refiner', 'coding-brief']);
  const result = await callTool(name, args);
  await receive({ id: req.id, result: { structuredContent: result } });
  assert.equal(get('save').disabled, true);
  assert.match(get('status').textContent, /Saved/);
  assert.equal(result.current.mode, 'auto');
  assert.equal(result.defaults.mode, 'off');
});
