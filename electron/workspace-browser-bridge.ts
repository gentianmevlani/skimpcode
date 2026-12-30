import type { MarkKind } from './agent-indicator.js';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import type { AgentBrowserDriver } from './workspace-browser.js';
import type { CreateItem, CreateRequest } from './creative-studio.js';

/** Starts a Create generation for an agent (see creative-studio.ts). */
export type CreateRunner = (root: string, req: CreateRequest) => { readonly item: CreateItem; readonly done: Promise<CreateItem> };
/** How long an agent's islx_create waits for a result before reporting it as still running. */
const CREATE_WAIT_MS = 45_000;

/** Where an agent's islx_browser tool reaches the app's browser: loopback only, and only with the token. */
export interface BrowserBridgeAddress {
  /** Agent SKIM1.0's own address in a chat. Only checks asked for there also prove the rules above functions. */
  readonly skim?: true;
  readonly url: string;
  readonly token: string;
}

export interface ConversationBrowserBridge extends BrowserBridgeAddress {
  forConversation(id: string, skim?: boolean): BrowserBridgeAddress;
  forget(id: string): void;
}

const MAX_BODY = 16 * 1024;

function body(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) { reject(new Error('Request too large.')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(new Error('Send JSON.')); } });
    req.on('error', reject);
  });
}

/**
 * Asks the user, in the app, whether an agent turn may use a tool its permission mode would otherwise prompt for
 * (a Bash command, a web fetch…). `claude -p` has no terminal to prompt in; islx_approve brings the prompt here.
 */
export type ToolApprover = (request: {
  readonly tool: string;
  readonly input: Record<string, unknown>;
  readonly conversationId?: string;
  /** Claude Code asks for one of its own tools, after running the hooks in .claude/ itself. */
  readonly fromClaude?: boolean;
}) => Promise<boolean>;

/** islx_app: the running build and a read-only look at the ISLX window (electron/app-introspection.ts). */
export type AppIntrospector = (action: 'info' | 'inspect' | MarkKind, target: { readonly selector?: string; readonly x?: number; readonly y?: number }) => Promise<unknown>;

/** islx_check: the project's own checks on what an agent changed (electron/agent-checks.ts). `agent` aborts when the one that asked is gone. `prove` is Agent SKIM1.0's. */
export type CheckRunner = (conversationId: string, root: string, base: string | undefined, agent: AbortSignal, prove: boolean) => Promise<string>;

/** islx_test_app: starts the project and opens its pages (electron/app-test.ts). `agent` aborts when the one that asked is gone. */
export type AppTestRunner = (root: string, agent: AbortSignal) => Promise<string>;

/** Runs one request against the browser. Exported for the test. */
export async function runBrowserBridgeOp(agent: AgentBrowserDriver, input: unknown, create?: CreateRunner, approve?: ToolApprover, introspect?: AppIntrospector, check?: (root: string, base?: string) => Promise<string>, testApp?: (root: string) => Promise<string>): Promise<unknown> {
  const req = (input && typeof input === 'object' ? input : {}) as { op?: unknown; url?: unknown; target?: unknown; direction?: unknown; root?: unknown; create?: unknown; tool?: unknown; input?: unknown; action?: unknown; selector?: unknown; x?: unknown; y?: unknown; base?: unknown };
  switch (req.op) {
    case 'app': {
      if (!introspect) throw new Error('App introspection is not available here.');
      if (req.action !== 'info' && req.action !== 'inspect' && req.action !== 'point' && req.action !== 'circle' && req.action !== 'highlight') {
        throw new Error('action must be info, inspect, point, circle or highlight.');
      }
      const target = {
        ...(typeof req.selector === 'string' && req.selector.trim() ? { selector: req.selector.slice(0, 300) } : {}),
        ...(typeof req.x === 'number' && typeof req.y === 'number' && Number.isFinite(req.x) && Number.isFinite(req.y) ? { x: req.x, y: req.y } : {}),
      };
      if (!approve || !await approve({ tool: 'islx_app', input: { action: req.action, ...target } })) {
        throw new Error('App inspection was not approved.');
      }
      return { ok: true, result: await introspect(req.action, target) };
    }
    case 'approve': {
      if (!approve) throw new Error('Approvals are not available in this app.');
      if (typeof req.tool !== 'string' || !req.tool) throw new Error('approve needs the tool name.');
      const toolInput = req.input && typeof req.input === 'object' && !Array.isArray(req.input) ? (req.input as Record<string, unknown>) : {};
      return { ok: true, approved: (await approve({ tool: req.tool, input: toolInput, fromClaude: true })) === true };
    }
    case 'create': {
      if (!create) throw new Error('Create is not available in this app.');
      if (typeof req.root !== 'string') throw new Error('create needs the workspace root.');
      const { item, done } = create(req.root, { ...(req.create as CreateRequest), by: 'agent' });
      const finished = await Promise.race([done, new Promise<null>((r) => setTimeout(r, CREATE_WAIT_MS))]);
      return finished
        ? { ok: finished.status === 'done', item: { ...finished, html: undefined }, ...(finished.error ? { error: finished.error } : {}) }
        : { ok: true, pending: true, item, message: `Still generating (${item.kind}). It appears on the Create board in SkimpCode when done: .islx/creative/create/${item.id}.*` };
    }
    case 'check': {
      if (!check) throw new Error('Checks are not available in this app.');
      if (typeof req.root !== 'string') throw new Error('check needs the workspace root.');
      return { ok: true, text: await check(req.root, typeof req.base === 'string' && req.base.trim() ? req.base.trim() : undefined) };
    }
    case 'test-app': {
      if (!testApp) throw new Error('App tests are not available in this app.');
      if (typeof req.root !== 'string') throw new Error('test-app needs the workspace root.');
      return { ok: true, text: await testApp(req.root) };
    }
    case 'back':
      if (!agent.back) throw new Error('Back is not available in this app.');
      return { ok: true, ...(await agent.back()) };
    case 'open':
      if (typeof req.url !== 'string' || !req.url.trim()) throw new Error('open needs a url.');
      return { ok: true, ...(await agent.open(req.url)) };
    case 'read':
      return { ok: true, page: await agent.read() };
    case 'screenshot':
      if (!agent.screenshot) throw new Error('Screenshots are not available in this app.');
      return { ok: true, shot: await agent.screenshot() };
    case 'point':
    case 'circle':
    case 'highlight':
      if (!agent.mark || typeof req.target !== 'number' || !Number.isSafeInteger(req.target) || req.target < 1) {
        throw new Error('Mark a numbered link or button from read.');
      }
      return agent.mark(req.op, req.target);
    case 'click':
      if (typeof req.target !== 'number' || !Number.isInteger(req.target)) throw new Error('click needs target: the number of a link or button from read.');
      return agent.act({ kind: 'click', target: req.target });
    case 'scroll':
      if (req.direction !== 'up' && req.direction !== 'down') throw new Error('scroll needs direction "up" or "down".');
      return agent.act({ kind: 'scroll', direction: req.direction });
    default:
      throw new Error('op must be open, read, screenshot, click, scroll or back.');
  }
}

