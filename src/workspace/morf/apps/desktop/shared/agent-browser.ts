/**
 * The workspace browser. Agents receive a bounded page snapshot and can propose an action for the owner to approve.
 */

export const AGENT_BROWSER_CHANNELS = {
  /** Renderer → main: place the browser at a rect (content-area DIPs) and show it. */
  show: 'browser:show',
  /** Renderer → main: the frame moved or resized. */
  bounds: 'browser:bounds',
  /** Renderer → main: step aside (another view, a modal). Tabs stay open. */
  hide: 'browser:hide',
  /** Renderer → main: an owner command (navigate, back, forward, reload, tabs). */
  command: 'browser:command',
  observe: 'browser:observe',
  decide: 'browser:decide',
  /** Renderer → main: let the owner click one element on the page; resolves with it (or null on Escape). */
  pick: 'browser:pick',
  /** Jargonaut: Antigravity-derived agent browser control, takeover, telemetry, and WebMCP channels. */
  takeover: 'browser:takeover',
  handBack: 'browser:hand-back',
  telemetry: 'browser:telemetry',
  webmcpList: 'browser:webmcp-list',
  webmcpCall: 'browser:webmcp-call',
  /** Main → renderer: the tabs and the active page changed. */
  state: 'browser:state',
} as const;

export interface AgentBrowserTab {
  readonly id: number;
  readonly url: string;
  readonly title: string;
  readonly loading: boolean;
  readonly agentOwned?: boolean;
}

export type BrowserCursorPhase = 'idle' | 'browsing' | 'clicking' | 'scrolling' | 'typing' | 'thinking' | 'loading' | 'done';

export interface BrowserCursorState {
  readonly active: boolean;
  readonly x: number;
  readonly y: number;
  readonly phase: BrowserCursorPhase;
  readonly clickSeq: number;
  readonly intent?: string;
  readonly label?: string;
}

export interface BrowserAgentControlState {
  readonly controlled: boolean;
  readonly owned: boolean;
  readonly actorId: string;
  readonly actorLabel: string;
  readonly color: string;
  readonly pausedByUser: boolean;
  readonly protectedReason?: string;
}

export interface BrowserConsoleEntry {
  readonly level: 'error' | 'warning' | 'info' | 'debug';
  readonly message: string;
  readonly sourceId: string;
  readonly line: number;
  readonly at: number;
}

export interface BrowserNetworkEntry {
  readonly method: string;
  readonly url: string;
  readonly statusCode: number | null;
  readonly resourceType: string;
  readonly ok: boolean;
  readonly at: number;
}

export interface BrowserWebMcpTool {
  readonly name: string;
  readonly description: string;
  readonly readOnlyHint?: boolean;
  readonly inputSchema?: Record<string, unknown>;
}

export interface BrowserTelemetrySnapshot {
  readonly tabId: number | null;
  readonly url: string;
  readonly console: readonly BrowserConsoleEntry[];
  readonly network: readonly BrowserNetworkEntry[];
  readonly webMcpTools: readonly BrowserWebMcpTool[];
  readonly protectedReason: string | null;
}

export interface AgentBrowserState {
  readonly tabs: readonly AgentBrowserTab[];
  readonly activeId: number | null;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly action?: BrowserActionProposal;
  readonly agentControl?: BrowserAgentControlState | null;
  readonly cursor?: BrowserCursorState | null;
  readonly protectedSurface?: { readonly blocked: boolean; readonly reason: string } | null;
  readonly consoleCount?: number;
  readonly networkCount?: number;
}

export interface BrowserTarget { readonly id: number; readonly url: string }
export interface BrowserControl {
  readonly id: number;
  readonly kind: 'link' | 'button';
  readonly label: string;
  readonly destination?: string;
  /** Jargonaut: normalized 0..1 viewport coordinates for agent cursor telemetry. */
  readonly point?: { readonly x: number; readonly y: number };
}
export interface BrowserPageEvidence {
  readonly title: string;
  readonly url: string;
  readonly text: string;
  readonly controls: readonly BrowserControl[];
  readonly truncated: boolean;
}
export type BrowserAction = { readonly kind: 'click'; readonly target: number } | { readonly kind: 'scroll'; readonly direction: 'up' | 'down' };
export interface BrowserActionProposal { readonly id: string; readonly label: string; readonly url: string }

