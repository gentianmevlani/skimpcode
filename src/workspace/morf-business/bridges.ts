/** The names Morf's page looks for, each one a call into host.ts. Nothing here holds a key or a file path of its own. */
import { contextBridge, ipcRenderer, webUtils } from 'electron';

import { BUSINESS, DOCUMENTS_CHANGED } from './channels';
import { BILLING_MAIL_CHANNELS, type BillingMailBridge } from './apps/desktop/shared/billing-mail';
import { BUSINESS_FILE_CHANNELS as FILES, type BusinessFilesBridge } from './apps/desktop/shared/business-files';
import { CONNECTED_CHANNELS, type ConnectedBridge } from './apps/desktop/shared/connected-apps';
import { SQUARE_CHANNELS, type SquareBridge } from './apps/desktop/shared/square';

const call = (channel: string) => (...args: unknown[]) => ipcRenderer.invoke(channel, ...args);
/** Runs `listener` on every message; the answer stops it. */
const on = (channel: string) => (listener: () => void): (() => void) => {
  const run = () => listener();
  ipcRenderer.on(channel, run);
  return () => { ipcRenderer.removeListener(channel, run); };
};
const pathOf = (file: File): string => { try { return webUtils.getPathForFile(file); } catch { return ''; } };

export function exposeMyBusiness(): void {
  const files: Omit<BusinessFilesBridge, 'drag'> = {
    list: call(FILES.list),
    add: (scope, folder, dropped) => ipcRenderer.invoke(FILES.add, scope, folder, Array.from(dropped, pathOf).filter(Boolean).slice(0, 200)),
    save: call(FILES.save), savePdf: call(FILES.savePdf), open: call(FILES.open), reveal: call(FILES.reveal), create: call(FILES.create),
    onChanged: on(FILES.changed),
  };
  const connected: ConnectedBridge = {
    status: call(CONNECTED_CHANNELS.status), connect: call(CONNECTED_CHANNELS.connect),
    pull: (source, r) => ipcRenderer.invoke(CONNECTED_CHANNELS.pull, source, { since: r.since, merchant: r.merchant }),
    stripeCharge: call(CONNECTED_CHANNELS.stripeCharge),
  };
  const square: SquareBridge = {
    status: call(SQUARE_CHANNELS.status), connect: call(SQUARE_CHANNELS.connect),
    pull: (r) => ipcRenderer.invoke(SQUARE_CHANNELS.pull, { since: r.since, merchant: r.merchant }),
  };
  const mail: BillingMailBridge = { open: call(BILLING_MAIL_CHANNELS.open) };
  const { listDocuments, readDocument, draftDocument, exportDocument, ...canvas } = BUSINESS;
  contextBridge.exposeInMainWorld('morfCanvas', { ...Object.fromEntries(Object.entries(canvas).map(([name, channel]) => [name, call(channel)])), readMadeDocument: call(readDocument) });
  contextBridge.exposeInMainWorld('morfDocs', { canvasList: call(listDocuments), canvasExport: call(exportDocument), onCanvasEvent: (listener: (e: { type: string }) => void) => on(DOCUMENTS_CHANGED)(() => listener({ type: 'changed' })), draft: call(draftDocument) });
  contextBridge.exposeInMainWorld('morfConnected', connected);
  contextBridge.exposeInMainWorld('morfSquare', square);
  contextBridge.exposeInMainWorld('morfBillingMail', mail);
  contextBridge.exposeInMainWorld('morfBusinessFiles', files);
}
