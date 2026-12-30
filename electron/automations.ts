/**
 * Scheduled Tasks, Event-Driven Automations & `skimpcode://fix` Deep-Link Parser.
 *
 * Pairs SkimpCode's isolated git-worktree background agents (`background-agents.ts`),
 * OS-sandboxed shell commands (`workspace-run-command.ts`), and local Vision OCR
 * triggers (electron/screen-words.ts) with:
 *   - 5-field cron schedules
 *   - Signed local webhook triggers (GitHub, Linear, Slack, or generic HMAC-SHA256)
 *   - Local screen OCR watch triggers
 */
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { readSaved, writeSaved } from '../shared/saved-data.mjs';
import type { AgentProvider } from './background-agents.js';
import type { WatchRuleSpec } from './screen-words.js';
import type { SandboxMode } from '../shared/command-sandbox.mjs';

export type AutomationTrigger =
  | { readonly kind: 'cron'; readonly expression: string }
  | { readonly kind: 'webhook'; readonly source: 'github' | 'linear' | 'slack' | 'generic'; readonly eventFilter?: string; readonly secret: string }
  | { readonly kind: 'watch'; readonly displayId?: number; readonly rule: WatchRuleSpec; readonly intervalMs?: number };

export type AutomationAction =
  | { readonly kind: 'background-agent'; readonly provider: AgentProvider; readonly prompt: string; readonly sandboxMode?: SandboxMode; readonly allowNetwork?: boolean }
  | { readonly kind: 'sandbox-command'; readonly command: string; readonly sandboxMode?: SandboxMode; readonly allowNetwork?: boolean };

export interface AutomationSpec {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly workspaceRoot: string;
  readonly trigger: AutomationTrigger;
  readonly action: AutomationAction;
  readonly cooldownSec: number;
  readonly createdAtIso: string;
  readonly updatedAtIso: string;
  readonly lastRunAtIso?: string;
  readonly lastStatus?: 'ok' | 'failed';
}

export interface AutomationRunRecord {
  readonly runId: string;
  readonly automationId: string;
  readonly automationName: string;
  readonly triggerKind: AutomationTrigger['kind'] | 'manual';
  readonly startedAtIso: string;
  readonly finishedAtIso?: string;
  readonly status: 'running' | 'ok' | 'failed';
  readonly detail: string;
  readonly agentId?: string;
}

export interface DeepLinkFixRequest {
  readonly rawUrl: string;
  readonly repo?: string;
  readonly pr?: string;
  readonly domain?: string;
  readonly file?: string;
  readonly line?: number;
  readonly summary?: string;
  readonly prompt: string;
}

const MAX_AUTOMATIONS = 64;
const MAX_RUN_HISTORY = 100;
const MAX_WEBHOOK_BODY_BYTES = 512_000;
const SLACK_REPLAY_WINDOW_SEC = 300;

/* ---------------- 5-Field Cron Matcher ---------------- */

function parseCronField(field: string, min: number, max: number, normalizeDow = false): Set<number> | null {
  const out = new Set<number>();
  const parts = field.trim().split(',');
  if (!parts.length) return null;
  for (const part of parts) {
    if (!part) return null;
    const [rangePart, stepPart] = part.split('/');
    if (part.split('/').length > 2) return null;
    let step = 1;
    if (stepPart !== undefined) {
      if (!/^\d+$/.test(stepPart)) return null;
      step = Number(stepPart);
      if (step <= 0 || step > max - min + 1) return null;
    }
    let start = min;
    let end = max;
    if (rangePart === '*') {
      // full range
    } else if (rangePart.includes('-')) {
      const [a, b] = rangePart.split('-');
      if (!a || !b || !/^\d+$/.test(a) || !/^\d+$/.test(b)) return null;
      start = Number(a);
      end = Number(b);
      if (normalizeDow && start === 7) start = 0;
      if (normalizeDow && end === 7) end = 7;
      if (start < min || end > (normalizeDow ? 7 : max) || start > end) return null;
    } else {
      if (!/^\d+$/.test(rangePart)) return null;
      start = Number(rangePart);
      end = stepPart !== undefined ? max : start;
      if (start < min || start > (normalizeDow ? 7 : max)) return null;
    }
    for (let v = start; v <= end; v += step) {
      out.add(normalizeDow && v === 7 ? 0 : v);
    }
  }
  return out.size > 0 ? out : null;
}

