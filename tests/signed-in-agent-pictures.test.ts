import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ BrowserWindow: class {} }));
import { askSignedInAgent } from '../electron/creative-subscription';

const PICTURES = ['data:image/jpeg;base64,QUFB', 'data:image/png;base64,QkJC'];
let dir = '';
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'ask-pictures-')); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

/** Stands in for a signed-in agent's program: writes down what it was given, then runs `answer`. */
const agent = (name: 'claude' | 'codex', answer: string) => {
  const bin = join(dir, name), log = join(dir, `${name}.json`);
  writeFileSync(bin, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const files = args.flatMap((a, i) => (args[i - 1] === '-i' ? [fs.readFileSync(a, 'utf8')] : []));
let input = '';
const end = () => { fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ args, input, files })); ${answer} };
if (${JSON.stringify(name)} === 'codex') end(); else { process.stdin.on('data', (c) => { input += c; }); process.stdin.on('end', end); }
`);
  chmodSync(bin, 0o755);
  vi.stubEnv(name === 'claude' ? 'ISLX_CLAUDE_BIN' : 'ISLX_CODEX_BIN', bin);
  return () => (existsSync(log) ? JSON.parse(readFileSync(log, 'utf8')) as { args: string[]; input: string; files: string[] } : null);
};
const said = (result: string, more = '') => `console.log(JSON.stringify({ type: 'result', result: ${JSON.stringify(result)}${more} }));`;
const codexSays = (text: string) => `fs.writeFileSync(args[args.indexOf('-o') + 1], ${JSON.stringify(text)});`;

it('gives Claude the pictures before the words, and no tools', async () => {
  const seen = agent('claude', said('{"title":"x"}'));
  expect(await askSignedInAgent('What is this?', (t) => t, 20_000, PICTURES)).toBe('{"title":"x"}');
  const { args, input } = seen()!;
  expect(args[args.indexOf('--tools') + 1]).toBe('');
  expect(args.join(' ')).not.toContain('What is this?');
  expect(JSON.parse(input).message.content).toEqual([
    { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'QUFB' } },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QkJC' } },
    { type: 'text', text: 'What is this?' },
  ]);
}, 30_000);

it('asks Codex with the same pictures when Claude is out of plan', async () => {
  agent('claude', said("You've hit your weekly limit", ', is_error: true'));
  const codex = agent('codex', codexSays('from codex'));
  expect(await askSignedInAgent('What is this?', (t) => t, 20_000, PICTURES)).toBe('from codex');
  expect(codex()!.files).toEqual(['AAA', 'BBB']);
}, 30_000);

it('sends only words when there are no pictures, as before', async () => {
  const seen = agent('claude', `console.log('plain');`);
  expect(await askSignedInAgent('Hello', (t) => t, 20_000)).toBe('plain');
  expect(seen()!.args.slice(0, 2)).toEqual(['-p', 'Hello']);
}, 30_000);
