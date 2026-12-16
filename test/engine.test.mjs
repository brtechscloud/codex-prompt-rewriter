import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import test from 'node:test';
import { cliEnvironment, rewrite } from '../plugins/prompt-rewriter/src/engine.mjs';

// Limit PATH to the fixture. Even a failed lookup must not reach a real account.
function fixture(t, body) {
  const root = mkdtempSync(join(tmpdir(), 'rewrite fixture '));
  const script = join(root, process.platform === 'win32' ? 'node_modules/@openai/codex/bin/codex.js' : 'codex');
  mkdirSync(dirname(script), { recursive: true });
  writeFileSync(script, `#!${process.execPath}
    const fs = require('node:fs');
    const input = JSON.parse(fs.readFileSync(0, 'utf8'));
    const reply = rewrite => console.log(JSON.stringify({rewrite}));
    ${body}`, { mode: 0o700 });
  const saved = new Map();
  for (const key of ['CODEX_APP_RUNTIME_CLI_PATH', 'CODEX_PROMPT_REWRITER_RUNNING', 'CODEX_PROMPT_REWRITER_MODEL', 'PATH']) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  process.env.PATH = ['.', process.cwd(), root].join(delimiter);
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { force: true, recursive: true });
  });
  return script;
}

test('one isolated call carries only prompt and ordered editorial rules over stdin', async t => {
  fixture(t, `
    reply(JSON.stringify({
      input, args: process.argv.slice(2), cwd: process.cwd(), files: fs.readdirSync('.'),
      guard: process.env.CODEX_PROMPT_REWRITER_RUNNING, path: process.env.PATH,
    }));
  `);
  process.env.CODEX_PROMPT_REWRITER_MODEL = 'example-model';
  const prompt = 'păstrează "C:\\User Files" && $USER\n--model other-model ☀';
  const skills = [{ name: 'clarity', rules: 'Fix typos.' }, { name: 'english', rules: 'Translate to English.' }];
  const result = JSON.parse(await rewrite(prompt, skills.map(s => ({ ...s, private: 'do not forward' }))));
  assert.deepEqual(result.input, { prompt, skills });
  assert.equal(result.guard, '1');
  assert.deepEqual(result.files, []);
  assert.notEqual(result.cwd, process.cwd());
  assert.equal(existsSync(result.cwd), false);
  assert.ok(!result.path.split(delimiter).includes(process.cwd()));
  const { args } = result;
  assert.equal(args[0], 'exec');
  assert.equal(args.at(-1), '-');
  assert.equal(args[args.indexOf('--model') + 1], 'example-model');
  assert.equal(args[args.indexOf('--sandbox') + 1], 'read-only');
  for (const flag of ['--ignore-user-config', '--ephemeral', '--output-schema', 'web_search="disabled"']) {
    assert.ok(args.includes(flag));
  }
  assert.deepEqual(args.flatMap((arg, i) => arg === '--disable' ? [args[i + 1]] : []),
    ['hooks', 'apps', 'plugins', 'shell_tool']);
  assert.doesNotMatch(args.join(' '), /other-model|Fix typos/);
});

test('the desktop runtime takes precedence and an empty skill list is valid', async t => {
  process.env.CODEX_APP_RUNTIME_CLI_PATH = fixture(t, 'reply("  " + input.prompt + "  ");');
  process.env.PATH = '';
  const { command, env } = cliEnvironment();
  assert.equal(command.at(-1), process.env.CODEX_APP_RUNTIME_CLI_PATH);
  assert.equal(env.CODEX_PROMPT_REWRITER_RUNNING, undefined);
  assert.equal(await rewrite('Aș vrea un exemplu.', []), 'Aș vrea un exemplu.');
});

test('recursion, invalid input and missing CLI are rejected before invoking Codex', async t => {
  fixture(t, 'reply("unexpected");');
  process.env.CODEX_PROMPT_REWRITER_RUNNING = '1';
  await assert.rejects(rewrite('test', []), /Recursive/);
  delete process.env.CODEX_PROMPT_REWRITER_RUNNING;
  await assert.rejects(rewrite(' ', []), /nonempty/);
  await assert.rejects(rewrite('ă'.repeat(8193), []), /16 KiB/);
  await assert.rejects(rewrite('test', [null]), /Invalid rewrite skill/);
  await assert.rejects(rewrite('test', [{ name: 'big', rules: 'a'.repeat(98304) }]), /96 KiB/);
  process.env.CODEX_PROMPT_REWRITER_MODEL = '--other-option';
  await assert.rejects(rewrite('test', []), /Invalid rewrite model/);
  delete process.env.CODEX_PROMPT_REWRITER_MODEL;
  process.env.PATH = process.cwd();
  await assert.rejects(rewrite('test', []), /CLI not found/);
});

test('malformed, extra, nontext, empty and control outputs are discarded', async t => {
  fixture(t, 'process.stdout.write(input.prompt);');
  for (const invalid of ['private data', '{"rewrite":"private","extra":0}', '{"rewrite":7}', '{"rewrite":" "}', '{"rewrite":"\\u0000"}']) {
    await assert.rejects(rewrite(invalid, []), { message: 'Codex returned an invalid rewrite.' });
  }
});

test('output bounds apply to decoded text and to stdout while streaming', async t => {
  fixture(t, 'reply("a".repeat(Number(input.prompt)));');
  await assert.rejects(rewrite('16385', []), /invalid rewrite/);
  await assert.rejects(rewrite('200000', []), /too much data/);
});

test('CLI failure never forwards stdout, stderr or the prompt', async t => {
  fixture(t, 'console.error(input.prompt); reply(input.prompt); process.exitCode = 1;');
  await assert.rejects(rewrite('private data', []), error =>
    error.message.includes('rewrite failed') && !error.message.includes('private data'));
});

test('a stalled CLI is terminated at the deadline', async t => {
  fixture(t, 'setInterval(() => {}, 500);');
  const schedule = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) =>
    schedule(callback, ms === 35_000 ? 200 : ms, ...args));
  await assert.rejects(rewrite('test', []), /timed out/);
});
