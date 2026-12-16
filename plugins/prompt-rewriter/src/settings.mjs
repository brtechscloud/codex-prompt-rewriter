import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

// Codex passes PLUGIN_DATA to both the command hook and the MCP server.
// The stdio server may not inherit CODEX_HOME when using a non-default profile.
const home = resolve(process.env.CODEX_HOME || join(homedir(), '.codex'));
export const root = resolve(process.env.PLUGIN_DATA || join(home, 'prompt-rewriter'));
export const modes = ['off', 'auto'];
const initial = { mode: 'off', skills: ['prompt-refiner'] };
const validName = /^[a-z0-9][a-z0-9-]{0,62}$/;
const digest = value => createHash('sha256').update(value).digest('hex');

export function chatKey(sessionId) {
  if (typeof sessionId !== 'string' || !sessionId) throw new Error('Missing Codex session ID.');
  return digest(sessionId);
}

function settingsPath(scope) {
  if (scope === 'global') return join(root, 'defaults.json');
  if (typeof scope !== 'string' || !/^[a-f0-9]{64}$/.test(scope)) throw new Error('Invalid chat scope.');
  return join(root, 'sessions', scope + '.json');
}

export function atomicWrite(file, text) {
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temp, text, { flag: 'wx', mode: 0o600 });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

function validate({ mode, skills }) {
  if (!modes.includes(mode) || !Array.isArray(skills) || skills.length > 32 ||
      !skills.every(name => typeof name === 'string' && validName.test(name)) ||
      new Set(skills).size !== skills.length) {
    throw new Error('Invalid mode or skill selection.');
  }
  return { mode, skills };
}

export function settings(scope) {
  const file = settingsPath(scope);
  const inherited = !existsSync(file);
  const value = inherited ? (scope === 'global' ? initial : settings('global'))
    : JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  const config = validate(value.mode === 'preview' ? { ...value, mode: 'off' } : value);
  return { ...config, inherited, revision: digest(JSON.stringify([scope, inherited, config])) };
}

export function parseSkill(input) {
  const text = input.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();
  const meta = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text);
  const header = meta?.[1] || '';
  const name = header.match(/^name:[ \t]*["']?([\w-]+)["']?[ \t]*$/m)?.[1];
  const summary = header.match(/^description:[ \t]*([^\n]*(?:\n[ \t]+[^\n]+)*)/m)?.[1];
  const cleaned = summary?.replace(/^[>|][-+]?\s*/, '').replace(/\s+/g, ' ').trim() || 'Custom prompting skill';
  const description = cleaned.length <= 135 ? cleaned :
    cleaned.match(/^.{25,135}?[.!?](?=\s)/)?.[0] || cleaned.slice(0, 130).replace(/\s+\S*$/, '') + '…';
  return { name, description, rules: text.slice(meta?.[0].length || 0).trim() };
}

// Only explicit user skills and the bundled examples are discoverable. Never scan the current project.
export function catalog() {
  const byName = new Map();
  for (const [dir, custom] of [[join(import.meta.dirname, '..', 'library'), false], [join(root, 'skills'), true]]) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !validName.test(entry.name)) continue;
      const path = join(dir, entry.name, 'SKILL.md');
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (!stat?.isFile() || stat.size > 32768) continue;
      const { rules, description } = parseSkill(readFileSync(path, 'utf8'));
      if (!rules) continue;
      byName.set(entry.name, { name: entry.name, description, rules, custom });
    }
  }
  return [...byName.values()];
}

export function selectSkills(names, available = catalog()) {
  return names.map(name => {
    const found = available.find(item => item.name === name);
    if (!found) throw new Error('Unknown or unavailable skill. Use :pr list to see installed skills.');
    return { name: found.name, rules: found.rules };
  });
}

export function save(scope, changes, revision) {
  const file = settingsPath(scope);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (scope !== 'global') mkdirSync(join(root, 'sessions'), { recursive: true, mode: 0o700 });
  if (revision !== undefined && revision !== settings(scope).revision) {
    throw new Error('Settings changed elsewhere. Reload before saving.');
  }
  if (changes === null) {
    rmSync(file, { force: true });
  } else {
    const next = validate(changes);
    if (next.mode !== 'off' && !next.skills.length) throw new Error('Choose a skill or switch rewriting off.');
    if (next.mode !== 'off') selectSkills(next.skills);
    atomicWrite(file, JSON.stringify(next, null, 2) + '\n');
  }
  return settings(scope);
}

export function snapshot(scope) {
  return {
    scope, current: settings(scope), defaults: settings('global'),
    available: catalog().map(({ name, description, custom }) => ({ name, description, custom })),
  };
}
