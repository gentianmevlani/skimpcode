import { afterEach, describe, expect, it, vi } from 'vitest';
import { DesktopAuthService } from '../electron/morf-auth/desktop-auth-service';
import type { AuthFetch } from '../electron/morf-auth/auth-client';
import { PROTOCOL_CALLBACK } from '../electron/morf-auth/callback-url';
import type { StoredTokens } from '../electron/morf-auth/token-vault';
import type { DesktopAccount } from '../shared/morf-auth';

const origin = 'https://accounts.example.test';
const account = (id: string): DesktopAccount => ({ id, email: `${id}@example.test`, name: id, image: null, workspace: null, session: { id: `session-${id}`, deviceName: 'Fixture', createdAt: '2026-11-01T12:00:00Z' } });
const a = account('a'), b = account('b');
const token = (id: string) => `wsd_at_${id.repeat(43)}`;
const pair = (id: string) => ({ access_token: token(id), refresh_token: `wsd_rt_${id.repeat(43)}`, expires_in: 3600, refresh_expires_in: 86400, token_type: 'Bearer' });
const reply = (body: unknown, status = 200) => ({ ok: status < 300, status, json: async () => body });
function gate() {
  let resolve!: (value: ReturnType<typeof reply>) => void, entered!: () => void;
  const started = new Promise<void>(accept => { entered = accept; });
  const pending = new Promise<ReturnType<typeof reply>>(accept => { resolve = accept; });
  return { started, resolve, run: () => { entered(); return pending; } };
}
const active: DesktopAuthService[] = [];
afterEach(() => { active.splice(0).forEach(service => service.dispose()); });
function fixture(saved = true) {
  let stored: StoredTokens | null = saved ? { accessToken: token('a'), refreshToken: `wsd_rt_${'a'.repeat(43)}`, accessExpiresAt: Date.now() + 3600_000, refreshExpiresAt: Date.now() + 86400_000, account: a } : null;
  const control: { refresh?: ReturnType<typeof gate>; exchange?: ReturnType<typeof gate>; oldMe?: ReturnType<typeof gate>; revoke?: ReturnType<typeof gate> } = {};
  const fetch: AuthFetch = async (url, init) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/revoke')) return control.revoke?.run() ?? reply({ ok: true });
    if (path.endsWith('/token')) {
      const grant = new URLSearchParams(init.body).get('grant_type');
      return grant === 'refresh_token' ? control.refresh?.run() ?? reply(pair('c')) : control.exchange?.run() ?? reply(pair('b'));
    }
    const current = init.headers.authorization === `Bearer ${token('b')}` ? b : a;
    if (current === a && control.oldMe) return control.oldMe.run();
    return reply({ user: current, workspace: null, session: current.session });
  };
  const onSignedIn = vi.fn();
  const service = new DesktopAuthService({ origin, fetch, deviceName: 'Fixture', protocolRegistered: () => true,
    startLoopback: async () => { throw new Error('No listener in this fixture.'); }, openExternal: async () => {}, onSignedIn,
    vault: { available: () => true, load: () => stored, save: value => { stored = structuredClone(value); return true; }, clear: () => { stored = null; } },
  });
  active.push(service);
  return { service, control, onSignedIn, stored: () => stored };
}
async function signInB(service: DesktopAuthService) {
  const snapshot = await service.signIn();
  const state = new URL(snapshot.pending!.url).searchParams.get('state');
  return service.handleCallback(`${PROTOCOL_CALLBACK}?code=wsd_code_${'b'.repeat(43)}&state=${encodeURIComponent(state!)}`);
}

