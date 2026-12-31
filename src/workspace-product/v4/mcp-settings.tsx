import { useEffect, useState } from 'react';
import type { FeedId } from '../../../shared/feeds/integration-feeds';
import { BrandTile } from './home/service-widgets';
import { errText, type V4Ctx } from './model';

export interface McpServer {
  readonly name: string; readonly enabled: boolean;
  readonly command?: string; readonly args?: readonly string[]; readonly env?: Readonly<Record<string, string>>;
  readonly url?: string; readonly headers?: Readonly<Record<string, string>>;
}
type Api = (op: 'list' | 'save' | 'import' | 'test', payload?: unknown) => Promise<unknown>;
export const api = () => (window as unknown as { islx?: { mcp?: Api } }).islx?.mcp;

interface Popular extends Omit<McpServer, 'enabled'> {
  readonly title: string;
  readonly about: string;
  readonly brand?: FeedId;
  /** What the server signs in with, the page that makes one, and the variable it reads. No variable: it goes in the Authorization header. */
  readonly key?: { readonly label: string; readonly page: string; readonly env?: string };
}
const npx = (...args: string[]) => ({ command: 'npx', args: ['-y', ...args] });

/** Our own Mac app. Its tool server ships inside it and runs on its own binary, so there is nothing else to install. */
export const BANZAI: Popular = {
  name: 'banzai', title: 'Banzai', about: 'Works your Mac apps. 25 free actions, then a plan',
  command: '/Applications/Banzai.app/Contents/MacOS/Banzai',
  args: ['--input-type=module', '-e', "(await import('/Applications/Banzai.app/Contents/Resources/app/electron/banzai-mcp.mjs')).startBanzaiMcpServer()"],
  env: { ELECTRON_RUN_AS_NODE: '1' },
};

/** Servers people add most, as their own makers' setup pages describe them. */
export const POPULAR: readonly Popular[] = [
  BANZAI,
  { name: 'context7', title: 'Context7', about: 'Current docs for the libraries you use', url: 'https://mcp.context7.com/mcp' },
  { name: 'playwright', title: 'Playwright', about: 'Opens pages, clicks and checks them', ...npx('@playwright/mcp@latest') },
  { name: 'github', title: 'GitHub', about: 'Repositories, issues and pull requests', brand: 'github', url: 'https://api.githubcopilot.com/mcp/', key: { label: 'Personal access token', page: 'https://github.com/settings/personal-access-tokens' } },
  { name: 'supabase', title: 'Supabase', about: 'Your database and project, read only', brand: 'supabase', url: 'https://mcp.supabase.com/mcp?read_only=true', key: { label: 'Access token', page: 'https://supabase.com/dashboard/account/tokens' } },
  { name: 'linear', title: 'Linear', about: 'Issues, projects and cycles', brand: 'linear', url: 'https://mcp.linear.app/mcp', key: { label: 'API key', page: 'https://linear.app/settings/account/security' } },
  { name: 'notion', title: 'Notion', about: 'Pages and databases you share with it', ...npx('@notionhq/notion-mcp-server'), key: { label: 'Integration token', page: 'https://www.notion.so/profile/integrations', env: 'NOTION_TOKEN' } },
  { name: 'stripe', title: 'Stripe', about: 'Customers, payments and products', brand: 'stripe', url: 'https://mcp.stripe.com', key: { label: 'Agent API key', page: 'https://dashboard.stripe.com/apikeys' } },
  { name: 'sentry', title: 'Sentry', about: 'Errors from your live apps', brand: 'sentry', ...npx('@sentry/mcp-server@latest'), key: { label: 'User token', page: 'https://sentry.io/settings/account/api/auth-tokens/', env: 'SENTRY_AUTH_TOKEN' } },
  { name: 'chrome-devtools', title: 'Chrome DevTools', about: 'Speed, network and console of a page', ...npx('chrome-devtools-mcp@latest') },
  { name: 'shadcn', title: 'shadcn/ui', about: 'Finds and installs components', ...npx('shadcn@latest', 'mcp') },
  { name: 'firecrawl', title: 'Firecrawl', about: 'Reads whole websites', ...npx('firecrawl-mcp@latest'), key: { label: 'API key', page: 'https://www.firecrawl.dev/app/api-keys', env: 'FIRECRAWL_API_KEY' } },
  { name: 'exa', title: 'Exa', about: 'Web search made for agents', url: 'https://mcp.exa.ai/mcp' },
  { name: 'cloudflare-docs', title: 'Cloudflare docs', about: 'Workers, Pages, R2 and the rest', brand: 'cloudflare', url: 'https://docs.mcp.cloudflare.com/mcp' },
  { name: 'huggingface', title: 'Hugging Face', about: 'Models, datasets and Spaces', url: 'https://huggingface.co/mcp' },
  { name: 'deepwiki', title: 'DeepWiki', about: 'Answers about any public repository', url: 'https://mcp.deepwiki.com/mcp' },
];

export const serverOf = ({ name, command, args, env, url, key }: Popular, secret: string): McpServer => ({
  name, enabled: true,
  ...(url ? { url, ...(key && { headers: { Authorization: `Bearer ${secret.trim()}` } }) } : { command, args, ...(env && { env }), ...(key?.env && { env: { ...env, [key.env]: secret.trim() } }) }),
});

const EXAMPLE = '{\n  "mcpServers": {\n    "github": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"], "env": { "GITHUB_TOKEN": "…" } }\n  }\n}';
const describe = (s: McpServer) => s.url ?? [s.command, ...(s.args ?? [])].join(' ');