export function validateCronExpression(expression: string): boolean {
  const fields = String(expression || '').trim().split(/\s+/);
  if (fields.length !== 5) return false;
  return Boolean(
    parseCronField(fields[0]!, 0, 59) &&
    parseCronField(fields[1]!, 0, 23) &&
    parseCronField(fields[2]!, 1, 31) &&
    parseCronField(fields[3]!, 1, 12) &&
    parseCronField(fields[4]!, 0, 6, true),
  );
}

export function cronMatches(expression: string, date: Date): boolean {
  const fields = String(expression || '').trim().split(/\s+/);
  if (fields.length !== 5) return false;
  const mins = parseCronField(fields[0]!, 0, 59);
  const hours = parseCronField(fields[1]!, 0, 23);
  const doms = parseCronField(fields[2]!, 1, 31);
  const months = parseCronField(fields[3]!, 1, 12);
  const dows = parseCronField(fields[4]!, 0, 6, true);
  if (!mins || !hours || !doms || !months || !dows) return false;
  if (!mins.has(date.getMinutes()) || !hours.has(date.getHours()) || !months.has(date.getMonth() + 1)) {
    return false;
  }
  const domWild = fields[2] === '*';
  const dowWild = fields[4] === '*';
  const domHit = doms.has(date.getDate());
  const dowHit = dows.has(date.getDay());
  if (!domWild && !dowWild) return domHit || dowHit;
  return domHit && dowHit;
}

/* ---------------- Webhook Signature Verification ---------------- */

function safeEqualHex(expectedHex: string, actualHex: string): boolean {
  const a = Buffer.from(expectedHex.toLowerCase(), 'utf8');
  const b = Buffer.from(actualHex.trim().toLowerCase(), 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
}

export function verifyWebhookSignature(
  source: 'github' | 'linear' | 'slack' | 'generic',
  secret: string,
  headers: Readonly<Record<string, string | string[] | undefined>>,
  rawBody: Buffer,
  nowSec = Math.floor(Date.now() / 1000),
): { readonly ok: boolean; readonly reason?: string } {
  if (!secret || secret.length < 8) return { ok: false, reason: 'webhook_secret_missing' };
  const hdr = (name: string): string => {
    const val = headers[name.toLowerCase()];
    return Array.isArray(val) ? String(val[0] ?? '') : String(val ?? '');
  };

  if (source === 'github') {
    const sig = hdr('x-hub-signature-256');
    if (!sig.startsWith('sha256=')) return { ok: false, reason: 'missing_github_signature' };
    const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
    return safeEqualHex(expected, sig.slice('sha256='.length)) ? { ok: true } : { ok: false, reason: 'invalid_github_signature' };
  }

  if (source === 'linear') {
    const sig = hdr('linear-signature');
    if (!sig) return { ok: false, reason: 'missing_linear_signature' };
    const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
    return safeEqualHex(expected, sig) ? { ok: true } : { ok: false, reason: 'invalid_linear_signature' };
  }

  if (source === 'slack') {
    const sig = hdr('x-slack-signature');
    const tsRaw = hdr('x-slack-request-timestamp');
    if (!sig.startsWith('v0=') || !/^\d+$/.test(tsRaw)) return { ok: false, reason: 'missing_slack_signature' };
    const ts = Number(tsRaw);
    if (Math.abs(nowSec - ts) > SLACK_REPLAY_WINDOW_SEC) return { ok: false, reason: 'stale_slack_timestamp' };
    const expected = createHmac('sha256', secret)
      .update(`v0:${tsRaw}:`)
      .update(rawBody)
      .digest('hex');
    return safeEqualHex(expected, sig.slice('v0='.length)) ? { ok: true } : { ok: false, reason: 'invalid_slack_signature' };
  }

  const sig = hdr('x-skimpcode-signature');
  if (sig.startsWith('sha256=')) {
    const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
    return safeEqualHex(expected, sig.slice('sha256='.length)) ? { ok: true } : { ok: false, reason: 'invalid_signature' };
  }
  const auth = hdr('authorization');
  if (auth.startsWith('Bearer ')) {
    const token = auth.slice('Bearer '.length).trim();
    const a = Buffer.from(secret, 'utf8');
    const b = Buffer.from(token, 'utf8');
    if (a.length === b.length && timingSafeEqual(a, b)) return { ok: true };
  }
  return { ok: false, reason: 'missing_or_invalid_signature' };
}

/* ---------------- `skimpcode://fix` Deep-Link Parser ---------------- */

export function parseSkimpCodeDeepLink(rawUrl: string): DeepLinkFixRequest | null {
  if (typeof rawUrl !== 'string') return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'skimpcode:') return null;
  const route = (parsed.hostname || parsed.pathname.replace(/^\/+/, '')).toLowerCase();
  if (route !== 'fix') return null;

  const clean = (key: string, max: number) => {
    const v = parsed.searchParams.get(key);
    return v ? v.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').trim().slice(0, max) : undefined;
  };
  const repo = clean('repo', 200);
  const pr = clean('pr', 32);
  const domain = clean('domain', 120);
  const file = clean('file', 300);
  const lineRaw = clean('line', 12);
  const line = lineRaw && /^\d+$/.test(lineRaw) && Number(lineRaw) > 0 ? Number(lineRaw) : undefined;
  const summary = clean('summary', 500);
  const customPrompt = clean('prompt', 2000);

  if (![repo, pr, domain, file, summary, customPrompt].some(Boolean)) return null;

  const pieces: string[] = [];
  if (customPrompt) {
    pieces.push(customPrompt);
  } else {
    const loc = file ? `${file}${line ? `:${line}` : ''}` : domain ? `domain ${domain}` : 'the repository';
    const ref = pr ? ` (PR #${pr}${repo ? ` in ${repo}` : ''})` : repo ? ` (${repo})` : '';
    pieces.push(`Fix the reported issue in ${loc}${ref}.`);
    if (summary) pieces.push(`Finding: ${summary}`);
  }

  return {
    rawUrl: rawUrl.trim(),
    ...(repo ? { repo } : {}),
    ...(pr ? { pr } : {}),
    ...(domain ? { domain } : {}),
    ...(file ? { file } : {}),
    ...(line ? { line } : {}),
    ...(summary ? { summary } : {}),
    prompt: pieces.join('\n\n'),
  };
}

