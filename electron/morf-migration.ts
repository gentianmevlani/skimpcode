import { app, shell, safeStorage } from 'electron';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { MorfArchive } from './morf-archive.js';
import { DesktopAuthService } from './morf-auth/desktop-auth-service.js';
import { TokenVault } from './morf-auth/token-vault.js';
import { startLoopback } from './morf-auth/loopback.js';
import { installVoice, voiceDir, voiceFiles } from './morf-voice-install.js';
import type { MorfRequest, MorfState } from '../shared/morf-migration.js';

const origin = 'https://trymorf.com';
export function migrationService(root: string, disposable: boolean) {
  const archive = new MorfArchive(join(root,'morf-imports'));
  const auth = new DesktopAuthService({
    origin, deviceName: 'SkimpCode', protocolRegistered: () => false, startLoopback,
    openExternal: url => shell.openExternal(url),
    fetch: (url,init) => fetch(url,{...init,redirect:'error', signal:AbortSignal.timeout(20000)}),
    vault: new TokenVault(join(root,'morf-account'), {
      available: () => !disposable && safeStorage.isEncryptionAvailable(),
      encrypt: text => safeStorage.encryptString(text), decrypt: bytes => safeStorage.decryptString(bytes),
    }, origin),
  });
  app.once('will-quit', () => auth.dispose());
  let ready: Promise<unknown> | undefined;
  let pending: { id: string; text: string; user?: string; sender: number } | undefined;
  const identity = () => auth.getAccount().account?.id;
  const initialize = () => ready ??= auth.init();
  const installed = () => Object.keys(voiceFiles).every(name => existsSync(join(voiceDir(root),name)));
  return {
    async checkCheckout() {
      await initialize();
      const previous = identity();
      const { account, status, error } = previous ? await auth.refreshAccount() : auth.getAccount();
      if (status === 'pending' || (previous && (error || account?.id !== previous))) {
        throw Error('Confirm your Morf plan in Settings → Morf migration before checkout.');
      }
      if (account && (!account.plan || account.plan.entitled || !['none','canceled'].includes(account.plan.status))) {
        throw Error('Review your existing Morf subscription in Settings → Morf migration before purchasing another plan.');
      }
    },
    async run(req: MorfRequest, sender: number, choose: () => Promise<string|null>): Promise<MorfState> {
      await initialize();
      const user = identity();
      const extra: Partial<MorfState> = {};
      switch (req.action) {
        case 'signIn': if (!user) await auth.signIn(); break;
        case 'refresh': await auth.refreshAccount(); break;
        case 'cancel': auth.cancelSignIn(); pending = undefined; break;
        case 'signOut': pending = undefined; await auth.signOut(); break;
        case 'portal':
          if (!user) throw Error('Connect Morf first.');
          await shell.openExternal(origin + '/api/paddle/portal');
          break;
        case 'voice':
          await installVoice(root, disposable ? root : join(app.getPath('appData'),'Morf'), async name => {
            const token = await auth.getAccessToken();
            if (!token) throw Error('Connect Morf to download the voice.');
            const res = await fetch(origin + '/api/desktop/voice/' + name, { headers:{authorization:'Bearer ' + token}, redirect:'error', signal:AbortSignal.timeout(600000) });
            if (!res.ok) throw Error('Voice download unavailable. Refresh your account and retry.');
            return new Uint8Array(await res.arrayBuffer());
          });
          extra.message = 'Voice verified and installed in SkimpCode.';
          break;
        case 'preview': {
          pending = undefined;
          const path = await choose();
          if (!path) break;
          const { text, receipt } = await archive.preview(path,user);
          pending = { text, id:receipt.id, user, sender };
          extra.preview = receipt;
          break;
        }
        case 'import':
          if (!pending || pending.sender !== sender || pending.user !== user || pending.id !== req.id) throw Error('Preview the transfer again.');
          extra.message = await archive.import(pending.text,pending.id,user);
          pending = undefined;
          break;
        case 'undo': await archive.undo(req.id ?? '',user); extra.message = 'Removed the imported copy.'; break;
        case 'read': extra.page = await archive.read(req.id ?? '',req.table ?? '',req.offset ?? 0,user); break;
        case 'status': break;
        default: throw Error('Unknown migration step.');
      }
      const current = identity();
      const damaged: string[] = [];
      const receipts = await archive.list(current, damaged);
      if (identity() !== current || ((extra.page || extra.preview) && user !== current)) throw Error('Account changed. Refresh and retry.');
      return { auth:auth.getAccount(), installed:installed(), receipts, damaged, ...extra };
    },
  };
}