/** Add, import, test, enable and remove the user's MCP servers. */
export function McpServersPanel({ ctx }: { readonly ctx: V4Ctx }) {
  const [servers, setServers] = useState<readonly McpServer[] | null>(null);
  const [paste, setPaste] = useState('');
  const [adding, setAdding] = useState(false);
  const [asking, setAsking] = useState('');
  const [secret, setSecret] = useState('');
  const [tested, setTested] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!api()) { setServers([]); return; }
    void (api()!('list') as Promise<McpServer[]>).then(setServers, (e: unknown) => ctx.toast(errText(e)));
  }, [ctx]);

  const save = async (next: readonly McpServer[]) => {
    try { setServers(await api()!('save', next) as McpServer[]); return true; } catch (err) { ctx.toast(`Not saved: ${errText(err)}`); return false; }
  };
  const add = async (p: Popular) => {
    if (!await save([...(servers ?? []), serverOf(p, secret)])) return;
    setAsking('');
    setSecret('');
  };
  const importPaste = async () => {
    try {
      const incoming = await api()!('import', paste) as McpServer[];
      const merged = [...(servers ?? []).filter((s) => !incoming.some((i) => i.name === s.name)), ...incoming];
      await save(merged);
      setPaste('');
      setAdding(false);
      ctx.toast(`Added ${incoming.map((s) => s.name).join(', ')}.`);
    } catch (err) { ctx.toast(errText(err)); }
  };
  const test = async (s: McpServer) => {
    setTested((t) => ({ ...t, [s.name]: 'Starting…' }));
    try {
      const r = await api()!('test', s) as { ok: boolean; tools: string[]; note?: string };
      setTested((t) => ({ ...t, [s.name]: r.ok ? (r.tools.length ? `${r.tools.length} tool${r.tools.length === 1 ? '' : 's'}: ${r.tools.slice(0, 8).join(', ')}${r.tools.length > 8 ? '…' : ''}` : r.note ?? 'OK') : `Failed: ${r.note}` }));
    } catch (err) { setTested((t) => ({ ...t, [s.name]: `Failed: ${errText(err)}` })); }
  };

  if (!api()) return <p className="muted">MCP servers need the desktop app.</p>;
  return (
    <div className="v4-mcp" data-testid="mcp-settings">
      {servers?.map((s) => (
        <div key={s.name} className="v4-mcp-row">
          <label className="v4-pr-check" title={s.enabled ? 'Enabled' : 'Disabled'}>
            <input type="checkbox" checked={s.enabled} onChange={(e) => void save(servers.map((x) => (x.name === s.name ? { ...x, enabled: e.target.checked } : x)))} aria-label={`Enable ${s.name}`} />
          </label>
          <div className="v4-mcp-copy">
            <span><b>{s.name}</b> <small className="muted">{s.url ? 'http' : 'stdio'}</small></span>
            <code>{describe(s)}</code>
            {tested[s.name] ? <small className="muted">{tested[s.name]}</small> : null}
          </div>
          <button type="button" className="btn tiny" onClick={() => void test(s)}>Test</button>
          <button type="button" className="btn tiny" onClick={() => void save(servers.filter((x) => x.name !== s.name))}>Remove</button>
        </div>
      ))}
      {servers ? <ul className="v4-mcp-popular" aria-label="Popular servers">
        {POPULAR.map((p) => {
          const added = servers.some((s) => s.name === p.name);
          return (
            <li key={p.name}>
              {p.brand ? <BrandTile id={p.brand} size={28} /> : <span className="iw-mark" aria-hidden="true">{p.title[0]}</span>}
              <span><b>{p.title}</b><small>{p.about}</small></span>
              {added ? <small className="muted">Added</small> : asking === p.name ? null
                : <button type="button" className="btn tiny" aria-label={`Add ${p.title}`} data-testid={`mcp-add-${p.name}`}
                  onClick={() => { if (p.key) { setSecret(''); setAsking(p.name); } else void add(p); }}>Add</button>}
              {asking === p.name && !added && p.key ? (
                <form onSubmit={(e) => { e.preventDefault(); if (secret.trim()) void add(p); }}>
                  <input className="v4-input" type="password" autoFocus autoComplete="off" spellCheck={false} aria-label={`${p.title} ${p.key.label}`} placeholder={p.key.label} value={secret} onChange={(e) => setSecret(e.target.value)} data-testid="mcp-key" />
                  <a href={p.key.page} target="_blank" rel="noreferrer">Get one</a>
                  <button type="button" className="btn tiny" onClick={() => setAsking('')}>Cancel</button>
                  <button type="submit" className="btn tiny primary" disabled={!secret.trim()}>Add</button>
                </form>
              ) : null}
            </li>
          );
        })}
      </ul> : null}
      {adding ? (
        <div className="v4-pr-form">
          <textarea rows={8} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={EXAMPLE} aria-label="MCP servers JSON" data-testid="mcp-paste" />
          <div className="row v4-pr-actions">
            <span className="muted">Paste an <code>mcpServers</code> block from Claude, Cursor or a server's README. Use <code>"url"</code> for HTTP servers.</span>
            <button type="button" className="btn small" onClick={() => { setAdding(false); setPaste(''); }}>Cancel</button>
            <button type="button" className="btn small primary" disabled={!paste.trim()} onClick={() => void importPaste()}>Add</button>
          </div>
        </div>
      ) : (
        <div className="row v4-pr-actions"><button type="button" className="btn small" onClick={() => setAdding(true)} data-testid="mcp-add">Add another server…</button></div>
      )}
    </div>
  );
}