/* ---------------- Prompt Interpolation ---------------- */

function interpolatePrompt(template: string, vars: Readonly<Record<string, string>>): string {
  return template.replace(/\{\{([A-Za-z0-9_]+)\}\}/g, (full, key: string) => {
    return key in vars ? (vars[key] ?? '') : full;
  });
}

function extractWebhookVars(
  source: 'github' | 'linear' | 'slack' | 'generic',
  headers: Readonly<Record<string, string | string[] | undefined>>,
  body: Record<string, unknown>,
): { readonly eventName: string; readonly vars: Record<string, string> } {
  const hdr = (name: string) => {
    const v = headers[name.toLowerCase()];
    return Array.isArray(v) ? String(v[0] ?? '') : String(v ?? '');
  };

  if (source === 'github') {
    const ghEvent = hdr('x-github-event') || 'unknown';
    const action = typeof body.action === 'string' ? body.action : '';
    const eventName = action ? `${ghEvent}.${action}` : ghEvent;
    const repoObj = (body.repository && typeof body.repository === 'object' ? body.repository : {}) as Record<string, unknown>;
    const prObj = (body.pull_request && typeof body.pull_request === 'object' ? body.pull_request : body.issue && typeof body.issue === 'object' ? body.issue : {}) as Record<string, unknown>;
    return {
      eventName,
      vars: {
        event: eventName,
        repo: String(repoObj.full_name ?? ''),
        title: String(prObj.title ?? '').slice(0, 300),
        url: String(prObj.html_url ?? ''),
        body: String(prObj.body ?? '').slice(0, 1200),
      },
    };
  }

  if (source === 'linear') {
    const type = typeof body.type === 'string' ? body.type : 'Issue';
    const action = typeof body.action === 'string' ? body.action : '';
    const eventName = action ? `${type}.${action}` : type;
    const data = (body.data && typeof body.data === 'object' ? body.data : {}) as Record<string, unknown>;
    return {
      eventName,
      vars: {
        event: eventName,
        repo: '',
        title: String(data.title ?? '').slice(0, 300),
        url: String(body.url ?? data.url ?? ''),
        body: String(data.description ?? '').slice(0, 1200),
      },
    };
  }

  if (source === 'slack') {
    const ev = (body.event && typeof body.event === 'object' ? body.event : {}) as Record<string, unknown>;
    const eventName = typeof ev.type === 'string' ? ev.type : String(body.type ?? 'message');
    return {
      eventName,
      vars: {
        event: eventName,
        repo: '',
        title: String(ev.channel ?? ''),
        url: '',
        body: String(ev.text ?? body.text ?? '').slice(0, 1200),
      },
    };
  }

  const eventName = typeof body.event === 'string' ? body.event : 'generic';
  return {
    eventName,
    vars: {
      event: eventName,
      repo: String(body.repo ?? ''),
      title: String(body.title ?? '').slice(0, 300),
      url: String(body.url ?? ''),
      body: String(body.body ?? body.message ?? '').slice(0, 1200),
    },
  };
}

