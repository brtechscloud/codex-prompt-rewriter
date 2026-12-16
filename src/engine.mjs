import { spawn, spawnSync } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, delimiter, isAbsolute, join, relative, sep } from 'node:path';

const windows = process.platform === 'win32';
const maxText = 16 * 1024;
const timeoutMs = 35_000;

function isFile(path) {
  try { return statSync(path).isFile(); } catch { return false; }
}

// Resolve executables before changing directory. A project can contain a
// codex.exe or node_modules/.bin/codex that must never receive user prompts.
export function cliEnvironment() {
  const project = realpathSync(process.cwd());
  const dirs = (process.env.PATH || '').split(delimiter).filter(dir => {
    if (!isAbsolute(dir)) return false;
    try {
      const rel = relative(project, realpathSync(dir));
      return isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep);
    } catch { return false; }
  });
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(path|node_options|node_path|codex_(session_id|thread_id|tool_call_id|app_tools_pipe_path))$/i.test(key)) delete env[key];
  }
  env.PATH = dirs.join(delimiter);

  const runtime = env.CODEX_APP_RUNTIME_CLI_PATH;
  const candidates = dirs.flatMap(dir => windows
    ? [join(dir, 'codex.exe'), join(dir, 'node_modules/@openai/codex/bin/codex.js')]
    : [join(dir, 'codex')]);
  if (runtime && isAbsolute(runtime)) candidates.unshift(runtime);
  const path = candidates.find(isFile);
  if (!path) throw new Error('Codex CLI not found. Install Codex and check your PATH.');
  // npm on Windows uses a .cmd shim. Start its JS entry directly, without cmd.exe.
  const command = basename(path) === 'codex.js' ? [process.execPath, path] : [path];
  return { command, env };
}

function stop(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  // A package manager launcher can have a native child that holds stdout open.
  if (windows) {
    spawnSync(join(process.env.SystemRoot || 'C:\\Windows', 'System32/taskkill.exe'),
      ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 1500 });
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* Already stopped. */ }
  }
  child.kill('SIGKILL');
}

function run({ command: [binary, ...prefix], env }, args, input, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, [...prefix, ...args], {
      cwd, env: { ...env, CODEX_PROMPT_REWRITER_RUNNING: '1' },
      windowsHide: true, detached: !windows, stdio: ['pipe', 'pipe', 'ignore'],
    });
    const chunks = [];
    let size = 0;
    let aborted = false;
    const timer = setTimeout(() => abort('Codex rewrite timed out.'), timeoutMs);
    function abort(message) {
      if (aborted) return;
      aborted = true;
      clearTimeout(timer);
      reject(new Error(message));
      child.stdout.destroy();
      child.stdin.destroy();
      stop(child);
    }
    child.once('error', () => abort('Could not launch Codex CLI.'));
    child.stdin.once('error', () => abort('Could not send input to Codex CLI.'));
    child.stdout.once('error', () => abort('Could not read the Codex response.'));
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > 128 * 1024) return abort('Codex returned too much data.');
      chunks.push(chunk);
    });
    child.once('close', code => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error('Codex rewrite failed. Check your Codex login and model.'));
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    child.stdin.end(input);
  });
}

function parseOutput(stdout) {
  let value;
  try { value = JSON.parse(stdout); } catch { /* Never echo model output in errors. */ }
  if (typeof value?.rewrite !== 'string' || Object.keys(value).length !== 1 ||
      !value.rewrite.trim() || Buffer.byteLength(value.rewrite) > maxText ||
      /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(value.rewrite)) {
    throw new Error('Codex returned an invalid rewrite.');
  }
  return value.rewrite.trim();
}

export async function rewrite(prompt, skills) {
  if (process.env.CODEX_PROMPT_REWRITER_RUNNING === '1') throw new Error('Recursive rewrite prevented.');
  if (typeof prompt !== 'string' || !prompt.trim() || Buffer.byteLength(prompt) > maxText) {
    throw new Error('Enter a nonempty prompt of at most 16 KiB.');
  }
  if (!Array.isArray(skills) || skills.some(s => typeof s?.name !== 'string' || typeof s.rules !== 'string')) {
    throw new Error('Invalid rewrite skill.');
  }
  const selected = skills.map(({ name, rules }) => ({ name, rules }));
  if (Buffer.byteLength(JSON.stringify(selected)) > 32 * 1024) {
    throw new Error('Selected rewrite skills exceed 32 KiB.');
  }
  const model = process.env.CODEX_PROMPT_REWRITER_MODEL;
  if (model && !/^[a-z0-9][a-z0-9._:/-]{0,127}$/i.test(model)) throw new Error('Invalid rewrite model.');
  const args = [
    'exec', '--ignore-user-config', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only',
    '--disable', 'hooks', '--disable', 'apps', '--disable', 'plugins', '--disable', 'shell_tool',
    '-c', 'web_search="disabled"', '-c', 'project_doc_max_bytes=0', '-c', 'model_reasoning_effort="low"',
    '-c', 'features.image_generation=false', '-c', 'features.browser_use=false', '-c', 'features.multi_agent=false',
    '-c', 'model_instructions_file=' + JSON.stringify(join(import.meta.dirname, 'instructions.md')),
    '--output-schema', join(import.meta.dirname, 'output.schema.json'),
    ...(model ? ['--model', model] : []), '--color', 'never', '-',
  ];
  const cli = cliEnvironment();
  const input = JSON.stringify({ prompt, skills: selected });
  const cwd = await mkdtemp(join(tmpdir(), 'codex-rewrite-')).catch(() => {
    throw new Error('Could not create a temporary rewrite directory.');
  });
  try {
    return parseOutput(await run(cli, args, input, cwd));
  } finally {
    await rmdir(cwd).catch(() => {});
  }
}
