import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { catalog, parseSkill, root } from './settings.mjs';

const invalid = 'Use a public GitHub HTTPS link to a repository, skill folder or SKILL.md file.';
const maxBytes = 32 * 1024;

export function githubSource(input) {
  if (typeof input !== 'string' || input.length > 1500) throw new Error(invalid);
  let link;
  try { link = new URL(input.trim()); } catch { throw new Error(invalid); }
  if (link.protocol !== 'https:' || link.username || link.password || link.port ||
      !['github.com', 'raw.githubusercontent.com'].includes(link.hostname)) throw new Error(invalid);
  const parts = link.pathname.replace(/\/$/, '').slice(1).split('/');
  if (parts.length < 2 || parts.some(p => !/^(?:[\w.-]|%20)+$/.test(p) || p === '.' || p === '..')) {
    throw new Error(invalid);
  }
  const [owner, repo, ...path] = parts;
  if (link.hostname === 'github.com') {
    const type = path.shift();
    if (!type) path.push('HEAD');
    else if (!path.length || !['tree', 'blob'].includes(type)) throw new Error(invalid);
    if (type !== 'blob') path.push('SKILL.md');
  }
  if (path.length < 2 || path.at(-1) !== 'SKILL.md') throw new Error(invalid);
  return `https://raw.githubusercontent.com/${owner}/${repo}/${path.join('/')}`;
}

export async function inspectSkill(url) {
  const source = githubSource(url);
  const response = await fetch(source, { redirect: 'error', signal: AbortSignal.timeout(10000) })
    .catch(() => { throw new Error('GitHub is unavailable. Check your connection and try again.'); });
  if (!response.ok) throw new Error('SKILL.md was not found. Paste the GitHub link to its file or folder.');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('SKILL.md exceeds the 32 KiB limit.');
    chunks.push(chunk);
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  const { name, description, rules } = parseSkill(text);
  if (!rules || !name || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(name) ||
      /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name) || text.includes('\0')) {
    throw new Error('Expected a non-empty SKILL.md with a lowercase name in its front matter.');
  }
  const digest = createHash('sha256').update(text).digest('hex');
  return { source, name, description, digest, text, installed: catalog().some(s => s.name === name) };
}

export async function installSkill(url, digest) {
  const skill = await inspectSkill(url);
  if (skill.digest !== digest) throw new Error('The skill changed. Review it again before installing.');
  if (skill.installed) throw new Error('A skill with this name is already installed.');
  const parent = join(root, 'skills');
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (!lstatSync(parent).isDirectory()) throw new Error('Invalid skill directory.');
  const path = join(parent, skill.name);
  mkdirSync(path, { mode: 0o700 });
  writeFileSync(join(path, 'SKILL.md'), skill.text, { flag: 'wx', mode: 0o600 });
  return { name: skill.name };
}