/* ---------------- Automations Manager ---------------- */

export interface AutomationsManagerOptions {
  readonly stateDir: string;
  readonly runBackgroundAgent: (req: {
    readonly workspaceRoot: string;
    readonly provider: AgentProvider;
    readonly prompt: string;
    readonly sandboxMode?: SandboxMode;
    readonly allowNetwork?: boolean;
  }) => Promise<{ readonly id: string; readonly summary?: string }>;
  readonly runSandboxCommand: (req: {
    readonly workspaceRoot: string;
    readonly command: string;
    readonly sandboxMode: SandboxMode;
    readonly allowNetwork: boolean;
  }) => Promise<{ readonly ok: boolean; readonly output: string; readonly error?: string }>;
  readonly spawnScreenWatcher?: (params: {
    readonly displayId?: number;
    readonly rule: WatchRuleSpec;
    readonly intervalMs?: number;
    readonly onTrigger: (matchedText: string) => void;
    readonly onBlocked: (reason: string) => void;
  }) => Promise<{ stop(): Promise<void> }>;
  readonly onRunUpdate?: (run: AutomationRunRecord) => void;
  readonly webhookPort?: number;
  readonly pollIntervalMs?: number;
}

interface PersistedAutomations {
  readonly automations: AutomationSpec[];
  readonly runs: AutomationRunRecord[];
  /** Kept so the addresses given to other services still work after a restart. */
  readonly webhookPort?: number;
}

export class AutomationsManager {
  private readonly filePath: string;
  private automations = new Map<string, AutomationSpec>();
  private runs: AutomationRunRecord[] = [];
  private lastCronMinuteKey = new Map<string, string>();
  private lastRunMs = new Map<string, number>();
  private cronTimer: ReturnType<typeof setInterval> | null = null;
  private activeWatchers = new Map<string, { stop(): Promise<void> }>();
  private webhookServer: Server | null = null;
  private webhookUrl: string | null = null;
  private webhookPort = 0;

  constructor(private readonly opts: AutomationsManagerOptions) {
    this.filePath = join(opts.stateDir, 'automations.json');
    this.load();
  }

  private load(): void {
    const parsed = readSaved<Partial<PersistedAutomations>>(this.filePath, 'automations');
    if (!parsed) return;
    if (Array.isArray(parsed.automations)) {
      for (const item of parsed.automations.slice(0, MAX_AUTOMATIONS)) {
        if (item && typeof item.id === 'string' && typeof item.name === 'string') {
          this.automations.set(item.id, item);
        }
      }
    }
    if (Array.isArray(parsed.runs)) {
      this.runs = parsed.runs.slice(0, MAX_RUN_HISTORY);
    }
    if (Number.isInteger(parsed.webhookPort)) this.webhookPort = parsed.webhookPort!;
  }

  private persist(): void {
    const payload: PersistedAutomations = {
      automations: [...this.automations.values()],
      runs: this.runs.slice(0, MAX_RUN_HISTORY),
      ...(this.webhookPort ? { webhookPort: this.webhookPort } : {}),
    };
    writeSaved(this.filePath, payload);
  }

  list(): AutomationSpec[] {
    return [...this.automations.values()].sort((a, b) => b.updatedAtIso.localeCompare(a.updatedAtIso));
  }

  listRuns(limit = 30): AutomationRunRecord[] {
    return this.runs.slice(0, Math.max(1, Math.min(MAX_RUN_HISTORY, limit)));
  }

