import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { islxDesktop, type AgentAccount, type AgentAccountView, type LocalRuntime, type ProviderKeys } from './desktop';

function accountsSignature(
  agents: readonly AgentAccount[],
  lists: Readonly<Record<string, readonly AgentAccountView[]>>,
  emails: readonly string[],
): string {
  const a = agents.map((g) => `${g.id}:${g.installed ? 1 : 0}:${g.signedIn ? 1 : 0}:${g.email ?? ''}:${g.plan ?? ''}:${g.method ?? ''}:${(g.models ?? []).map((m) => m.id).join(',')}`).join('|');
  const l = Object.entries(lists).map(([k, rows]) => `${k}=${rows.map((r) => `${r.id}:${r.status ?? ''}:${r.signedIn ? 1 : 0}:${r.email ?? ''}:${r.plan ?? ''}`).join(',')}`).join('|');
  return `${a}#${l}#${emails.join(',')}`;
}

/** Keys, agent CLI sign-ins and models on disk, re-read on demand (after a sign-in or a saved key). */
function useConnections(active: boolean) {
  const [keys, setKeys] = useState<ProviderKeys | null>(null);
  const [agents, setAgents] = useState<AgentAccount[]>([]);
  const [local, setLocal] = useState<LocalRuntime[]>([]);
  const [emails, setEmails] = useState<string[]>([]);
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState('');
  const generation = useRef(0);
  const lastRefresh = useRef(0);
  const pendingLoginUntil = useRef(0);
  const prevSignature = useRef<string | null>(null);
  const expectLogin = useCallback(() => { pendingLoginUntil.current = Date.now() + 3 * 60_000; }, []);
  const [lists, setLists] = useState<Record<string, AgentAccountView[]>>({});
  const profiles = Object.entries(lists).flatMap(([agent, accounts]) =>
    accounts.filter(a => a.dir).map(a => `${agent} · ${a.email || a.label} · ${a.status ?? 'unknown'}`));
  const [cloud, setCloud] = useState<string>();
  const refresh = useCallback((force = true) => {
    const d = islxDesktop();
    if (!d) return;
    const explicit = force !== false;
    if (!explicit && Date.now() - lastRefresh.current < 30_000) return;
    const ticket = ++generation.current;
    setChecking(true);
    setProblem('');
    void Promise.allSettled([
      d.providerKeys(),
      d.agentAccounts?.(explicit),
      d.localModels?.(explicit),
      Promise.all(['claude-code', 'codex'].map(async agent =>
        [agent, await d.agentLogins?.(agent, explicit) ?? []] as const)),
      d.cloudAccount?.({ type: 'usage' }),
      d.savedAccountEmails?.() ?? Promise.resolve([] as string[]),
    ]).then(([api, cli, models, logins, subscription, savedEmails]) => {
      if (ticket !== generation.current) return;
      const nextAgents = cli.status === 'fulfilled' ? cli.value ?? [] : [];
      const nextLists = logins.status === 'fulfilled' ? Object.fromEntries(logins.value) : {};
      const nextEmails = savedEmails.status === 'fulfilled' ? savedEmails.value ?? [] : [];
      setKeys(api.status === 'fulfilled' ? api.value : null);
      setAgents(nextAgents);
      setLocal(models.status === 'fulfilled' ? models.value ?? [] : []);
      setLists(nextLists);
      setEmails(nextEmails);
      const view = subscription.status === 'fulfilled' && subscription.value;
      setCloud(view && view.mode === 'live' && view.signedIn ? view.usage?.subscription : undefined);
      if ([api, cli, models, logins].some(r => r.status === 'rejected'))
        setProblem('Some account details are unavailable. Check again.');
      const sig = accountsSignature(nextAgents, nextLists, nextEmails);
      const changed = prevSignature.current !== null && sig !== prevSignature.current;
      if (changed) pendingLoginUntil.current = 0;
      if (changed || (explicit && prevSignature.current !== null)) {
        window.dispatchEvent(new Event('islx:accounts-refreshed'));
      }
      prevSignature.current = sig;
      // Only cache completed checks. Leaving mid-request must allow a fresh check on return.
      lastRefresh.current = Date.now();
      setChecking(false);
    });
  }, []);
  useEffect(() => {
    if (!active) return;
    let blurred = false;
    const onBlur = () => { blurred = true; };
    const onFocus = () => {
      const returned = blurred;
      blurred = false;
      const loginPending = pendingLoginUntil.current > Date.now();
      const shouldForce = loginPending || (returned && Date.now() - lastRefresh.current >= 2_000);
      refresh(shouldForce);
    };
    refresh(pendingLoginUntil.current > Date.now());
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    return () => {
      ++generation.current;
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
    };
  }, [active, refresh]);
  return { keys, setKeys, agents, local, cloud, profiles, lists, emails, setEmails, refresh, expectLogin, checking, problem };
}

const Accounts = createContext<ReturnType<typeof useConnections> | null>(null);

export function AccountProvider({ active, children }: { active: boolean; children: ReactNode }) {
  const value = useConnections(active);
  return <Accounts.Provider value={value}>{children}</Accounts.Provider>;
}

export function useAccountSources() {
  const sources = useContext(Accounts);
  if (!sources) throw new Error('Account controls require an AccountProvider.');
  return sources;
}
