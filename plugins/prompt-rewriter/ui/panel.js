'use strict';
const $ = id => document.getElementById(id);
const pending = new Map();
let number = 0;
let state, draft, reviewed;
let busy = false;

function notify(method, params) {
  parent.postMessage({ jsonrpc: '2.0', method, params }, '*');
}

function rpc(method, params) {
  return new Promise((resolve, reject) => {
    const id = ++number;
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(new Error('Codex did not respond. Open the panel again.'));
    }, 50000);
    pending.set(id, message => {
      clearTimeout(timeout);
      pending.delete(id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    });
    parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*');
  });
}

async function call(name, args) {
  const result = await rpc('tools/call', { name, arguments: args });
  if (result.isError) throw new Error(result.content?.[0]?.text || 'Could not complete the request.');
  return result.structuredContent;
}

function status(message, error = false, target = 'status') {
  $(target).classList.toggle('error', error);
  $(target).textContent = message;
  if (target === 'status') $('reload').hidden = !error;
}

function scope() {
  return $('scope').value === 'global' ? 'global' : state.scope;
}
function saved() {
  return scope() === 'global' ? state.defaults : state.current;
}

const hints = {
  off: 'Codex receives your message as written. Your skill selection is kept.',
  auto: 'Show the rewrite in chat, then continue with the task automatically.',
  preview: 'Show the rewrite and stop. To run an edited prompt, start it with :pr raw.',
};

function update() {
  const changed = draft.mode !== saved().mode || JSON.stringify(draft.skills) !== JSON.stringify(saved().skills);
  const missing = draft.skills.some(name => !state.available.some(s => s.name === name));
  const usable = draft.skills.length > 0 && !missing;
  $('hint').textContent = draft.mode !== 'off' && !usable ? 'Choose at least one installed skill.' : hints[draft.mode];
  $('hint').classList.toggle('error', draft.mode !== 'off' && !usable);
  $('scope').disabled = busy || state.scope === 'global' || changed || $('editor').hidden;
  $('toggle').disabled = busy;
  $('preview').disabled = busy || !usable || !$('prompt').value.trim();
  $('save').disabled = busy || !changed || (!usable && draft.mode !== 'off');
  $('reset').disabled = busy || (saved().inherited && !changed);
  $('reset').textContent = scope() === 'global' ? 'Reset defaults' : 'Use defaults';
  $('inspect').disabled = $('install').disabled = busy;
}

function renderSkills() {
  const area = $('skills');
  area.replaceChildren();
  const names = new Set(state.available.map(s => s.name));
  const groups = [...state.available, ...draft.skills.filter(n => !names.has(n)).map(name => ({
    name, description: 'Unavailable. Deselect or install this skill.',
  }))];
  for (const skill of groups) {
    const label = document.createElement('label');
    label.className = 'skill';
    const title = document.createElement('strong');
    title.textContent = skill.name.split('-').map(x => x.charAt(0).toUpperCase() + x.slice(1)).join(' ');
    const source = document.createElement('em');
    source.textContent = skill.custom ? 'Imported' : '';
    const description = document.createElement('small');
    description.textContent = skill.description;
    const text = document.createElement('span');
    text.append(title, source, description);
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.checked = draft.skills.includes(skill.name);
    check.addEventListener('change', () => {
      if (check.checked) draft.skills.push(skill.name);
      else draft.skills = draft.skills.filter(s => s !== skill.name);
      status('');
      $('result').textContent = '';
      update();
    });
    label.append(check, text);
    area.append(label);
  }
}

function render() {
  draft = structuredClone(saved());
  for (const input of document.querySelectorAll('input[name=mode]')) input.checked = input.value === draft.mode;
  renderSkills();
  $('result').textContent = '';
  $('loading').hidden = true;
  $('editor').hidden = false;
  status('');
  update();
}
function initialize(data) {
  state = data;
  $('scope').value = state.scope === 'global' ? 'global' : 'chat';
  render();
}

async function operation(task, errorTarget = 'status') {
  if (busy) return;
  busy = true;
  $('editor').inert = true;
  status('', false, errorTarget);
  update();
  try { await task(); }
  catch (error) { status(error.message, true, errorTarget); }
  finally { busy = false; $('editor').inert = false; update(); }
}

