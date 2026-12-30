/**
 * In-memory IntegrationsBridge for the browser preview (vite) and renderer tests.
 * Mirrors main's rules: validates fields, keeps secrets in a closure, and only
 * ever returns masked values. Test calls "succeed" unless the key contains "bad".
 */
import {
  DEFAULT_ZETA_MODELS,
  getIntegration,
  INTEGRATIONS,
  maskSecret,
  normalizeZetaModels,
  validateFieldValues,
  type ConnectResult,
  type DeviceFlowEvent,
  type IntegrationId,
  type IntegrationsBridge,
  type IntegrationsOverview,
  type IntegrationStatus,
  type IntegrationTestResult,
  type ZetaModelSettings,
} from '../../../shared/integrations';

interface Entry {
  authType: IntegrationStatus['authType'];
  secrets: Record<string, { value: string; updatedAt: string }>;
  settings: Record<string, string>;
  connectedAt: string;
  lastTest: IntegrationTestResult | null;
  accountLabel: string | null;
}

export function createMockIntegrationsBridge(seed: Partial<Record<IntegrationId, Record<string, string>>> = {}): IntegrationsBridge {
  const entries = new Map<IntegrationId, Entry>();
  let models: ZetaModelSettings = DEFAULT_ZETA_MODELS;
  const changed = new Set<(o: IntegrationsOverview) => void>();
  const flowListeners = new Set<(e: DeviceFlowEvent) => void>();
  const now = () => new Date().toISOString();

  const status = (id: IntegrationId): IntegrationStatus => {
    const e = entries.get(id);
    if (!e) return { id, status: 'disconnected', authType: null, accountLabel: null, connectedAt: null, secrets: [], settings: {}, lastTest: null, envFallback: false };
    return {
      id,
      status: !e.lastTest ? 'unverified' : e.lastTest.ok ? 'connected' : 'error',
      authType: e.authType,
      accountLabel: e.accountLabel,
      connectedAt: e.connectedAt,
      secrets: Object.entries(e.secrets).map(([field, s]) => ({ field, masked: maskSecret(s.value), updatedAt: s.updatedAt })),
      settings: { ...e.settings },
      lastTest: e.lastTest,
      envFallback: false,
    };
  };
  const overview = (): IntegrationsOverview => ({
    integrations: INTEGRATIONS.map((d) => status(d.id)),
    keychainAvailable: true,
    signInReady: { github: true, google: false },
  });
  const emit = () => {
    const o = overview();
    for (const l of changed) l(o);
  };
  const test = (id: IntegrationId): IntegrationTestResult => {
    const e = entries.get(id);
    const bad = !e || Object.values(e.secrets).some((s) => s.value.includes('bad'));
    const def = getIntegration(id);
    const label = bad ? null : id === 'github' ? 'lacey' : id === 'stripe' ? 'Test mode' : 'Preview account';
    const r: IntegrationTestResult = {
      ok: !bad, status: bad ? 401 : 200, ms: 120, testedAt: now(), accountLabel: label,
      message: bad ? def.id === 'stripe' ? 'Stripe did not accept the key. Copy a fresh restricted or secret key from the Stripe Dashboard and paste it again.' : `${def.name} did not accept the key. Copy a fresh key from its dashboard and paste it again.` : `Connected to ${def.name} as ${label}.`,
    };
    if (e) {
      e.lastTest = r;
      if (r.ok) e.accountLabel = label;
    }
    return r;
  };
  const store = (id: IntegrationId, authType: IntegrationStatus['authType'], secrets: Record<string, string>, settings: Record<string, string>, doTest: boolean): ConnectResult => {
    const prev = entries.get(id);
    const e: Entry = prev ?? { authType, secrets: {}, settings: {}, connectedAt: now(), lastTest: null, accountLabel: null };
    for (const [k, v] of Object.entries(secrets)) e.secrets[k] = { value: v, updatedAt: now() };
    Object.assign(e.settings, settings);
    entries.set(id, e);
    const t = doTest ? test(id) : null;
    emit();
    return { ok: true, status: status(id), test: t };
  };
  const connect = (id: IntegrationId, values: Readonly<Record<string, string>>, opts?: { test?: boolean }): ConnectResult => {
    const def = getIntegration(id);
    const { values: v, errors } = validateFieldValues(def, values, { partial: entries.has(id) });
    if (Object.keys(errors).length) return { ok: false, errors, message: Object.values(errors)[0]! };
    const secrets: Record<string, string> = {};
    const settings: Record<string, string> = {};
    for (const f of def.fields) if (v[f.key] !== undefined) (f.secret ? secrets : settings)[f.key] = v[f.key]!;
    return store(id, 'api-key', secrets, settings, opts?.test !== false);
  };
  for (const [id, values] of Object.entries(seed)) connect(id as IntegrationId, values!, { test: true });

  return {
    overview: async () => overview(),
    connect: async (id, values, opts) => connect(id, values, opts),
    rotate: async (id, field, value) => {
      if (!entries.has(id)) return { ok: false, errors: {}, message: 'Not connected' };
      const def = getIntegration(id);
      const { values, errors } = validateFieldValues(def, { [field]: value }, { partial: true });
      if (!values[field]) return { ok: false, errors, message: errors[field] ?? 'Required' };
      return store(id, entries.get(id)!.authType, { [field]: values[field]! }, {}, true);
    },
    disconnect: async (id) => {
      entries.delete(id);
      emit();
      return status(id);
    },
    test: async (id) => {
      const r = test(id);
      emit();
      return r;
    },
    startDeviceFlow: async (id) => {
      const flowId = `mock-${Date.now()}`;
      setTimeout(() => {
        const res = store(id, 'device-flow', { token: 'gho_previewpreviewpreviewpreview1234' }, {}, true);
        for (const l of flowListeners) l(res.ok ? { flowId, state: 'connected', status: res.status } : { flowId, state: 'failed', message: res.message });
      }, 2500);
      return { flowId, userCode: 'WDJB-MJHT', verificationUri: 'https://github.com/login/device', expiresAt: new Date(Date.now() + 900_000).toISOString(), intervalSec: 5 };
    },
    cancelDeviceFlow: async () => {},
    onDeviceFlow: (l) => {
      flowListeners.add(l);
      return () => flowListeners.delete(l);
    },
    startOAuth: async () => ({ ok: false, errors: {}, message: 'Google sign-in needs a Desktop OAuth client ID in WHOLESTACK_GOOGLE_CLIENT_ID.' }),
    openExternal: async (id, which) => {
      const d = getIntegration(id);
      window.open(which === 'docs' ? d.docsUrl : which === 'device' ? 'https://github.com/login/device' : which === 'connect' ? (d.connectUrl ?? d.keyUrl ?? d.docsUrl) : (d.keyUrl ?? d.docsUrl), '_blank', 'noopener');
    },
    // The preview has no main process: it reads nothing and reports that nothing was copied.
    connectFromClipboard: async () => null,
    getModels: async () => models,
    setModels: async (s) => {
      models = normalizeZetaModels(s);
      emit();
      return models;
    },
    onChanged: (l) => {
      changed.add(l);
      return () => changed.delete(l);
    },
  };
}
