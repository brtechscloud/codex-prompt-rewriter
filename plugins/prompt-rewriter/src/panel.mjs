import { readFileSync } from 'node:fs';
import { rewrite } from './engine.mjs';
import { inspectSkill, installSkill } from './github.mjs';
import { modes, save, selectSkills, snapshot } from './settings.mjs';

export const resource = {
  uri: 'ui://prompt-rewriter/settings-v2.html',
  name: 'Prompt Rewriter settings',
  mimeType: 'text/html;profile=mcp-app',
};

export function html() {
  const read = file => readFileSync(new URL('../ui/' + file, import.meta.url), 'utf8');
  return read('index.html').replace('/* styles */', () => read('panel.css'))
    .replace('/* behavior */', () => read('panel.js'));
}

const scope = { type: 'string', pattern: '^(global|[0-9a-f]{64})$' };
const skills = { type: 'array', uniqueItems: true, maxItems: 32, items: { type: 'string' } };
const schema = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });
const hints = { destructiveHint: false, openWorldHint: false };
const appOnly = { ui: { visibility: ['app'] }, 'openai/widgetAccessible': true };

export const tools = [
  ...['inspect_skill', 'install_skill'].map(name => ({
    name,
    title: name === 'inspect_skill' ? 'Review GitHub skill' : 'Install in Prompt Rewriter',
    description: 'Read one public GitHub SKILL.md. Installation only writes the reviewed Markdown into Prompt Rewriter.',
    inputSchema: schema({ url: { type: 'string' }, digest: { type: 'string' }, scope },
      name === 'inspect_skill' ? ['url'] : ['url', 'digest']),
    annotations: { openWorldHint: true, readOnlyHint: name === 'inspect_skill', destructiveHint: false },
    _meta: appOnly,
  })),
  {
    name: 'open_prompt_rewriter',
    title: 'Prompt Rewriter',
    description: 'Open Prompt Rewriter in the native Codex side panel only when the user asks for it or sends :pr. Use the scope supplied by its hook, or omit it to view global defaults.',
    inputSchema: schema({ scope }, []),
    annotations: { ...hints, readOnlyHint: true },
    _meta: {
      ui: { resourceUri: resource.uri },
      'openai/ui': { preferredModelDisplayMode: 'fullscreen' },
      'openai/outputTemplate': resource.uri,
    },
  },
  {
    name: 'save_prompt_settings',
    title: 'Save Prompt Rewriter settings',
    description: 'Save the mode and ordered skill selection from the settings panel. Reset restores inherited values.',
    inputSchema: schema({
      scope, revision: { type: 'string' }, mode: { type: 'string', enum: modes }, skills, reset: { type: 'boolean' },
    }, ['scope', 'revision', 'mode', 'skills']),
    annotations: { ...hints, readOnlyHint: false },
    _meta: appOnly,
  },
  {
    name: 'preview_prompt',
    title: 'Preview prompt rewrite',
    description: 'Use Codex once to preview an explicit test string, without running the request or changing settings.',
    inputSchema: schema({ prompt: { type: 'string' }, skills }, ['prompt', 'skills']),
    annotations: { ...hints, readOnlyHint: true },
    _meta: appOnly,
  },
];

export async function callTool(name, args = {}) {
  const scope = args.scope ?? 'global';
  if (name === 'inspect_skill') return inspectSkill(args.url);
  if (name === 'install_skill') {
    const installed = await installSkill(args.url, args.digest);
    return { ...snapshot(scope), installed: installed.name };
  }
  if (name === 'preview_prompt') {
    if (typeof args.prompt !== 'string' || !args.prompt.trim() || !Array.isArray(args.skills) ||
        !args.skills.length || args.skills.length > 32) throw new Error('Enter a prompt and select at least one skill.');
    return { text: await rewrite(args.prompt, selectSkills(args.skills)) };
  }
  if (name === 'save_prompt_settings') {
    if (!args.scope || typeof args.revision !== 'string') throw new Error('Reload settings before saving.');
    save(scope, args.reset === true ? null : args, args.revision);
  } else if (name !== 'open_prompt_rewriter') {
    throw new Error('Unknown Prompt Rewriter tool.');
  }
  return snapshot(scope);
}

export function publicError(error) {
  return error?.code || error instanceof SyntaxError || error instanceof TypeError
    ? 'Could not load Prompt Rewriter. Check the installation and settings.' : error.message;
}