function saveSettings(reset) {
  operation(async () => {
    const key = scope();
    const { revision, mode, skills } = draft;
    const next = await call('save_prompt_settings', { scope: key, revision, mode, skills, reset });
    state = key === state.scope ? next : await call('open_prompt_rewriter', { scope: state.scope });
    render();
    status(reset ? 'Settings restored.' : 'Saved. Changes apply to the next message.');
  });
}

$('scope').onchange = render;
$('toggle').onclick = () => {
  const hidden = !$('editor').hidden;
  $('editor').hidden = hidden;
  const title = hidden ? 'Show settings' : 'Hide settings';
  $('toggle').title = title;
  $('toggle').setAttribute('aria-label', title);
  $('toggle').setAttribute('aria-expanded', String(!hidden));
  update();
};
$('mode').onchange = e => { draft.mode = e.target.value; status(''); update(); };
$('save').onclick = () => saveSettings(false);
$('reset').onclick = () => saveSettings(true);
$('reload').onclick = () => load(state?.scope);
$('prompt').oninput = () => { $('result').textContent = ''; update(); };
$('preview').onclick = () => operation(async () => {
  $('result').textContent = 'Rewriting with Codex…';
  const data = await call('preview_prompt', { prompt: $('prompt').value, skills: draft.skills });
  $('result').textContent = data.text;
}, 'result');

function toggleImport(open) {
  $('import').hidden = !open;
  $('add').setAttribute('aria-expanded', String(open));
  if (open) $('url').focus();
}
$('add').onclick = () => toggleImport($('import').hidden);
$('url').oninput = () => {
  reviewed = undefined;
  $('inspection').hidden = true;
  status('', false, 'import-status');
};
$('import').onsubmit = event => {
  event.preventDefault();
  operation(async () => {
    $('inspection').hidden = true;
    $('import-status').textContent = 'Reading SKILL.md…';
    reviewed = await call('inspect_skill', { url: $('url').value });
    $('skill-name').textContent = reviewed.name;
    $('instructions').textContent = reviewed.text;
    $('inspection').hidden = false;
    $('install').hidden = reviewed.installed;
    $('import-status').textContent = reviewed.installed ? 'Already installed.' : 'Review these instructions before installing.';
  }, 'import-status');
};
$('install').onclick = () => operation(async () => {
  $('import-status').textContent = 'Installing…';
  const data = await call('install_skill', { url: reviewed.source, digest: reviewed.digest, scope: state.scope });
  state.available = data.available;
  $('url').value = '';
  $('url').oninput();
  toggleImport(false);
  renderSkills();
  status(`Installed ${data.installed}. Select it in the list to use it.`);
}, 'import-status');

async function load(key) {
  try { initialize(await call('open_prompt_rewriter', { scope: key })); }
  catch (error) { $('loading').hidden = true; status(error.message, true); }
}
function hostChanged({ theme, displayMode } = {}) {
  if (theme === 'dark' || theme === 'light') document.documentElement.dataset.theme = theme;
  if (!displayMode) return;
  // The host owns the side tab and its close/reopen controls. Avoid a second form in chat.
  $('panel').hidden = displayMode === 'inline';
  notify('ui/notifications/size-changed', $('panel').hidden ? { height: 1 } : { width: 400, height: 660 });
}
if (parent !== window) {
  window.addEventListener('message', event => {
    const msg = event.data;
    if (event.source !== parent || msg?.jsonrpc !== '2.0') return;
    if (msg.method === 'ui/notifications/tool-result' && msg.params?.structuredContent?.current && !state) {
      initialize(msg.params.structuredContent);
    } else if (msg.method === 'ui/notifications/host-context-changed') {
      hostChanged(msg.params);
    } else if (msg.method === 'ui/resource-teardown') {
      parent.postMessage({ jsonrpc: '2.0', id: msg.id, result: {} }, '*');
    } else if (!msg.method) pending.get(msg.id)?.(msg);
  });
  rpc('ui/initialize', {
    appInfo: { name: 'prompt-rewriter', version: '0.2.1' },
    appCapabilities: {}, protocolVersion: '2026-01-26',
  }).then(host => {
    notify('ui/notifications/initialized', {});
    hostChanged({ displayMode: 'fullscreen', ...host.hostContext });
    setTimeout(() => { if (!state) load(); }, 4000);
  }).catch(error => status(error.message, true));
} else status('Open Prompt Rewriter inside Codex.', true);