  getWebhookBaseUrl(): string | null {
    return this.webhookUrl;
  }

  async upsert(input: {
    readonly id?: string;
    readonly name: string;
    readonly enabled?: boolean;
    readonly workspaceRoot: string;
    readonly trigger: AutomationTrigger;
    readonly action: AutomationAction;
    readonly cooldownSec?: number;
  }): Promise<AutomationSpec> {
    const name = String(input.name ?? '').trim().slice(0, 100);
    if (!name) throw new Error('Automation name is required.');
    const workspaceRoot = String(input.workspaceRoot ?? '').trim();
    if (!workspaceRoot) throw new Error('Workspace path is required.');

    let trigger = input.trigger;
    if (trigger.kind === 'cron') {
      if (!validateCronExpression(trigger.expression)) {
        throw new Error(`Invalid 5-field cron expression: "${trigger.expression}"`);
      }
    } else if (trigger.kind === 'webhook') {
      const secret = trigger.secret?.trim() || randomBytes(24).toString('hex');
      if (secret.length < 8) throw new Error('Webhook secret must be at least 8 characters.');
      trigger = { ...trigger, secret };
    } else if (trigger.kind === 'watch') {
      if (!trigger.rule?.pattern?.trim()) throw new Error('Watch rule pattern is required.');
    } else {
      throw new Error('Unsupported automation trigger kind.');
    }

    if (input.action.kind === 'background-agent' && !input.action.prompt?.trim()) {
      throw new Error('Background-agent automation requires a prompt.');
    }
    if (input.action.kind === 'sandbox-command' && !input.action.command?.trim()) {
      throw new Error('Command automation requires a shell command.');
    }

    const existing = input.id ? this.automations.get(input.id) : undefined;
    if (!existing && this.automations.size >= MAX_AUTOMATIONS) {
      throw new Error(`Maximum of ${MAX_AUTOMATIONS} automations reached.`);
    }
    const now = new Date().toISOString();
    const spec: AutomationSpec = {
      id: existing?.id ?? `auto_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      name,
      enabled: input.enabled ?? existing?.enabled ?? true,
      workspaceRoot,
      trigger,
      action: input.action,
      cooldownSec: Math.max(0, Math.min(86_400, Math.round(input.cooldownSec ?? existing?.cooldownSec ?? 30))),
      createdAtIso: existing?.createdAtIso ?? now,
      updatedAtIso: now,
      lastRunAtIso: existing?.lastRunAtIso,
      lastStatus: existing?.lastStatus,
    };

    this.automations.set(spec.id, spec);
    this.persist();
    await this.syncWatchers();
    await this.syncWebhook();
    return spec;
  }

  async remove(id: string): Promise<boolean> {
    if (!this.automations.delete(id)) return false;
    this.lastCronMinuteKey.delete(id);
    this.lastRunMs.delete(id);
    this.persist();
    await this.syncWatchers();
    await this.syncWebhook();
    return true;
  }

  async start(): Promise<void> {
    if (!this.cronTimer) {
      const interval = Math.max(5_000, this.opts.pollIntervalMs ?? 30_000);
      this.cronTimer = setInterval(() => {
        void this.tickCron(new Date());
      }, interval);
      this.cronTimer.unref?.();
    }
    await this.syncWatchers();
    await this.syncWebhook();
  }

  /** The receiver is on exactly while an enabled automation waits for a webhook. */
  private async syncWebhook(): Promise<void> {
    const wanted = [...this.automations.values()].some((a) => a.enabled && a.trigger.kind === 'webhook');
    if (!wanted) return this.stopWebhookServer();
    // Another program may have taken the port since; a new address beats none.
    await this.startWebhookServer().catch(() => this.startWebhookServer(0));
  }

  /**
   * Starts the loopback webhook receiver (`127.0.0.1`) so GitHub / Linear / Slack / generic
   * signed webhooks (or a local tunnel forwarding to it) can trigger enabled automations.
   */
  async startWebhookServer(port = this.opts.webhookPort ?? this.webhookPort): Promise<string> {
    if (this.webhookServer && this.webhookUrl) return this.webhookUrl;
    const server = createServer((req, res) => {
      void this.handleWebhookRequest(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    const addr = server.address();
    const boundPort = typeof addr === 'object' && addr ? addr.port : port;
    this.webhookServer = server;
    this.webhookUrl = `http://127.0.0.1:${boundPort}`;
    if (this.webhookPort !== boundPort) {
      this.webhookPort = boundPort;
      this.persist();
    }
    return this.webhookUrl;
  }

  async stopWebhookServer(): Promise<void> {
    const srv = this.webhookServer;
    this.webhookServer = null;
    this.webhookUrl = null;
    if (!srv) return;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }

  async stop(): Promise<void> {
    if (this.cronTimer) {
      clearInterval(this.cronTimer);
      this.cronTimer = null;
    }
    const stops = [...this.activeWatchers.values()].map((w) => w.stop());
    this.activeWatchers.clear();
    await Promise.allSettled([...stops, this.stopWebhookServer()]);
  }

  /** Evaluates all enabled cron automations for `now` (at most once per minute per automation). */
  async tickCron(now = new Date()): Promise<AutomationRunRecord[]> {
    const minuteKey = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}-${now.getHours()}-${now.getMinutes()}`;
    const launched: AutomationRunRecord[] = [];
    for (const spec of this.automations.values()) {
      if (!spec.enabled || spec.trigger.kind !== 'cron') continue;
      if (this.lastCronMinuteKey.get(spec.id) === minuteKey) continue;
      if (!cronMatches(spec.trigger.expression, now)) continue;
      this.lastCronMinuteKey.set(spec.id, minuteKey);
      const rec = await this.executeAutomation(spec, 'cron', { event: 'cron', body: spec.trigger.expression });
      if (rec) launched.push(rec);
    }
    return launched;
  }

  async triggerManual(id: string, vars: Record<string, string> = {}): Promise<AutomationRunRecord> {
    const spec = this.automations.get(id);
    if (!spec) throw new Error(`Unknown automation: ${id}`);
    const rec = await this.executeAutomation(spec, 'manual', vars, true);
    if (!rec) throw new Error('Automation did not start.');
    return rec;
  }

  private async syncWatchers(): Promise<void> {
    if (!this.opts.spawnScreenWatcher) return;
    const desiredIds = new Set<string>();
    for (const spec of this.automations.values()) {
      if (spec.enabled && spec.trigger.kind === 'watch') desiredIds.add(spec.id);
    }
    for (const [id, handle] of [...this.activeWatchers.entries()]) {
      if (!desiredIds.has(id)) {
        this.activeWatchers.delete(id);
        await handle.stop().catch(() => {});
      }
    }
    for (const id of desiredIds) {
      if (this.activeWatchers.has(id)) continue;
      const spec = this.automations.get(id);
      if (!spec || spec.trigger.kind !== 'watch') continue;
      try {
        const handle = await this.opts.spawnScreenWatcher({
          displayId: spec.trigger.displayId,
          rule: spec.trigger.rule,
          intervalMs: spec.trigger.intervalMs,
          onTrigger: (matchedText) => {
            const latest = this.automations.get(id);
            if (latest?.enabled) {
              void this.executeAutomation(latest, 'watch', { event: 'watch', matchedText, body: matchedText });
            }
          },
          onBlocked: () => {
            this.activeWatchers.delete(id);
          },
        });
        this.activeWatchers.set(id, handle);
      } catch {
        // Screen watcher unavailable on this host; cron & webhook automations still work.
      }
    }
  }

  private async handleWebhookRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const sendJson = (code: number, obj: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(obj));
    };

    if (req.method !== 'POST') {
      sendJson(405, { ok: false, error: 'method_not_allowed' });
      return;
    }

    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const match = url.pathname.match(/^\/hooks\/([A-Za-z0-9_-]+)$/);
    if (!match) {
      sendJson(404, { ok: false, error: 'not_found' });
      return;
    }
    const spec = this.automations.get(match[1]!);
    if (!spec || !spec.enabled || spec.trigger.kind !== 'webhook') {
      sendJson(404, { ok: false, error: 'automation_not_found' });
      return;
    }

    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > MAX_WEBHOOK_BODY_BYTES) {
        sendJson(413, { ok: false, error: 'payload_too_large' });
        return;
      }
      chunks.push(buf);
    }
    const rawBody = Buffer.concat(chunks);

    const check = verifyWebhookSignature(spec.trigger.source, spec.trigger.secret, req.headers, rawBody);
    if (!check.ok) {
      sendJson(401, { ok: false, error: check.reason });
      return;
    }

    let bodyObj: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(rawBody.toString('utf8'));
      if (parsed && typeof parsed === 'object') bodyObj = parsed as Record<string, unknown>;
    } catch {
      bodyObj = { body: rawBody.toString('utf8') };
    }

    // Slack URL verification handshake
    if (spec.trigger.source === 'slack' && bodyObj.type === 'url_verification' && typeof bodyObj.challenge === 'string') {
      sendJson(200, { challenge: bodyObj.challenge });
      return;
    }

    const { eventName, vars } = extractWebhookVars(spec.trigger.source, req.headers, bodyObj);
    if (spec.trigger.eventFilter) {
      const filter = spec.trigger.eventFilter.trim().toLowerCase();
      if (filter && filter !== '*' && eventName.toLowerCase() !== filter && !eventName.toLowerCase().startsWith(`${filter}.`)) {
        sendJson(202, { ok: true, ignored: true, event: eventName });
        return;
      }
    }

    const run = await this.executeAutomation(spec, 'webhook', vars);
    if (!run) {
      sendJson(202, { ok: true, throttled: true });
      return;
    }
    sendJson(202, { ok: true, runId: run.runId, status: run.status });
  }

  private async executeAutomation(
    spec: AutomationSpec,
    triggerKind: AutomationRunRecord['triggerKind'],
    vars: Record<string, string>,
    bypassCooldown = false,
  ): Promise<AutomationRunRecord | null> {
    const nowMs = Date.now();
    const prevMs = this.lastRunMs.get(spec.id) ?? 0;
    if (!bypassCooldown && spec.cooldownSec > 0 && nowMs - prevMs < spec.cooldownSec * 1000) {
      return null;
    }
    this.lastRunMs.set(spec.id, nowMs);

    const startedAtIso = new Date(nowMs).toISOString();
    let record: AutomationRunRecord = {
      runId: `run_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      automationId: spec.id,
      automationName: spec.name,
      triggerKind,
      startedAtIso,
      status: 'running',
      detail: 'Starting…',
    };
    this.runs.unshift(record);
    if (this.runs.length > MAX_RUN_HISTORY) this.runs.length = MAX_RUN_HISTORY;
    this.opts.onRunUpdate?.(record);

