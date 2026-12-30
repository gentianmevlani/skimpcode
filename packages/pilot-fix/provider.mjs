import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const model = 'claude-opus-5-6';
const system = 'Map one measured HTML/CSS failure to one allowed operation. Return only JSON {"trigger":"exact failure","op":"exact operation"}. nav.wrap wraps a flex row with gaps and removes negative horizontal margins. row.stack stacks items. flow.reset resets positioning, transforms and margins. text.wrap breaks long labels. Prefer keeping a row when possible.';

function metered(answer, usage, name) {
  const { input_tokens: input, output_tokens: output, cache_creation_input_tokens: write = 0, cache_read_input_tokens: read = 0 } = usage ?? {};
  if (![input, output, write, read].every(n => Number.isSafeInteger(n) && n >= 0) || !output || !name) {
    throw Error('Missing model identity or token counts.');
  }
  let proposal;
  try { proposal = JSON.parse(answer); } catch { throw Error('Model returned invalid JSON. No changes written.'); }
  return { proposal, model: name, usage: { input, output, write, read, total: input + output + write + read } };
}

// Same isolated, one-turn capture as Amendment 4. No project, tools, history or screenshot.
async function claude(input, signal, claudeBin = 'claude') {
  const cwd = await mkdtemp(join(tmpdir(), 'pilot-capture-'));
  try {
    const packet = await new Promise((resolve, reject) => {
      const args = ['--print', '--setting-sources', 'project', '--output-format', 'json', '--model', model,
        '--effort', 'low', '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence',
        '--no-chrome', '--max-turns', '1', '--max-budget-usd', '0.10', '--system-prompt', system];
      const { PATH, HOME, LANG, USER, SHELL } = process.env;
      const bin = claudeBin || 'claude';
      const binDir = bin.includes('/') ? dirname(bin) : null;
      const proc = execFile(bin, args, {
        cwd, signal, timeout: 60000, maxBuffer: 512000, env: { PATH: binDir ? `${binDir}:${PATH || '/usr/bin:/bin'}` : PATH, HOME, LANG, USER, SHELL, TMPDIR: cwd,
          CLAUDE_CODE_MAX_OUTPUT_TOKENS: '128', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', MAX_RETRIES: '0' },
      }, (error, stdout) => {
        if (error) return reject(Error('Claude CLI call failed. Check sign-in, model access and budget.'));
        try { resolve(JSON.parse(stdout)); } catch { reject(Error('Invalid Claude response.')); }
      });
      proc.stdin.on('error', () => reject(Error('Claude CLI unavailable.')));
      proc.stdin.end(input);
    });
    const names = Object.keys(packet.modelUsage ?? {});
    if (packet.is_error || packet.num_turns !== 1 || names.length !== 1) throw Error('Expected one metered Claude turn.');
    return metered(packet.result, packet.usage, names[0]);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

export async function capture(provider, body, signal, getKey = () => null, opts = {}) {
  const input = JSON.stringify(body);
  if (Buffer.byteLength(input) > 2048) throw Error('Geometry packet too large.');
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(65000)]);
  if (provider === 'claude') return claude(input, timeout, opts.claudeBin || 'claude');
  const local = provider === 'ollama';
  if (!local && provider !== 'anthropic') throw Error('Choose a layout provider.');
  const key = local ? null : getKey();
  if (!local && !key) throw Error('Set an Anthropic key and enable API spending, or choose local Qwen.');
  const response = await fetch(local ? 'http://127.0.0.1:11434/api/generate' : 'https://api.anthropic.com/v1/messages', {
    method: 'POST', redirect: 'error', signal: timeout,
    headers: { 'content-type': 'application/json', ...(!local && { 'x-api-key': key, 'anthropic-version': '2023-06-01' }) },
    body: JSON.stringify(local ? { model: 'qwen2.5-coder:7b', stream: false, format: 'json', system, prompt: input,
      options: { temperature: 0, num_predict: 128 } } : {
      model, max_tokens: 128, system, messages: [{ role: 'user', content: input }],
    }),
  });
  if (!response.ok) throw Error(`Layout provider returned HTTP ${response.status}. No changes written.`);
  const r = await response.json();
  if (local) return metered(r.response, { input_tokens: r.prompt_eval_count, output_tokens: r.eval_count }, r.model);
  return metered(r.content?.find(item => item.type === 'text')?.text, r.usage, r.model);
}
