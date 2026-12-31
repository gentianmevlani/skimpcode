/** The strip on Home about Banzai, our other app: what it adds to the agents here, and one press to connect it. */
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import logo from '../../assets/banzai-logo.webp';
import { api, BANZAI, serverOf, type McpServer } from './mcp-settings';
import { errText, type V4Ctx } from './model';
import './banzai.css';

const HIDDEN = 'islx.banzai.hidden';

/** Shown until it is connected or closed. */
export function BanzaiBanner({ ctx }: { readonly ctx: V4Ctx }) {
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!api() || localStorage.getItem(HIDDEN)) return;
    void (api()!('list') as Promise<McpServer[]>).then((all) => setShown(!all.some((s) => s.name === BANZAI.name)), () => undefined);
  }, []);

  const connect = async () => {
    setBusy(true);
    try {
      const server = serverOf(BANZAI, '');
      const { ok } = await api()!('test', server) as { ok: boolean };
      if (!ok) { ctx.toast('Banzai didn’t answer. Check that it is in your Applications folder, then try again.', 'error'); return; }
      const saved = await api()!('list') as McpServer[];
      await api()!('save', [...saved.filter((s) => s.name !== server.name), server]);
      setShown(false);
      ctx.toast('Banzai is connected. You can turn it off in Settings, under MCP servers.');
    } catch (err) { ctx.toast(errText(err), 'error'); } finally { setBusy(false); }
  };

  if (!shown) return null;
  return (
    <section className="mc-fleet mc-banzai" aria-label="Banzai" data-testid="banzai-banner">
      <img src={logo} width={52} height={52} alt="" />
      <div>
        <h2>Give your agents hands with Banzai</h2>
        <p>Our other Mac app lets them read the screen, click and type in your apps without asking each time. Send, Pay and Delete buttons stay blocked. 25 actions free, then a Banzai plan.</p>
      </div>
      <a className="btn small" href="https://saybanzai.com/" target="_blank" rel="noreferrer">Get Banzai</a>
      <button type="button" className="btn small primary" disabled={busy} onClick={() => void connect()} data-testid="banzai-connect">{busy ? 'Connecting…' : 'Connect'}</button>
      <button type="button" className="mc-quiet" aria-label="Hide this" title="Hide this" onClick={() => { localStorage.setItem(HIDDEN, '1'); setShown(false); }} data-testid="banzai-hide"><X size={15} aria-hidden="true" /></button>
    </section>
  );
}
