/**
 * Remote Phone / Web Companion & Approval Relay (`electron/remote-companion.ts`).
 *
 * Exposes a lightweight, token-authenticated mobile/web companion interface over HTTP + SSE
 * so the owner can watch active runs, approve/deny tool prompts, steer sessions, or start/stop
 * background agents from a phone or browser while away — without provisioning cloud VMs.
 *
 * Security model:
 *   - Disabled until explicitly started by the owner.
 *   - Default bind is loopback (`127.0.0.1`); optional LAN (`0.0.0.0`) or `cloudflared` quick tunnel.
 *   - 256-bit pairing token checked in constant time; cookie sessions use `HttpOnly; SameSite=Strict`.
 *   - Auth failures are rate-limited; token rotation immediately invalidates all prior sessions.
 */
import { execFile, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import os from 'node:os';
import { spawnTree, stopTree } from '../shared/process-tree.mjs';

export interface PendingRemoteApproval {
  readonly id: string;
  readonly tool: string;
  readonly summary: string;
  readonly detail: string;
  readonly ruleDescription?: string;
  readonly createdAtIso: string;
}

export type RemoteApprovalDecision = 'allow_once' | 'allow_session' | 'deny';

export interface RemoteCompanionStatus {
  readonly running: boolean;
  readonly localUrl: string | null;
  readonly lanUrl: string | null;
  readonly tunnelUrl: string | null;
  /** The best address for a phone, with the token in it. Null while off. */
  readonly pairingUrl: string | null;
  /** The same as a picture to scan (a data: address). Null while off, or where one cannot be made. */
  readonly pairingQr: string | null;
  readonly bindHost: string;
  readonly port: number | null;
  readonly pairingToken: string;
  readonly pendingApprovalCount: number;
  readonly connectedClients: number;
  readonly cloudflaredAvailable: boolean;
}

export interface RemoteCompanionCallbacks {
  readonly getSnapshot: () => Promise<Record<string, unknown>> | Record<string, unknown>;
  readonly onSteer?: (prompt: string, conversationId?: string) => Promise<unknown>;
  readonly onStartBackgroundAgent?: (prompt: string, provider: 'claude' | 'codex') => Promise<unknown>;
  readonly onStopBackgroundAgent?: (id: string) => Promise<unknown>;
  readonly qr?: (text: string) => Promise<string | null>;
}

const QR_SCRIPT = `ObjC.import('AppKit'); ObjC.import('CoreImage');
const filter = $.CIFilter.filterWithName('CIQRCodeGenerator');
filter.setValueForKey($.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile, 'inputMessage');
const image = filter.outputImage.imageByApplyingTransform($.CGAffineTransformMakeScale(8, 8));
$.NSBitmapImageRep.alloc.initWithCIImage(image).representationUsingTypeProperties(4, $()).base64EncodedStringWithOptions(0).js;`;

/** A QR code drawn by macOS. The text goes in on stdin: it holds the token, and arguments are visible to every program. */
export const qrDataUrl = (text: string): Promise<string | null> =>
  process.platform !== 'darwin' ? Promise.resolve(null) : new Promise((resolve) => {
    const child = execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', QR_SCRIPT], { timeout: 5_000, maxBuffer: 1_000_000 },
      (err, out) => resolve(err || !out.trim() ? null : `data:image/png;base64,${out.trim()}`));
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(text);
  });

const MAX_BODY_BYTES = 64_000;
const AUTH_WINDOW_MS = 60_000;
const MAX_AUTH_FAILURES = 20;
const SESSION_COOKIE = 'skimpcode_companion';

const CLOUDFLARED_BINS = ['/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared', '/usr/bin/cloudflared'];
export const cloudflaredBinary = (): string | null => CLOUDFLARED_BINS.find((p) => existsSync(p)) ?? null;

function firstLanIpv4(): string | null {
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    for (const info of entries ?? []) {
      if (info.family === 'IPv4' && !info.internal) return info.address;
    }
  }
  return null;
}

function constantTimeEquals(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length || ba.length === 0) return false;
  return timingSafeEqual(ba, bb);
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    out[part.slice(0, eq).trim()] = decodeURIComponent(part.slice(eq + 1).trim());
  }
  return out;
}