    const finish = (patch: Partial<AutomationRunRecord>) => {
      record = { ...record, ...patch, finishedAtIso: new Date().toISOString() };
      const idx = this.runs.findIndex((r) => r.runId === record.runId);
      if (idx >= 0) this.runs[idx] = record;
      const curSpec = this.automations.get(spec.id);
      if (curSpec) {
        this.automations.set(spec.id, {
          ...curSpec,
          lastRunAtIso: record.finishedAtIso,
          lastStatus: record.status === 'ok' ? 'ok' : 'failed',
        });
      }
      this.persist();
      this.opts.onRunUpdate?.(record);
    };

    try {
      if (spec.action.kind === 'background-agent') {
        const prompt = interpolatePrompt(spec.action.prompt, vars);
        const started = await this.opts.runBackgroundAgent({
          workspaceRoot: spec.workspaceRoot,
          provider: spec.action.provider,
          prompt,
          // Unset, the host uses the setting for background work.
          sandboxMode: spec.action.sandboxMode,
          allowNetwork: spec.action.allowNetwork,
        });
        finish({
          status: 'ok',
          agentId: started.id,
          detail: started.summary || `Started ${spec.action.provider} background agent (${started.id}).`,
        });
      } else {
        const cmd = interpolatePrompt(spec.action.command, vars);
        const res = await this.opts.runSandboxCommand({
          workspaceRoot: spec.workspaceRoot,
          command: cmd,
          sandboxMode: spec.action.sandboxMode ?? 'workspace-write',
          allowNetwork: spec.action.allowNetwork ?? false,
        });
        finish({
          status: res.ok ? 'ok' : 'failed',
          detail: (res.error || res.output || (res.ok ? 'Command succeeded.' : 'Command failed.')).slice(0, 600),
        });
      }
    } catch (err) {
      finish({
        status: 'failed',
        detail: (err instanceof Error ? err.message : String(err)).slice(0, 600),
      });
    }

    return record;
  }
}
