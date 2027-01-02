import { useCallback, useEffect, useState } from 'react';
import { pickerOptions, type PickerModel } from '../../../shared/picker-models';
import { OPENCODE_MODELS } from '../../../shared/skimpcode-cloud';
import { islxDesktop, type AgentAccount, type IslxDesktop, type LocalRuntime } from './desktop';

interface PickerProfile {
  readonly id: string;
  readonly label: string;
  readonly provider: string;
  readonly detail: string;
}

interface PickerState {
  readonly openrouterDefaultModel?: string;
  readonly configuredKeys: Readonly<Record<string, boolean>>;
  readonly skimmerActive: boolean;
  readonly agents: AgentAccount[];
  readonly profiles: PickerProfile[];
  readonly served: PickerModel[];
  readonly cloud: PickerModel[];
  readonly files: LocalRuntime[];
  readonly loading: boolean;
}

interface PickerStore {
  state: PickerState;
  last: number;
  generation: number;
  inFlight: boolean;
  readonly listeners: Set<() => void>;
}

const EMPTY: PickerState = { configuredKeys: {}, skimmerActive: false, agents: [], profiles: [], served: [], cloud: [], files: [], loading: false };
const STALE_MS = 30_000;
const stores = new WeakMap<IslxDesktop, PickerStore>();

function storeFor(desk: IslxDesktop): PickerStore {
  let s = stores.get(desk);
  if (!s) {
    s = { state: EMPTY, last: 0, generation: 0, inFlight: false, listeners: new Set() };
    stores.set(desk, s);
  }
  return s;
}

function emit(store: PickerStore) {
  for (const fn of store.listeners) fn();
}

function refreshStore(desk: IslxDesktop, force = false, bypassUiStale = false) {
  const store = storeFor(desk);
  const now = Date.now();
  if (!force && !bypassUiStale && (store.inFlight || (store.last > 0 && now - store.last < STALE_MS))) return;
  const gen = ++store.generation;
  store.last = now;
  store.inFlight = true;
  if (!store.state.loading) {
    store.state = { ...store.state, loading: true };
    emit(store);
  }
  const current = () => gen === store.generation;
  const tasks: Promise<unknown>[] = [];
  if (desk.providerKeys) {
    tasks.push(Promise.resolve(desk.providerKeys()).catch(() => undefined).then(keys => {
      if (!current() || !keys) return;
      const configuredKeys: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(keys)) {
        if (v && typeof v === 'object' && 'configured' in v) configuredKeys[k] = Boolean((v as { configured?: boolean }).configured);
      }
      store.state = { ...store.state, openrouterDefaultModel: keys.openrouterDefaultModel, configuredKeys };
      emit(store);
    }));
  }
  if (desk.agentLogins) {
    tasks.push(Promise.all(['claude-code', 'codex'].map(async provider => {
      const rows = await desk.agentLogins!(provider, force).catch(() => []);
      return rows.length < 2 ? [] : rows.map(row => {
        const displayLabel = row.email && (/^Account \d+$/i.test(row.label) || row.label === 'Your login')
          ? `${row.label} (${row.email})`
          : row.label;
        const statusText = row.status === 'signed-out' ? 'Not signed in' : row.status === 'out' ? 'Out of usage' : 'Ready';
        return {
          provider,
          id: 'login:' + row.id,
          label: displayLabel,
          detail: (provider === 'codex' ? 'Codex' : 'Claude Code')
            + (row.email && !displayLabel.includes(row.email) ? ' · ' + row.email : '')
            + ' · ' + statusText,
        };
      });
    })).then(rows => {
      if (!current()) return;
      store.state = { ...store.state, profiles: rows.flat() };
      emit(store);
    }));
  }
  if (desk.servingModels) {
    tasks.push(desk.servingModels(force).catch(() => [] as PickerModel[]).then(served => {
      if (!current()) return;
      store.state = { ...store.state, served };
      emit(store);
    }));
  }
  if (desk.localModels) {
    tasks.push(desk.localModels(force).catch(() => [] as LocalRuntime[]).then(files => {
      if (!current()) return;
      store.state = { ...store.state, files };
      emit(store);
    }));
  }
  if (desk.agentAccounts) {
    tasks.push(desk.agentAccounts(force).catch(() => [] as AgentAccount[]).then(agents => {
      if (!current()) return;
      store.state = { ...store.state, agents };
      emit(store);
    }));
  }
  void Promise.allSettled(tasks).then(() => {
    if (!current()) return;
    store.inFlight = false;
    store.last = Date.now();
    store.state = { ...store.state, loading: false };
    emit(store);
  });
}

let focusRefs = 0;
let windowBlurred = false;
const onWindowBlur = () => {
  windowBlurred = true;
};
const onWindowFocus = () => {
  const returned = windowBlurred;
  windowBlurred = false;
  const desk = islxDesktop();
  if (!desk) return;
  const store = storeFor(desk);
  const force = returned && Date.now() - store.last >= 2_000;
  refreshStore(desk, force);
};

const onSettingsChanged = () => {
  const desk = islxDesktop();
  if (desk) refreshStore(desk, true);
};

const onAccountsRefreshed = () => {
  const desk = islxDesktop();
  if (desk) refreshStore(desk, false, true);
};

export function usePickerModels() {
  const desk = islxDesktop();
  const [state, setState] = useState<PickerState>(() => (desk ? storeFor(desk).state : EMPTY));

  useEffect(() => {
    const d = islxDesktop();
    if (!d) {
      setState(EMPTY);
      return undefined;
    }
    const store = storeFor(d);
    const sync = () => setState(store.state);
    store.listeners.add(sync);
    sync();
    refreshStore(d, false);
    if (focusRefs++ === 0) {
      window.addEventListener('blur', onWindowBlur);
      window.addEventListener('focus', onWindowFocus);
      window.addEventListener('islx:provider-settings-changed', onSettingsChanged);
      window.addEventListener('islx:accounts-refreshed', onAccountsRefreshed);
    }
    return () => {
      store.listeners.delete(sync);
      if (--focusRefs <= 0) {
        focusRefs = 0;
        windowBlurred = false;
        window.removeEventListener('blur', onWindowBlur);
        window.removeEventListener('focus', onWindowFocus);
        window.removeEventListener('islx:provider-settings-changed', onSettingsChanged);
        window.removeEventListener('islx:accounts-refreshed', onAccountsRefreshed);
      }
    };
  }, [desk]);

  const refresh = useCallback((force?: boolean | unknown) => {
    const d = islxDesktop();
    if (d) refreshStore(d, force === true);
  }, []);

  const { configuredKeys, skimmerActive, agents, profiles, served, cloud, files, loading } = state;
  const models = [...served, ...cloud];
  for (const agent of agents) {
    if (!agent.signedIn) continue;
    if (agent.id === 'opencode') for (const id of OPENCODE_MODELS) models.push({ provider: 'opencode', id, label: id });
  }
  const providers = pickerOptions.filter(p => p.id !== 'cursor' && models.some(m => m.provider === p.id));
  const offline = files.flatMap(r => r.models.filter(m => !served.some(s => s.id === m.name))
    .map(m => ({
      id: 'offline|' + r.id + '|' + m.name,
      label: m.name,
      disabled: true,
      detail: r.id === 'ollama' ? 'Start Ollama' : r.id === 'lmstudio' ? 'Start LM Studio server' :
        r.id === 'gpt4all' ? 'Start GPT4All server' : 'Cache or file · no matching chat server',
    })));
  return { openrouterDefaultModel: state.openrouterDefaultModel, configuredKeys, skimmerActive, agents, models, profiles, providers, offline, loading, refresh };
}