export type AgentBrowserCommand =
  | { readonly kind: 'navigate'; readonly input: string }
  | { readonly kind: 'back' | 'forward' | 'reload' | 'stop' | 'devtools' }
  | { readonly kind: 'new-tab'; readonly input?: string }
  | { readonly kind: 'close-tab' | 'select-tab'; readonly id: number };

export const EMPTY_BROWSER_STATE: AgentBrowserState = { tabs: [], activeId: null, canGoBack: false, canGoForward: false };

/** Where a fresh tab opens, and where searches go. */
export const BROWSER_HOME = 'https://www.google.com/';
const SEARCH = 'https://www.google.com/search?q=';
const MAX_INPUT = 2048;

/** The keys an agent may press, with their virtual key codes; Enter also carries its character. */
export const BROWSER_KEYS = {
  Enter: { code: 13, text: '\r' },
  Tab: { code: 9 },
  Escape: { code: 27 },
  Backspace: { code: 8 },
  Delete: { code: 46 },
  ArrowLeft: { code: 37 },
  ArrowUp: { code: 38 },
  ArrowRight: { code: 39 },
  ArrowDown: { code: 40 },
  Home: { code: 36 },
  End: { code: 35 },
  PageUp: { code: 33 },
  PageDown: { code: 34 },
} as const satisfies Record<string, { code: number; text?: string }>;
export type BrowserKey = keyof typeof BROWSER_KEYS;

/** Only ordinary web pages load in the browser (no file:, data:, javascript: or app schemes). */
export function isWebUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password;
  } catch {
    return false;
  }
}

/**
 * The address bar's input as a URL: a web address as typed, a bare host ("example.com", "localhost:3000")
 * with https (http for localhost), or anything else as a search. Null for empty or oversized input.
 */
export function toBrowserUrl(raw: string): string | null {
  const input = raw.trim();
  if (!input || input.length > MAX_INPUT) return null;
  if (/^https?:\/\//i.test(input)) return isWebUrl(input) ? new URL(input).toString() : null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(input) && !/^[^\s/]+:\d+(\/|$)/.test(input)) return null; // another scheme (file:, javascript:)
  if (!/\s/.test(input) && /^(localhost|\d{1,3}(\.\d{1,3}){3}|[^\s/]+\.[a-z]{2,})(:\d+)?(\/.*)?$/i.test(input)) {
    const local = /^(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(input);
    const url = `${local ? 'http' : 'https'}://${input}`;
    return isWebUrl(url) ? new URL(url).toString() : null;
  }
  return SEARCH + encodeURIComponent(input);
}

/** An element the owner picked in the workspace browser, for the agent to edit. */
export interface PickedElement {
  readonly url: string;
  readonly selector: string;
  readonly tag: string;
  readonly text: string;
  readonly html: string;
}

export interface AgentBrowserBridge {
  browserShow(rect: { x: number; y: number; width: number; height: number }): Promise<AgentBrowserState>;
  browserBounds(rect: { x: number; y: number; width: number; height: number }): Promise<void>;
  browserHide(): Promise<void>;
  browserCommand(command: AgentBrowserCommand): Promise<AgentBrowserState>;
  browserObserve(target: BrowserTarget): Promise<BrowserPageEvidence>;
  browserDecide(id: string, decision: 'approve' | 'dismiss'): Promise<{ readonly ok: boolean; readonly message: string }>;
  /** Owner clicks one element on the page; null when they press Escape. */
  browserPick?(): Promise<PickedElement | null>;
  browserTakeover?(): Promise<AgentBrowserState>;
  browserHandBack?(): Promise<AgentBrowserState>;
  browserTelemetry?(): Promise<BrowserTelemetrySnapshot>;
  browserWebMcpList?(): Promise<{ readonly ok: boolean; readonly tools: readonly BrowserWebMcpTool[]; readonly error?: string }>;
  browserWebMcpCall?(name: string, argsJson: string): Promise<{ readonly ok: boolean; readonly resultJson?: string; readonly error?: string }>;
  onBrowserState(listener: (state: AgentBrowserState) => void): () => void;
}
