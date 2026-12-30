/**
 * Request handlers for the main process's loopback HTTP servers. A throw or a rejected promise in a
 * handler would otherwise surface as Electron's "Uncaught Exception" dialog in the main process; here it
 * is logged and answered with a 500 (or the socket is ended when headers already went out).
 */
import type { IncomingMessage, ServerResponse } from 'node:http';

export type HttpHandler = (req: IncomingMessage, res: ServerResponse) => void | Promise<void>;

export function safeHandler(name: string, handler: HttpHandler, log: (msg: string) => void = (m) => console.error(m)): HttpHandler {
  const fail = (res: ServerResponse, err: unknown) => {
    log(`[${name}] request handler failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
    try {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }).end('Internal error');
      else if (!res.writableEnded) res.end();
    } catch {
      /* the socket is already gone */
    }
  };
  return (req, res) => {
    try {
      const out = handler(req, res);
      if (out && typeof (out as Promise<void>).then === 'function') (out as Promise<void>).catch((err) => fail(res, err));
    } catch (err) {
      fail(res, err);
    }
  };
}