export function startBrowserBridge(agent: AgentBrowserDriver | ((conversationId: string) => AgentBrowserDriver), create?: CreateRunner, approve?: ToolApprover, introspect?: AppIntrospector, check?: CheckRunner, testApp?: AppTestRunner): Promise<ConversationBrowserBridge> {
  // A credential belongs to the originating conversation, even if the foreground chat changes mid-turn.
  const routes = new Map<string, { id: string; token: string; lifetime: AbortController; skim: boolean }>();
  const pathFor = (id: string) => id ? `/browser/${encodeURIComponent(id)}` : '/browser';
  const addressFor = (base: string, id: string, skim = false) => {
    const path = pathFor(id) + (skim ? '/skim' : '');
    const route = routes.get(path) ?? { id, skim, token: randomBytes(32).toString('hex'), lifetime: new AbortController() };
    routes.set(path, route);
    return { url: base + path, token: route.token, ...(skim ? { skim: true as const } : {}) };
  };
  const server = createServer(async (req, res) => {
    const reply = (status: number, payload: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    const route = routes.get(req.url ?? '');
    if (!route) return reply(404, { ok: false, error: 'Unknown browser session.' });
    const expected = Buffer.from(`Bearer ${route.token}`);
    const given = Buffer.from(req.headers.authorization ?? '');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return reply(401, { ok: false, error: 'Unauthorized.' });
    if (req.method !== 'POST') return reply(404, { ok: false, error: 'POST /browser.' });
    try {
      const input = await body(req);
      if (routes.get(req.url!) !== route) throw new Error('The conversation has closed.');
      const driver = typeof agent === 'function' ? agent(route.id) : agent;
      const createForChat: CreateRunner | undefined = create && ((root, request) => create(root, { ...request, conversationId: route.id }));
      const gone = new AbortController();
      res.once('close', () => { if (!res.writableFinished) gone.abort(); });
      const checkForChat = check && ((root: string, base?: string) => check(route.id, root, base, gone.signal, route.skim));
      reply(200, await runBrowserBridgeOp(driver, input, createForChat, approve && ((r) => approve(route.id ? { ...r, conversationId: route.id } : r)), introspect, checkForChat, testApp && ((root) => testApp(root, gone.signal))));
    } catch (err) {
      reply(200, { ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  // Checks and app tests can run for minutes; keep the request open past Node's 5-minute default.
  server.requestTimeout = 10 * 60_000;
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') { reject(new Error('The browser bridge has no port.')); return; }
      server.unref();
      const base = `http://127.0.0.1:${address.port}`;
      resolve({
        ...addressFor(base, ''),
        forConversation: (id, skim) => addressFor(base, id, Boolean(id && skim)),
        forget: (id) => {
          if (!id) return;
          for (const [path, route] of routes) {
            if (route.id !== id) continue;
            route.lifetime.abort();
            routes.delete(path);
          }
        },
      });
    });
  });
}