describe('desktop session lifecycle protects business authority', () => {
  it('notifies local revocation before waiting for the server revoke', async () => {
    const t = fixture(); await t.service.init();
    const events: string[] = []; t.service.onAuthChanged(snapshot => events.push(snapshot.status));
    const revoke = t.control.revoke = gate();
    const pending = t.service.signOut(); await revoke.started;
    const notifiedBeforeResponse = events.at(-1) === 'signed-out';
    revoke.resolve(reply({ ok: true })); await pending;
    expect(notifiedBeforeResponse).toBe(true);
  });
  it('does not save or return a late rotated token after logout', async () => {
    const t = fixture(); await t.service.init();
    const refresh = t.control.refresh = gate(); const pending = t.service.forceRefresh(); await refresh.started;
    await t.service.signOut(); refresh.resolve(reply(pair('c')));
    expect(await pending).toBeNull(); expect(t.stored()).toBeNull(); expect(t.service.getAccount().status).toBe('signed-out');
  });
  it('does not clear the newer session when an old refresh is refused', async () => {
    const t = fixture(); await t.service.init();
    const refresh = t.control.refresh = gate(); const pending = t.service.forceRefresh(); await refresh.started;
    expect(await signInB(t.service)).toBe(true);
    refresh.resolve(reply({ error: 'invalid_grant' }, 400)); await pending;
    expect(t.service.getAccount().account?.id).toBe('b'); expect(t.stored()?.accessToken).toBe(token('b'));
  });
  it('does not finish an in-flight callback after logout', async () => {
    const t = fixture(false); const exchange = t.control.exchange = gate();
    const pending = signInB(t.service); await exchange.started;
    expect(t.service.getAccount().status).toBe('pending');
    await t.service.signOut(); exchange.resolve(reply(pair('b')));
    expect(await pending).toBe(false); expect(t.service.getAccount().status).toBe('signed-out'); expect(t.stored()).toBeNull();
  });
  it('does not bridge a restored account after logout while its lookup was delayed', async () => {
    const t = fixture(); const me = t.control.oldMe = gate(); const pending = t.service.init(); await me.started;
    await t.service.signOut(); me.resolve(reply({ user: a, session: a.session, workspace: null })); await pending;
    expect(t.onSignedIn).not.toHaveBeenCalled(); expect(t.stored()).toBeNull();
  });
  it('does not replace a new account with an old lookup response', async () => {
    const t = fixture(); await t.service.init();
    const me = t.control.oldMe = gate(); const pending = t.service.refreshAccount(); await me.started;
    expect(await signInB(t.service)).toBe(true);
    me.resolve(reply({ user: a, session: a.session, workspace: null })); await pending;
    expect(t.service.getAccount().account?.id).toBe('b'); expect(t.stored()?.account?.id).toBe('b');
  });
  it('cancels an exchange already in flight without saving late credentials', async () => {
    const t = fixture(false); const exchange = t.control.exchange = gate();
    const pending = signInB(t.service); await exchange.started;
    expect(t.service.getAccount().status).toBe('pending');
    t.service.cancelSignIn(); exchange.resolve(reply(pair('b')));
    expect(await pending).toBe(false); expect(t.stored()).toBeNull(); expect(t.onSignedIn).not.toHaveBeenCalled();
  });
  it('does not let old refresh cleanup remove the newer session’s single-flight promise', async () => {
    const t = fixture(); await t.service.init();
    const old = t.control.refresh = gate(); const before = t.service.forceRefresh(); await old.started;
    expect(await signInB(t.service)).toBe(true);
    const next = t.control.refresh = gate(); const pending = t.service.forceRefresh(); await next.started;
    old.resolve(reply(pair('c'))); expect(await before).toBeNull();
    const same = t.service.forceRefresh(); expect(same).toBe(pending);
    next.resolve(reply(pair('d'))); expect(await pending).toBe(token('d'));
  });
  it('does not save a late refresh after service disposal', async () => {
    const t = fixture(); await t.service.init();
    const refresh = t.control.refresh = gate(); const pending = t.service.forceRefresh(); await refresh.started;
    const saved = t.stored(); t.service.dispose(); refresh.resolve(reply(pair('c')));
    expect(await pending).toBeNull(); expect(t.stored()).toEqual(saved); expect(t.service.getAccount().status).toBe('signed-out');
  });
});

it('drops cached identity when the account endpoint revokes access', async () => {
  const t = fixture();
  const me = t.control.oldMe = gate();
  const pending = t.service.init();
  await me.started;
  me.resolve(reply({ error: 'invalid_token' }, 401));
  expect(await pending).toMatchObject({ status: 'signed-out', account: null });
  expect(t.stored()).toBeNull();
});
