/**
 * The loopback fallback (RFC 8252 §7.3): a one-shot listener on 127.0.0.1 at a
 * random port, answering only GET /callback. Used when the morf://
 * scheme is not registered to this app (unpackaged dev runs, some Linux desktops).
 */
import { createServer, type Server } from 'node:http';
import { safeHandler } from './safe-http.js';

export interface LoopbackListener {
  readonly port: number;
  readonly redirectUri: string;
  close(): void;
}

const PAGE = (title: string, body: string) =>
  `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>${title}</title>` +
  `<style>body{font-family:system-ui;background:#09090b;color:#ededed;display:grid;place-items:center;min-height:100vh;margin:0}</style>` +
  `</head><body><main style="text-align:center"><h1>${title}</h1><p>${body}</p></main></body></html>`;

export function startLoopback(onCallback: (url: string) => Promise<boolean>): Promise<LoopbackListener> {
  return new Promise((resolve, reject) => {
    let server: Server | null = null;
    // Captured at listen time: address() is null once the server closes, while a request can still be in flight.
    let port: number | null = null;
    server = createServer(safeHandler('desktop-auth loopback', async (req, res) => {
      if (port === null) {
        res.writeHead(503, { 'content-type': 'text/plain', 'cache-control': 'no-store' }).end('Sign-in listener is not ready');
        return;
      }
      if (req.method !== 'GET' || !(req.url ?? '').startsWith('/callback?')) {
        res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
        return;
      }
      const ok = await onCallback(`http://127.0.0.1:${port}${req.url}`).catch(() => false);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(ok ? PAGE('SkimpCode is connected to Morf', 'You can close this tab and return to the app.') : PAGE('Sign-in did not finish', 'Return to the app to see why, then try again.'));
    }));
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server!.address();
      if (!addr || typeof addr === 'string') return reject(new Error('loopback listener has no port'));
      port = addr.port;
      resolve({
        port,
        redirectUri: `http://127.0.0.1:${port}/callback`,
        // Not closeIdleConnections(): the service closes from inside the callback, and Node counts a socket whose
        // request was read but not yet answered as idle, which would cut off the page the browser is waiting for.
        close: () => server.close(),
      });
    });
  });
}
