/** Renderer access to integrations: the preload bridge in Electron, the mock in the browser preview. */
import { useCallback, useEffect, useState } from 'react';

import type { IntegrationsBridge, IntegrationsOverview } from '../../../shared/integrations';
import { createMockIntegrationsBridge } from './mock';

let fallback: IntegrationsBridge | null = null;

export function integrationsBridge(): IntegrationsBridge | null {
  if (typeof window === 'undefined') return null;
  if (window.wholestackIntegrations) return window.wholestackIntegrations;
  // Only the plain-browser preview gets the mock; inside Electron a missing bridge is a real fault.
  if (window.__volitionMock || !/\bElectron\//.test(navigator.userAgent)) {
    fallback ??= createMockIntegrationsBridge({ openrouter: { apiKey: 'sk-or-v1-preview0000000000000000000000000000a1b2' } });
    // Like the hub mock, the preview mock sits on window so the preview can be scripted.
    window.wholestackIntegrations = fallback;
    return fallback;
  }
  return null;
}

export function useIntegrationsOverview(): { overview: IntegrationsOverview | null; error: string | null; refresh: () => void; bridge: IntegrationsBridge | null } {
  const bridge = integrationsBridge();
  const [overview, setOverview] = useState<IntegrationsOverview | null>(null);
  const [error, setError] = useState<string | null>(bridge ? null : 'Integrations are unavailable: the app bridge did not load.');
  const refresh = useCallback(() => {
    if (!bridge) return;
    bridge.overview().then(value => { setOverview(value); setError(null); }, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [bridge]);
  useEffect(() => {
    refresh();
    return bridge?.onChanged(value => { setOverview(value); setError(null); });
  }, [bridge, refresh]);
  return { overview, error, refresh, bridge };
}

export function relTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}