const COMPANION_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
<title>SkimpCode Remote</title>
<style>
  :root { color-scheme: dark; --bg:#0d1016; --card:#161b24; --border:#273042; --fg:#f1f5f9; --muted:#94a3b8; --accent:#38bdf8; --ok:#22c55e; --bad:#ef4444; }
  * { box-sizing: border-box; }
  body { margin:0; font: 15px/1.45 -apple-system,BlinkMacSystemFont,system-ui,sans-serif; background:var(--bg); color:var(--fg); padding:16px; max-width:680px; margin-inline:auto; }
  h1 { font-size:18px; margin:0 0 12px; display:flex; align-items:center; justify-content:space-between; }
  .pill { font-size:12px; padding:3px 9px; border-radius:999px; border:1px solid var(--border); color:var(--muted); }
  .pill.live { border-color:var(--ok); color:var(--ok); }
  .card { background:var(--card); border:1px solid var(--border); border-radius:12px; padding:14px; margin-bottom:12px; }
  .card h2 { font-size:13px; text-transform:uppercase; letter-spacing:.05em; color:var(--muted); margin:0 0 10px; }
  .row { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
  input, textarea, select { width:100%; background:#0b0e14; color:var(--fg); border:1px solid var(--border); border-radius:8px; padding:10px; font:inherit; }
  button { background:#1e293b; color:var(--fg); border:1px solid var(--border); border-radius:8px; padding:9px 13px; font:600 14px/1 system-ui,sans-serif; cursor:pointer; }
  button.primary { background:var(--accent); color:#04121e; border-color:var(--accent); }
  button.ok { background:var(--ok); color:#04160a; border-color:var(--ok); }
  button.bad { background:var(--bad); color:#fff; border-color:var(--bad); }
  .approval { border-top:1px solid var(--border); padding-top:10px; margin-top:10px; }
  .approval:first-of-type { border-top:0; padding-top:0; margin-top:0; }
  pre { margin:6px 0 10px; padding:8px; background:#0b0e14; border-radius:8px; overflow:auto; max-height:160px; font:12px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace; white-space:pre-wrap; word-break:break-word; }
  .muted { color:var(--muted); font-size:13px; }
  #status p { margin:0 0 8px; overflow-wrap:anywhere; }
  .hidden { display:none; }
</style>
</head>
<body>
  <h1>SkimpCode Remote <span id="conn" class="pill">Locked</span></h1>
  <div id="pairCard" class="card">
    <h2>Pair Device</h2>
    <p class="muted">Scan the code in SkimpCode &rsaquo; Automations &rsaquo; Phone, or paste the token from its link.</p>
    <div class="row" style="margin-top:8px">
      <input id="tokenInput" type="password" placeholder="Pairing token" autocomplete="off" />
      <button class="primary" id="pairBtn">Connect</button>
    </div>
    <p id="pairErr" class="muted" style="color:var(--bad)"></p>
  </div>

  <div id="app" class="hidden">
    <div class="card">
      <h2>Waiting for you (<span id="appCount">0</span>)</h2>
      <div id="approvals" class="muted">Nothing needs an answer.</div>
    </div>
    <div class="card">
      <h2>Tell an agent something</h2>
      <textarea id="promptInput" rows="2" placeholder="For example: skip the tests and fix the header first"></textarea>
      <div class="row" style="margin-top:8px">
        <button class="primary" id="steerBtn">Send to the open chat</button>
        <select id="providerSel" style="width:auto"><option value="claude">Claude Code</option><option value="codex">Codex</option></select>
        <button id="bgBtn">Start a new agent</button>
      </div>
      <p id="actionMsg" class="muted"></p>
    </div>
    <div class="card">
      <h2>Right now</h2>
      <div id="status" class="muted">Connecting...</div>
    </div>
  </div>
<script>
const $ = (id) => document.getElementById(id);
let es = null;

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    credentials: 'same-origin',
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
  return data;
}

function renderApprovals(list) {
  $('appCount').textContent = String(list.length);
  const root = $('approvals');
  if (!list.length) { root.innerHTML = '<span class="muted">Nothing needs an answer.</span>'; return; }
  root.innerHTML = '';
  for (const item of list) {
    const div = document.createElement('div');
    div.className = 'approval';
    const title = document.createElement('div');
    title.innerHTML = '<strong></strong> <span class="muted"></span>';
    title.querySelector('strong').textContent = item.tool;
    title.querySelector('span').textContent = item.summary;
    const pre = document.createElement('pre');
    pre.textContent = item.detail || item.summary;
    const row = document.createElement('div');
    row.className = 'row';
    const mk = (label, cls, decision) => {
      const b = document.createElement('button');
      b.className = cls;
      b.textContent = label;
      b.onclick = () => api('/api/approvals/' + encodeURIComponent(item.id), { decision }).then(refresh).catch((e) => { $('actionMsg').textContent = e.message; });
      return b;
    };
    row.appendChild(mk('Allow once', 'ok', 'allow_once'));
    if (item.ruleDescription) row.appendChild(mk('Allow session', 'primary', 'allow_session'));
    row.appendChild(mk('Deny', 'bad', 'deny'));
    div.append(title, pre, row);
    root.appendChild(div);
  }
}

function describeWork(work) {
  const lines = [];
  const project = String(work.activeRepoRoot || '').split('/').pop();
  if (project) lines.push('Project: ' + project);
  const before = lines.length;
  for (const a of work.agents || []) {
    const now = a.status === 'running' ? (a.activity || []).slice(-1)[0] : a.error || a.summary;
    lines.push(String(a.prompt).split('\\n')[0].slice(0, 80) + ': ' + a.status + (now ? ', ' + String(now).slice(0, 160) : ''));
  }
  for (const r of work.automations || []) lines.push(r.automationName + ': ' + (r.detail || r.status));
  if (lines.length === before) lines.push('Nothing is running.');
  return lines;
}

async function refresh() {
  try {
    const snap = await api('/api/status');
    $('pairCard').classList.add('hidden');
    $('app').classList.remove('hidden');
    $('conn').textContent = 'Connected';
    $('conn').className = 'pill live';
    renderApprovals(snap.pendingApprovals || []);
    $('status').replaceChildren(...describeWork(snap.workspace || {}).map((line) => {
      const p = document.createElement('p');
      p.textContent = line;
      return p;
    }));
    if (!es) {
      es = new EventSource('/api/events');
      es.onmessage = () => refresh();
      es.onerror = () => { $('conn').textContent = 'Reconnecting'; $('conn').className = 'pill'; };
    }
  } catch {
    $('pairCard').classList.remove('hidden');
    $('app').classList.add('hidden');
    $('conn').textContent = 'Locked';
    $('conn').className = 'pill';
  }
}

async function pairWith(token) {
  $('pairErr').textContent = '';
  try {
    await api('/api/pair', { token });
    history.replaceState(null, '', '/');
    await refresh();
  } catch (e) {
    $('pairErr').textContent = e.message;
  }
}

$('pairBtn').onclick = () => pairWith($('tokenInput').value.trim());
$('steerBtn').onclick = async () => {
  const prompt = $('promptInput').value.trim();
  if (!prompt) return;
  try {
    await api('/api/steer', { prompt });
    $('promptInput').value = '';
    $('actionMsg').textContent = 'Sent to the open chat.';
    refresh();
  } catch (e) { $('actionMsg').textContent = e.message; }
};
$('bgBtn').onclick = async () => {
  const prompt = $('promptInput').value.trim();
  if (!prompt) return;
  try {
    await api('/api/agents/start', { prompt, provider: $('providerSel').value });
    $('promptInput').value = '';
    $('actionMsg').textContent = 'Started a new agent.';
    refresh();
  } catch (e) { $('actionMsg').textContent = e.message; }
};

const hashToken = new URLSearchParams(location.hash.replace(/^#/, '')).get('token');
if (hashToken) pairWith(hashToken); else refresh();
</script>
</body>
</html>`;

export class RemoteCompanionServer {
  private server: Server | null = null;
  private bindHost = '127.0.0.1';
  private port: number | null = null;
  private pairingToken: string = randomBytes(32).toString('base64url');
  private sessions = new Set<string>();
  private sseClients = new Set<ServerResponse>();
  private pendingApprovals = new Map<
    string,
    { readonly info: PendingRemoteApproval; readonly resolve: (decision: RemoteApprovalDecision) => void }
  >();
  private authFailures = new Map<string, { count: number; resetAt: number }>();
  private tunnelChild: ChildProcess | null = null;
  private tunnelUrl: string | null = null;
  private pairingQr: { readonly url: string; readonly image: string | null } | null = null;

  constructor(private readonly callbacks: RemoteCompanionCallbacks) {}

  status(): RemoteCompanionStatus {
    const running = Boolean(this.server && this.port !== null);
    const lanIp = this.bindHost === '0.0.0.0' ? firstLanIpv4() : null;
    const localUrl = running ? `http://127.0.0.1:${this.port}` : null;
    const lanUrl = running && lanIp ? `http://${lanIp}:${this.port}` : null;
    const pairingUrl = running ? `${this.tunnelUrl ?? lanUrl ?? localUrl}#token=${this.pairingToken}` : null;
    return {
      running,
      localUrl,
      lanUrl,
      tunnelUrl: this.tunnelUrl,
      pairingUrl,
      pairingQr: pairingUrl && this.pairingQr?.url === pairingUrl ? this.pairingQr.image : null,
      bindHost: this.bindHost,
      port: this.port,
      pairingToken: this.pairingToken,
      pendingApprovalCount: this.pendingApprovals.size,
      connectedClients: this.sseClients.size,
      cloudflaredAvailable: Boolean(cloudflaredBinary()),
    };
  }

  private async drawQr(): Promise<void> {
    const url = this.status().pairingUrl;
    if (url) this.pairingQr = { url, image: await (this.callbacks.qr ?? qrDataUrl)(url) };
  }

  rotateToken(): string {
    this.pairingToken = randomBytes(32).toString('base64url');
    void this.drawQr();
    this.sessions.clear();
    for (const res of this.sseClients) {
      try { res.end(); } catch { /* ignore */ }
    }
    this.sseClients.clear();
    return this.pairingToken;
  }

  async start(opts: { readonly port?: number; readonly allowLan?: boolean; readonly startTunnel?: boolean } = {}): Promise<RemoteCompanionStatus> {
    if (this.server) return this.status();
    this.bindHost = opts.allowLan ? '0.0.0.0' : '127.0.0.1';
    const wantedPort = typeof opts.port === 'number' && Number.isInteger(opts.port) && opts.port >= 0 ? opts.port : 0;

    const srv = createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      srv.once('error', reject);
      srv.listen(wantedPort, this.bindHost, () => {
        srv.off('error', reject);
        resolve();
      });
    });
    const addr = srv.address();
    this.server = srv;
    this.port = typeof addr === 'object' && addr ? addr.port : wantedPort;

    if (opts.startTunnel && this.port) {
      await this.startCloudflaredTunnel(this.port).catch(() => undefined);
    }
    await this.drawQr();
    return this.status();
  }

  private async startCloudflaredTunnel(port: number): Promise<string | null> {
    const bin = cloudflaredBinary();
    if (!bin) return null;
    this.stopTunnel();
    return new Promise<string | null>((resolve) => {
      const child = spawnTree(bin, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      this.tunnelChild = child;
      let settled = false;
      const done = (url: string | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.tunnelUrl = url;
        resolve(url);
      };
      const timer = setTimeout(() => done(null), 12_000);
      timer.unref?.();
      const scan = (chunk: Buffer) => {
        const match = chunk.toString('utf8').match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
        if (match) done(match[0]);
      };
      child.stdout?.on('data', scan);
      child.stderr?.on('data', scan);
      child.once('exit', () => {
        if (this.tunnelChild === child) {
          this.tunnelChild = null;
          this.tunnelUrl = null;
        }
        done(null);
      });
    });
  }

  private stopTunnel(): void {
    const child = this.tunnelChild;
    this.tunnelChild = null;
    this.tunnelUrl = null;
    if (child && child.exitCode === null) {
      void stopTree(child);
    }
  }

  async stop(): Promise<void> {
    this.stopTunnel();
    for (const [id, entry] of [...this.pendingApprovals.entries()]) {
      this.pendingApprovals.delete(id);
      entry.resolve('deny');
    }
    for (const res of this.sseClients) {
      try { res.end(); } catch { /* ignore */ }
    }
    this.sseClients.clear();
    const srv = this.server;
    this.server = null;
    this.port = null;
    if (!srv) return;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }

  /**
   * Registers a pending tool approval that can be answered from a paired remote device.
   * Returns a promise that resolves if answered remotely, plus a `cancel()` handle to clear it
   * when answered locally on the Mac first.
   */
  registerApproval(req: {
    readonly tool: string;
    readonly summary: string;
    readonly detail: string;
    readonly ruleDescription?: string;
  }): {
    readonly id: string;
    readonly promise: Promise<RemoteApprovalDecision>;
    readonly cancel: () => void;
  } {
    const id = `appr_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const info: PendingRemoteApproval = {
      id,
      tool: req.tool,
      summary: req.summary,
      detail: req.detail,
      ...(req.ruleDescription ? { ruleDescription: req.ruleDescription } : {}),
      createdAtIso: new Date().toISOString(),
    };
    let settled = false;
    let resolveFn!: (d: RemoteApprovalDecision) => void;
    const promise = new Promise<RemoteApprovalDecision>((resolve) => {
      resolveFn = (d) => {
        if (settled) return;
        settled = true;
        this.pendingApprovals.delete(id);
        this.broadcast({ type: 'approval_resolved', id, decision: d });
        resolve(d);
      };
    });
    this.pendingApprovals.set(id, { info, resolve: resolveFn });
    this.broadcast({ type: 'approval_requested', approval: info });
    return {
      id,
      promise,
      cancel: () => {
        if (!settled && this.pendingApprovals.delete(id)) {
          settled = true;
          this.broadcast({ type: 'approval_cancelled', id });
        }
      },
    };
  }

  broadcast(event: Record<string, unknown>): void {
    if (this.sseClients.size === 0) return;
    const payload = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of [...this.sseClients]) {
      try {
        res.write(payload);
      } catch {
        this.sseClients.delete(res);
      }
    }
  }

  private isAuthenticated(req: IncomingMessage): boolean {
    const auth = req.headers.authorization || '';
    if (auth.startsWith('Bearer ')) {
      if (constantTimeEquals(auth.slice('Bearer '.length).trim(), this.pairingToken)) return true;
    }
    const cookies = parseCookies(req.headers.cookie);
    const session = cookies[SESSION_COOKIE];
    return Boolean(session && this.sessions.has(session));
  }

  private checkRateLimit(req: IncomingMessage): boolean {
    const key = req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const rec = this.authFailures.get(key);
    if (!rec || now > rec.resetAt) return true;
    return rec.count < MAX_AUTH_FAILURES;
  }

  private noteAuthFailure(req: IncomingMessage): void {
    const key = req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const rec = this.authFailures.get(key);
    if (!rec || now > rec.resetAt) {
      this.authFailures.set(key, { count: 1, resetAt: now + AUTH_WINDOW_MS });
    } else {
      rec.count += 1;
    }
  }

  private async readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > MAX_BODY_BYTES) throw new Error('payload_too_large');
      chunks.push(buf);
    }
    const text = Buffer.concat(chunks).toString('utf8').trim();
    if (!text) return {};
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const securityHeaders = {
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
    };
    const sendJson = (code: number, obj: unknown, extraHeaders: Record<string, string> = {}) => {
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', ...securityHeaders, ...extraHeaders });
      res.end(JSON.stringify(obj));
    };

    const url = new URL(req.url || '/', 'http://127.0.0.1');

    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...securityHeaders });
      res.end(COMPANION_HTML);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/pair') {
      if (!this.checkRateLimit(req)) {
        sendJson(429, { ok: false, error: 'too_many_attempts' });
        return;
      }
      try {
        const body = await this.readJsonBody(req);
        const token = typeof body.token === 'string' ? body.token.trim() : '';
        if (!constantTimeEquals(token, this.pairingToken)) {
          this.noteAuthFailure(req);
          sendJson(401, { ok: false, error: 'invalid_token' });
          return;
        }
        const sessionId = randomBytes(24).toString('base64url');
        this.sessions.add(sessionId);
        if (this.sessions.size > 32) {
          const oldest = this.sessions.values().next().value;
          if (oldest) this.sessions.delete(oldest);
        }
        sendJson(200, { ok: true }, {
          'set-cookie': `${SESSION_COOKIE}=${encodeURIComponent(sessionId)}; Path=/; HttpOnly; SameSite=Strict`,
        });
      } catch (err) {
        sendJson(400, { ok: false, error: err instanceof Error ? err.message : 'bad_request' });
      }
      return;
    }

    if (!this.isAuthenticated(req)) {
      sendJson(401, { ok: false, error: 'unauthorized' });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/status') {
      const workspace = await Promise.resolve(this.callbacks.getSnapshot()).catch(() => ({}));
      sendJson(200, {
        ok: true,
        pendingApprovals: [...this.pendingApprovals.values()].map((e) => e.info),
        workspace,
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
        ...securityHeaders,
      });
      res.write(`data: ${JSON.stringify({ type: 'connected' })}\n\n`);
      this.sseClients.add(res);
      req.once('close', () => {
        this.sseClients.delete(res);
      });
      return;
    }

    const approvalMatch = req.method === 'POST' ? url.pathname.match(/^\/api\/approvals\/([A-Za-z0-9_-]+)$/) : null;
    if (approvalMatch) {
      const entry = this.pendingApprovals.get(approvalMatch[1]!);
      if (!entry) {
        sendJson(404, { ok: false, error: 'approval_not_found' });
        return;
      }
      try {
        const body = await this.readJsonBody(req);
        const decision = body.decision;
        if (decision !== 'allow_once' && decision !== 'allow_session' && decision !== 'deny') {
          sendJson(400, { ok: false, error: 'invalid_decision' });
          return;
        }
        entry.resolve(decision);
        sendJson(200, { ok: true, id: entry.info.id, decision });
      } catch (err) {
        sendJson(400, { ok: false, error: err instanceof Error ? err.message : 'bad_request' });
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/steer') {
      if (!this.callbacks.onSteer) {
        sendJson(501, { ok: false, error: 'steer_unavailable' });
        return;
      }
      try {
        const body = await this.readJsonBody(req);
        const prompt = typeof body.prompt === 'string' ? body.prompt.trim().slice(0, 8000) : '';
        if (!prompt) {
          sendJson(400, { ok: false, error: 'prompt_required' });
          return;
        }
        const convId = typeof body.conversationId === 'string' ? body.conversationId : undefined;
        const result = await this.callbacks.onSteer(prompt, convId);
        this.broadcast({ type: 'steered', prompt });
        sendJson(200, { ok: true, result });
      } catch (err) {
        sendJson(500, { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/agents/start') {
      if (!this.callbacks.onStartBackgroundAgent) {
        sendJson(501, { ok: false, error: 'agents_unavailable' });
        return;
      }
      try {
        const body = await this.readJsonBody(req);
        const prompt = typeof body.prompt === 'string' ? body.prompt.trim().slice(0, 8000) : '';
        if (!prompt) {
          sendJson(400, { ok: false, error: 'prompt_required' });
          return;
        }
        const provider = body.provider === 'codex' ? 'codex' : 'claude';
        const agent = await this.callbacks.onStartBackgroundAgent(prompt, provider);
        this.broadcast({ type: 'agent_started', agent });
        sendJson(200, { ok: true, agent });
      } catch (err) {
        sendJson(500, { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    const stopMatch = req.method === 'POST' ? url.pathname.match(/^\/api\/agents\/([A-Za-z0-9_-]+)\/stop$/) : null;
    if (stopMatch) {
      if (!this.callbacks.onStopBackgroundAgent) {
        sendJson(501, { ok: false, error: 'agents_unavailable' });
        return;
      }
      try {
        const agent = await this.callbacks.onStopBackgroundAgent(stopMatch[1]!);
        this.broadcast({ type: 'agent_stopped', id: stopMatch[1] });
        sendJson(200, { ok: true, agent });
      } catch (err) {
        sendJson(500, { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    sendJson(404, { ok: false, error: 'not_found' });
  }
}
