/**
 * Reads what an agent CLI prints during one turn and says how the turn ended.
 *
 * The terminal, the desktop app and background agents all use this, so the same output is the same steps, the same reply
 * and the same verdict everywhere. Starting the process, and showing the steps, is up to them.
 */
import { isUsageLimitNotice, usageLimit } from './limits.mjs';

const TARGET_MAX = 200;
const COMMAND_MAX = 4096;

const text = (v) => (typeof v === 'string' ? v : '');
const object = (v) => (v && typeof v === 'object' ? v : {});
const list = (v) => (Array.isArray(v) ? v : []);
const count = (v) => Number(v || 0);
/** Thinking as one plain line, without its Markdown marks. */
const plain = (v) => text(v).replace(/^[#>*\-\s]+/gm, '').replace(/\s+/g, ' ').trim();
const cut = (s, max) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** Tool output kept for the thread: the start and the end, where errors land. */
export function clipToolOutput(raw) {
  const said = (typeof raw === 'string' ? raw : list(raw).map((c) => (typeof c === 'string' ? c : (c?.text ?? ''))).join('\n')).replace(/\s+$/, '');
  if (!said) return undefined;
  return said.length > 6000 ? `${said.slice(0, 2000)}\n… ${said.length - 6000} characters not shown …\n${said.slice(-4000)}` : said;
}

/** Why a tool call failed, in one line, as Claude Code shows it under the call (not just "Failed"). */
export function failureReason(output) {
  const line = (output ?? '').split('\n').map((l) => l.replace(/<\/?tool_use_error>/g, '').trim()).find(Boolean);
  return line ? cut(line, 140) : 'Failed';
}

/** The file, command or pattern a tool call works on, for its one-line step. */
export function toolTarget(input, cwd = '') {
  const i = object(input);
  const command = i.command ?? i.CommandLine;
  const file = i.file_path ?? i.target_file ?? i.TargetFile ?? i.path ?? i.AbsolutePath ?? i.Path;
  const what = file ?? command ?? i.pattern ?? i.url ?? i.Url ?? i.query ?? i.Query ?? i.description ?? '';
  const isCommand = file == null && typeof command === 'string';
  // Keep a command's line breaks, so that a script which only mentions a test run cannot pass as one.
  const said = isCommand ? command : String(what).replace(/\s+/g, ' ');
  return cut(cwd ? said.replaceAll(`${cwd}/`, '') : said, isCommand ? COMMAND_MAX : TARGET_MAX);
}

/** Claude Code's usage so far, summed over the turn's model calls. */
export function claudeRunningUsage(perCall) {
  const sum = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  let contextTokens = 0;
  for (const u of perCall.values()) {
    const input = count(u.input_tokens);
    const cacheRead = count(u.cache_read_input_tokens);
    const cacheWrite = count(u.cache_creation_input_tokens);
    sum.input += input;
    sum.cacheRead += cacheRead;
    sum.cacheWrite += cacheWrite;
    sum.output += count(u.output_tokens);
    contextTokens = Math.max(contextTokens, input + cacheRead + cacheWrite);
  }
  return { ...sum, costUsd: null, contextTokens: contextTokens || null, contextWindow: null, calls: perCall.size };
}

/** The turn's final usage from Claude Code's `result` event: its own totals, cost and context window. */
export function claudeResultUsage(ev, perCall) {
  const running = claudeRunningUsage(perCall);
  const models = Object.values(object(ev.modelUsage));
  if (!models.length && !ev.usage) return running;
  const u = object(ev.usage);
  // modelUsage covers every model the turn used (subagents too); `usage` only the main one.
  const total = (all, main) => (models.length ? models.reduce((n, m) => n + count(m[all]), 0) : count(u[main]));
  const windows = models.map((m) => count(m.contextWindow)).filter((n) => n > 0);
  return {
    input: total('inputTokens', 'input_tokens'),
    cacheRead: total('cacheReadInputTokens', 'cache_read_input_tokens'),
    cacheWrite: total('cacheCreationInputTokens', 'cache_creation_input_tokens'),
    output: total('outputTokens', 'output_tokens'),
    costUsd: typeof ev.total_cost_usd === 'number' ? ev.total_cost_usd : null,
    contextTokens: running.contextTokens,
    contextWindow: windows.length ? Math.max(...windows) : null,
    calls: running.calls,
  };
}

const allTokens = (u) => u.input + u.cacheRead + u.cacheWrite + u.output;

/** Codex and Antigravity count cached input as input. */
const usageOf = (input, cached, output, more) => {
  const cacheRead = Math.min(input, cached);
  return { input: input - cacheRead, cacheRead, cacheWrite: 0, output, costUsd: null, contextTokens: null, contextWindow: null, calls: 1, ...more };
};

const CLAUDE_EDITS = new Set(['Edit', 'Write', 'MultiEdit']);
const STREAM_CODE_EVERY_MS = 45;
const MAX_STREAM_JSON_CHARS = 1_000_000;

/** Extracts a complete OR still-streaming JSON string field from a partial tool-call JSON buffer. */
export function extractPartialJsonString(buf, field) {
  const re = new RegExp(`"${field}"\\s*:\\s*"`);
  const m = re.exec(buf);
  if (!m) return null;
  let i = m.index + m[0].length;
  let out = '';
  while (i < buf.length) {
    const ch = buf[i];
    if (ch === '"') break;
    if (ch === '\\') {
      if (i + 1 >= buf.length) break;
      const esc = buf[i + 1];
      if (esc === 'n') { out += '\n'; i += 2; continue; }
      if (esc === 'r') { out += '\r'; i += 2; continue; }
      if (esc === 't') { out += '\t'; i += 2; continue; }
      if (esc === '"' || esc === '\\' || esc === '/') { out += esc; i += 2; continue; }
      if (esc === 'u' && i + 5 < buf.length) {
        const hex = buf.slice(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
          i += 6;
          continue;
        }
        break;
      }
      if (esc === 'u') break;
      out += esc;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** A diff still being written: its newest lines stay in view, and the first line counts the ones above. */
export function newestLines(lines, max = 240) {
  if (!lines.length) return undefined;
  const earlier = lines.slice(0, -max);
  const count = (sign) => earlier.filter((l) => l.startsWith(sign)).length;
  return [...(earlier.length ? [`@ +${count('+')} -${count('-')} earlier lines`] : []), ...lines.slice(-max)].join('\n');
}

/** The edits written so far in a partial edit or multi-edit call. One counts once its new text has begun. */
export function partialEdits(buf) {
  const starts = [];
  let seen = new Set();
  // A quote inside a value is escaped, so only real keys match. A key seen again begins the next edit.
  for (const m of buf.matchAll(/"(old_string|new_string)"\s*:/g)) {
    if (!starts.length || seen.has(m[1])) { starts.push(m.index); seen = new Set(); }
    seen.add(m[1]);
  }
  return starts.flatMap((from, i) => {
    const part = buf.slice(from, starts[i + 1]);
    const new_string = extractPartialJsonString(part, 'new_string');
    return new_string === null ? [] : [{ old_string: extractPartialJsonString(part, 'old_string') ?? '', new_string }];
  });
}

/** The same field, only once it has fully arrived. */
function completeJsonString(buf, field) {
  const m = new RegExp(`"${field}"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*")`).exec(buf);
  try { return m ? JSON.parse(m[1]) : null; } catch { return null; }
}

/**
 * Claude Code keeps its checklist with one call per item. This makes them one plan, as the other agents report it.
 * `tasks` is the conversation's list, by item id. It changes here, so that the next turn on the thread still knows it.
 * The plan is what the job touched (`open`): items of an earlier job, left undone, are not this one's to finish.
 */
function claudeTasks(tasks) {
  const waiting = new Map(); // calls that have no result yet, by call id
  return {
    takes: (c) => /^Task(?:Create|Update)$/.test(c.name) && Boolean(waiting.set(String(c.id), object(c.input))),
    /** Undefined when the result is another tool's, null when it changed nothing. */
    result: (c) => {
      const id = String(c.tool_use_id);
      const input = waiting.get(id);
      if (!input) return undefined;
      waiting.delete(id);
      const made = text(clipToolOutput(c.content)).match(/^Task #(\S+) created/)?.[1];
      const task = tasks.get(String(input.taskId));
      if (c.is_error || (!made && !task)) return null;
      if (made) tasks.set(made, { content: text(input.subject), status: 'pending', open: true });
      else if (input.status === 'deleted') tasks.delete(String(input.taskId));
      else Object.assign(task, { open: true, ...(input.status ? { status: input.status } : {}), ...(input.subject ? { content: input.subject } : {}) });
      return { id, name: 'Plan', target: '', input: { todos: [...tasks.values()].filter((t) => t.open).map(({ content, status }) => ({ content, status })) }, done: true, ok: true };
    },
  };
}

/** `claude -p --output-format stream-json --verbose`, with or without `--include-partial-messages`. */
function claudeReader(cwd, tasks) {
  const perCall = new Map();
  const checklist = claudeTasks(tasks);
  const writing = new Map(); // tool calls whose input is still arriving, by content block
  return (ev) => {
    const out = ev.session_id && typeof ev.session_id === 'string' ? { sessionId: ev.session_id } : {};
    const content = list(ev.message?.content);
    if (ev.type === 'stream_event' && ev.event?.type === 'content_block_start' && ev.event.content_block?.type === 'tool_use') {
      if (/^Task(?:Create|Update)$/.test(ev.event.content_block.name)) return out;
      const { id, name } = ev.event.content_block;
      const step = { id: String(id), name: String(name || 'Tool').replace(/^mcp__islx__/, ''), target: '', done: false, ok: true };
      writing.set(ev.event.index, { step, json: '', target: '', lastEmitAt: 0 });
      out.starts = [step];
    } else if (ev.type === 'stream_event' && ev.event?.type === 'content_block_delta') {
      const d = object(ev.event.delta);
      const w = d.type === 'input_json_delta' ? writing.get(ev.event.index) : null;
      if (w) {
        w.json += text(d.partial_json);
        const isEditTool = CLAUDE_EDITS.has(w.step.name) || /^(?:write|edit|multi_?edit|create|patch)/i.test(w.step.name);
        const now = Date.now();
        // Once the file is named, reading the code so far waits its turn: it can be long.
        if (!w.target || now - w.lastEmitAt >= STREAM_CODE_EVERY_MS) {
          const found = w.target ? null : ['file_path', 'path', 'command', 'pattern'].find((f) => completeJsonString(w.json, f));
          if (found) w.target = toolTarget({ [found]: completeJsonString(w.json, found) }, cwd);
          const content = isEditTool ? extractPartialJsonString(w.json, 'content') : null;
          const edits = isEditTool && content === null ? partialEdits(w.json) : [];
          const input = content !== null
            ? { file_path: w.target, content }
            : edits.length
              ? { file_path: w.target, ...(edits.length > 1 ? { edits } : edits[0]) }
              : null;
          if (found || input) {
            w.lastEmitAt = now;
            out.starts = [{ ...w.step, target: w.target, ...(input ? { input } : {}) }];
          }
        }
        if (isEditTool ? w.json.length >= MAX_STREAM_JSON_CHARS : w.target || w.json.length > 2000) writing.delete(ev.event.index);
      }
      if (d.type === 'text_delta') out.delta = text(d.text);
      if (d.type === 'thinking_delta') out.thinkingDelta = text(d.thinking);
    } else if (ev.type === 'stream_event' && ev.event?.type === 'content_block_stop') {
      writing.delete(ev.event.index);
    } else if (ev.type === 'assistant') {
      // A message arrives once per content block, each time with the whole message's usage.
      if (ev.message?.id && ev.message.usage) {
        perCall.set(ev.message.id, ev.message.usage);
        out.usage = claudeRunningUsage(perCall);
        out.own = allTokens(out.usage);
      }
      const of = (type) => content.filter((c) => c?.type === type);
      out.message = of('text').map((c) => text(c.text)).join(' ').trim();
      out.thinking = of('thinking').map((c) => plain(c.thinking)).filter(Boolean).join(' ');
      out.tools = of('tool_use').filter((c) => !checklist.takes(c)).map((c) => ({
        id: String(c.id),
        name: String(c.name || 'Tool').replace(/^mcp__islx__/, ''),
        target: toolTarget(c.input, cwd),
        input: c.input,
        done: false,
        ok: true,
      }));
      out.edits = of('tool_use').filter((c) => CLAUDE_EDITS.has(c.name)).map((c) => c.input?.file_path);
    } else if (ev.type === 'user') {
      out.tools = content.filter((c) => c?.type === 'tool_result').flatMap((c) => {
        const plan = checklist.result(c);
        if (plan !== undefined) return plan ?? [];
        const output = clipToolOutput(c.content);
        return { id: String(c.tool_use_id), done: true, ok: c.is_error !== true, summary: c.is_error ? failureReason(output) : 'Done', output };
      });
    } else if (ev.type === 'result') {
      out.done = true;
      out.usage = claudeResultUsage(ev, perCall);
      // `usage` is this turn's, while `modelUsage` and the cost go on counting through the whole conversation.
      out.own = allTokens(claudeRunningUsage(new Map([['turn', object(ev.usage)]])));
      const subtype = text(ev.subtype);
      if (ev.is_error === true || (subtype && subtype !== 'success')) {
        out.failure = list(ev.errors).find((e) => text(e).trim()) || text(ev.result).trim() || (subtype === 'success' ? '' : subtype) || 'the turn failed.';
      } else if (typeof ev.result !== 'string') out.failure = 'the turn is missing result text.';
      else out.finalText = ev.result;
    }
    return out;
  };
}

const CODEX_NAMES = { command_execution: 'Bash', file_change: 'Edit', web_search: 'Search' };

/** `codex exec --json`. */
function codexReader(cwd) {
  const short = (path) => (cwd ? String(path ?? '').replace(`${cwd}/`, '') : String(path ?? ''));
  return (ev) => {
    const out = ev.thread_id && typeof ev.thread_id === 'string' ? { sessionId: ev.thread_id } : {};
    if (ev.type === 'turn.completed') {
      out.done = true;
      if (ev.usage) out.usage = usageOf(count(ev.usage.input_tokens), count(ev.usage.cached_input_tokens), count(ev.usage.output_tokens));
    }
    if (ev.type === 'turn.failed') out.failure = text(ev.error?.message).trim() || 'the turn failed.';
    // Codex prints an error for each lost connection too, and carries on.
    if (ev.type === 'error') out.warning = text(ev.message).trim() || text(ev.error?.message).trim();

    const item = object(ev.item);
    const done = ev.type === 'item.completed';
    if (done && item.type === 'tool_call') out.called = true; // what it ran, if anything, comes as an item of its own
    if (!done && ev.type !== 'item.started' && !(ev.type === 'item.updated' && (item.type === 'todo_list' || item.type === 'reasoning'))) return out;
    const id = String(item.id || item.type);
    if (item.type === 'agent_message') {
      // Progress notes are not part of the reply.
      if (done && item.phase === 'commentary') out.note = plain(item.text);
      else if (done && text(item.text)) {
        out.delta = `${item.text}\n\n`;
        out.message = item.text;
      }
    } else if (item.type === 'reasoning') {
      if (done) out.thinking = plain(item.text);
      else if (ev.type === 'item.updated' && text(item.delta ?? item.text)) out.thinkingDelta = text(item.delta ?? item.text);
    } else if (item.type === 'todo_list') {
      if (list(item.items).length) out.tools = [{ id, name: 'Plan', target: '', input: { todos: list(item.items) }, done: true, ok: true }];
    } else if (item.type && item.type !== 'error' && item.type !== 'tool_call') {
      const changes = list(item.changes);
      const ok = !done || (item.status !== 'failed' && (item.exit_code == null || item.exit_code === 0));
      const ended = done && { summary: ok ? 'Done' : item.exit_code ? `Exit ${item.exit_code}` : 'Failed' };
      const step = { name: item.type === 'mcp_tool_call' ? String(item.tool || 'Tool') : (CODEX_NAMES[item.type] ?? String(item.type)), done, ok, ...ended };
      const said = (raw) => (done ? { output: clipToolOutput(raw) } : {});
      if (item.type === 'file_change') {
        out.edits = changes.length ? changes.map((c) => c?.path) : done ? [null] : [];
        // One patch that touches several files is one step for each file.
        out.tools = changes.map((c, i) => ({ id: changes.length > 1 ? `${id}:${i}` : id, ...step, target: cut(short(c?.path), TARGET_MAX), ...said(`${c?.kind ?? 'update'} ${c?.path}`) }));
      }
      if (!out.tools?.length) {
        const input = typeof item.command === 'string'
          ? { command: item.command.replace(/^\/bin\/(?:ba|z)?sh -lc (['"])([\s\S]*)\1$/, '$2') }
          : { query: item.query, ...object(item.arguments) };
        out.tools = [{ id, ...step, target: toolTarget(input, cwd), ...said(item.aggregated_output ?? item.result?.content ?? item.error?.message) }];
      }
    }
    return out;
  };
}

/** `agy --output-format stream-json` (Antigravity). */
function agyReader(cwd) {
  let calls = 0;
  return (ev) => {
    const body = object(ev.event === 'step_update' ? ev.step_update : ev.event === 'result' ? ev.result : ev);
    const out = text(body.conversation_id) ? { sessionId: body.conversation_id } : {};
    if (ev.event === 'step_update' && body.step_type === 'agent_response') {
      out.delta = text(body.text_delta);
      if (text(body.thought_delta)) out.thinkingDelta = text(body.thought_delta);
      else if (body.state === 'DONE' && text(body.thought)) out.thinking = plain(body.thought);
      if (body.state === 'DONE' && body.usage) calls += 1;
    } else if (ev.event === 'step_update' && body.step_type === 'thinking') {
      if (text(body.text_delta ?? body.thought_delta)) out.thinkingDelta = text(body.text_delta ?? body.thought_delta);
      else if (body.state === 'DONE' && text(body.text ?? body.thought)) out.thinking = plain(body.text ?? body.thought);
    } else if (ev.event === 'step_update' && body.step_type === 'tool') {
      const info = object(body.tool_info);
      const error = text(info.error?.message) || text(info.error);
      const done = body.state === 'DONE' || body.state === 'ERROR';
      out.tools = [{
        id: `agy_step_${String(body.step_index ?? body.tool_name ?? 'tool')}`,
        name: String(body.tool_name || info.name || 'Tool'),
        target: toolTarget(info.parameters, cwd),
        ...(done ? { summary: error ? error.slice(0, 180) : 'Done', output: clipToolOutput(info.output) } : { input: info.parameters }),
        done,
        ok: !error,
      }];
    } else if (ev.event === 'result') {
      out.done = true;
      const denied = list(body.denied_actions).map((a) => text(a?.display_name) || text(a?.action)).filter(Boolean);
      if (denied.length) {
        // It ends the whole turn at a question nobody can answer, and still calls that a success.
        out.failure = `stopped because it needed permission it could not ask for: ${[...new Set(denied)].join(', ')}.`;
      } else if (body.status && body.status !== 'SUCCESS') {
        out.failure = text(body.error).trim() || text(body.error?.message).trim() || text(body.response).trim() || `stopped with status ${body.status}.`;
      } else out.finalText = text(body.response);
      if (body.usage) {
        const input = count(body.usage.input_tokens);
        out.usage = usageOf(input, count(body.usage.cache_read_tokens), count(body.usage.output_tokens), { contextTokens: input || null, calls: Math.max(1, calls) });
      }
    }
    return out;
  };
}

/** `opencode run --format json`. */
const opencodeReader = () => (ev) => ({
  delta: ev.type === 'text' ? text(ev.part?.text) : '',
  ...(ev.type === 'error' ? { failure: 'could not complete this turn.' } : {}),
});

const READERS = { claude: claudeReader, codex: codexReader, agy: agyReader, opencode: opencodeReader };
/** These say when a turn is complete, so one that ends without it broke off. */
const SAYS_WHEN_DONE = new Set(['claude', 'codex', 'agy']);

/** Reads an agent's output line by line. Lines that say nothing about the turn give null. An agent without a reader prints plain text. */
export function agentReader(agent, cwd = '', tasks = new Map()) {
  const read = READERS[agent]?.(cwd, tasks);
  return (line) => {
    if (!read) return { delta: `${line}\n` };
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      return null; // not part of the protocol
    }
    if (!ev || typeof ev !== 'object') return null;
    const out = Object.fromEntries(Object.entries(read(ev)).filter(([, v]) => (Array.isArray(v) ? v.length : v)));
    return Object.keys(out).length ? out : null;
  };
}

/**
 * Spots an agent stuck in a loop: the same command failing with the same output three times with no file edited
 * in between, so nothing could have changed. Edit, test, fix cycles never trip it: any edit resets the count.
 * Returns the note to stop the turn with, once it trips.
 */
export function loopGuard(limit = 3) {
  const calls = new Map();
  let counts = new Map();
  return (tool) => {
    if (!tool.done) {
      if (tool.name) calls.set(tool.id, `${tool.name} ${tool.target ?? ''}`.trim());
      return null;
    }
    const call = calls.get(tool.id) ?? `${tool.name} ${tool.target ?? ''}`.trim();
    if (tool.ok !== false) {
      if (/^(edit|write|multiedit|notebookedit|apply_patch|file_change|replace_file_content|multi_replace_file_content|write_to_file)\b/i.test(call)) counts = new Map();
      return null;
    }
    const key = `${call}\u0000${String(tool.output ?? tool.summary ?? '').slice(0, 2000)}`;
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    return n >= limit
      ? `SkimpCode stopped this turn: \`${call.slice(0, 120)}\` failed the same way ${n} times with no change in between. Say how you'd like to proceed.`
      : null;
  };
}

const squash = (s) => s.replace(/\s+/g, '');

/** A last line that promises work instead of reporting it: "Now let me fix cart.ts." It is no promise once it waits for the user. */
const ANNOUNCES = /^(?:(?:ok(?:ay)?|now|next|then|first|great|good)\b[,.!:]?\s+)*(?:let me|i['’]ll|i will|i['’]m going to|i am going to)\s+(?:(?:now|then|next|also|first|quickly|just)\s+)*(?:look|check|read|run|start|fix|update|add|create|write|edit|open|search|find|implement|test|verify|build|inspect|explore|examine|investigate|trace|continue|proceed|make|remove|replace|refactor|move|apply|install)\b/i;
const WAITS = /\b(?:you|your|once|when|if|after|until|whenever|unless)\b/i;

/**
 * Why a turn that ended well is not finished, in a few words, or ''. Agents say "done" at the end of every turn, also one
 * that stops between two steps. Only what the turn shows counts here, not what the agent says about it.
 */
function whatIsLeft(said, endedOnStep, plan) {
  const last = said.trim().split(/\n\s*\n/).at(-1) ?? '';
  if (/\?|```\w*choices/.test(last)) return ''; // it is the user's move
  if (endedOnStep) return 'the last step ended without a word about the outcome';
  const open = plan.filter((t) => t.status !== 'completed' && t.completed !== true).map((t) => text(t.content) || text(t.text) || text(t.step)).filter(Boolean);
  if (open.length) return `still open: ${cut(open.join('; '), 300)}`;
  const line = last.split(/(?<=[.!])\s+|\n/).at(-1).trim();
  return ANNOUNCES.test(line) && !WAITS.test(line) ? `it announced a next step and stopped: “${cut(line, 160)}”` : '';
}

/** Codex's own words, on stderr, for a tool call that never reached its tool. */
const LOST_CALL = /\bERROR codex_core::tools::router: error=(.+)/g;

const SIGNED_OUT = /^(?:error:\s*)?(?:not (?:signed|logged) in\b|please run \/login|codex login\b|agy login\b|authentication required|failed to authenticate|oauth token (?:revoked|expired|has expired))/i;

/**
 * Follows one turn. Give it each line with `line()`, which is true once the agent says the turn is complete, and ask
 * `end()` how it went.
 *
 * `resumeId` is the conversation that must answer. `before` is what that conversation had used already, since agents
 * report running totals. `onStart` hears of a step while the agent is still writing it, before `onTool` does. `onNote`
 * gets progress notes meant for the user; without it they count as thinking. `tasks` is the thread's checklist, kept by the
 * caller between turns. After a good `end()`, `turn.unfinished` says why the work is not done, or is ''. `onStop` asks for the process to be stopped, after which `end()` says why.
 */
export function agentTurn({ agent, name = agent, cwd = '', resumeId = null, before = null, onDelta, onThinking, onNote, onStart, onTool, onEdit, onUsage, onStop, tasks }) {
  const read = agentReader(agent, cwd, tasks);
  const stuck = loopGuard();
  const turn = { text: '', sessionId: null, steps: 0, started: false, done: false, usage: null, total: null, tokensUsed: 0, cachedTokens: 0, unfinished: '' };
  let finalText = '';
  let failure = '';
  let warning = '';
  let looped = '';
  let calls = 0; // tool calls Codex made
  let ran = 0; // steps that really ran: a plan is not one
  let newPart = false; // a step ran since the last text, so what comes next is a new paragraph
  let endedOnStep = false; // the same, for steps that really ran
  let plan = []; // the checklist as this turn last changed it

  const say = (delta) => {
    const part = newPart && turn.text && !turn.text.endsWith('\n\n') ? `\n\n${delta.trimStart()}` : delta;
    newPart = false;
    if (delta.trim()) endedOnStep = false;
    turn.text += part;
    onDelta?.(part);
  };

  /** `own` is how many of these tokens are this turn's for certain, so totals that started over are not subtracted from. */
  const spend = (usage, own = 0) => {
    const total = allTokens(usage);
    const since = before && total >= before.total + own ? before : null;
    const { cached = 0, cacheWrite = 0, output = 0, costUsd = 0 } = since ?? {};
    const added = (now, then) => Math.max(0, now - then);
    turn.usage = since ? {
      ...usage,
      input: added(usage.input, since.total - cached - cacheWrite - output),
      cacheRead: added(usage.cacheRead, cached),
      cacheWrite: added(usage.cacheWrite, cacheWrite),
      output: added(usage.output, output),
      costUsd: usage.costUsd === null ? null : added(usage.costUsd, costUsd ?? 0),
    } : usage;
    turn.tokensUsed = total - (since?.total ?? 0);
    turn.cachedTokens = turn.usage.cacheRead;
    // Until the agent gives its totals, all that is known about the conversation is what it had used before.
    turn.total = before && own === total ? before : { total, cached: usage.cacheRead, cacheWrite: usage.cacheWrite, output: usage.output, costUsd: usage.costUsd };
    onUsage?.(turn.usage);
  };

  const step = (tool) => {
    turn.steps += 1;
    if (tool.name === 'Plan') plan = list(object(tool.input).todos);
    else {
      ran += 1;
      endedOnStep = true;
    }
    newPart = true;
    onTool?.(tool);
    const why = looped ? null : stuck(tool);
    if (!why) return;
    looped = why;
    onTool?.({ id: `islx_loop_${Date.now()}`, name: 'Stopped', target: 'Same step failing the same way', done: true, ok: false, output: why });
    onStop?.();
  };

  return {
    turn,
    line(raw) {
      const line = raw.trim();
      const said = line && read(line);
      if (!said) return turn.done;
      if (said.sessionId) turn.sessionId = said.sessionId;
      if (said.delta || said.thinking || said.thinkingDelta || said.note || said.starts || said.tools) turn.started = true;
      if (said.usage) spend(said.usage, said.own);
      if (said.thinkingDelta) onThinking?.(said.thinkingDelta, true);
      if (said.thinking) onThinking?.(said.thinking, false);
      if (said.note) onNote ? onNote(said.note) : onThinking?.(said.note, false);
      for (const tool of said.starts ?? []) onStart?.(tool);
      if (said.delta) say(said.delta);
      for (const path of said.edits ?? []) onEdit?.(path);
      for (const tool of said.tools ?? []) step(tool);
      if (said.finalText) finalText = said.finalText;
      if (said.failure) failure = said.failure;
      if (said.warning) warning = said.warning;
      if (said.called) calls += 1;
      if (said.done) turn.done = true;
      return turn.done;
    },

    /** How the turn went, from the exit code (null when a signal ended it) and what the agent wrote on stderr. */
    end({ code = 0, stderr = '' } = {}) {
      const fail = (error) => ({ ok: false, error });
      if (looped) return fail(looped);
      const said = turn.text.trim() || finalText.trim();
      // Some CLIs repeat the whole request on stderr, so only the last line explains anything.
      const diagnostic = stderr.trim().split('\n').at(-1).trim();
      const complete = turn.done || (code === 0 && !SAYS_WHEN_DONE.has(agent));
      const reason = failure || (complete && !code ? '' : warning || (turn.text.trim() ? '' : finalText.trim()) || diagnostic);
      const because = reason ? `: ${reason.slice(0, 240)}` : '.';
      const notice = reason || said;

      // A good answer can talk about quotas or signing in, so without an error only a bare notice counts.
      if (reason ? usageLimit(reason).limited : !turn.steps && isUsageLimitNotice(said)) return fail(`Usage limit reached on ${name}: ${notice.slice(0, 240)}`);
      if (!turn.steps && notice.length < 300 && SIGNED_OUT.test(notice)) return fail(`Not signed in on ${name}: ${notice.slice(0, 200)}`);
      if (failure) return fail(`${name}: ${failure.slice(0, 400)}`);
      if (code) return fail(`${name} exited with status ${code}${because}`);
      if (!complete) return fail(`${name} stopped before its turn was complete${because}`);
      // ponytail: only Claude Code is known to keep the same id when a conversation goes on.
      if (agent === 'claude' && resumeId && turn.sessionId !== resumeId) return fail(`${name} answered in a different session than this conversation's.`);
      if (!said && !turn.steps) return fail(`${name} finished without a reply${diagnostic ? `: ${diagnostic.slice(0, 240)}` : '.'}`);
      const lost = calls && !ran ? [...stderr.matchAll(LOST_CALL)] : [];
      if (calls && lost.length >= calls) return fail(`${name} could not run any of its steps: ${lost[0][1].trim().slice(0, 240)}`);
      // Some answers only come with the end of the turn.
      const [shown, whole] = [squash(turn.text), squash(finalText)];
      if (whole && (!shown || (endedOnStep && !shown.includes(whole) && !whole.startsWith(shown)))) say(finalText);
      turn.unfinished = whatIsLeft(turn.text, endedOnStep && !(shown && whole.length > shown.length && whole.startsWith(shown)), plan);
      return { ok: true, error: '' };
    },
  };
}
