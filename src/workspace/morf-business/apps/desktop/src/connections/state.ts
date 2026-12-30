/**
 * What a connected app is, in the owner's words (owner, 2026-11-11: "Finish the connected-app experience so a new user can
 * begin without understanding integration architecture ... State from actual integration state: connected, connecting,
 * reconnect required, unavailable, failed. Distinguish similar account names via workspace/account info.").
 *
 * Pure: everything here is derived from the masked overview main sends (shared/integrations.ts). No secret reaches the
 * renderer, so none can reach a view, a reference or a widget.
 */
import { getIntegration, isIntegrationId, type IntegrationDef, type IntegrationId, type IntegrationsOverview, type IntegrationStatus } from '../../shared/integrations';

export type ConnectionState =
  /** Saved and the last check passed (or it was saved and not checked yet). */
  | 'connected'
  /** A sign-in or key check is under way. */
  | 'connecting'
  /** The provider turned the key or sign-in down: expired, revoked, or missing a permission. */
  | 'reconnect'
  /** It cannot be connected from this Mac or this build. */
  | 'unavailable'
  /** Saved, but the last check could not reach the provider or failed for another reason. */
  | 'failed'
  /** Not connected yet. */
  | 'available';

export type ConnectMethod = 'sign-in' | 'device' | 'key';

export interface ConnectionView {
  readonly id: IntegrationId;
  readonly name: string;
  readonly state: ConnectionState;
  /** Who it is connected as, when the provider said. */
  readonly account: string | null;
  /** The workspace, team or organization, when the provider said. */
  readonly workspace: string | null;
  /**
   * Which credentials these are: changes when the account, workspace or key changes, so anything read under the old one
   * can be dropped. Null when not connected.
   */
  readonly identity: string | null;
  /** How it connects: browser sign-in, a device code, or a key. */
  readonly methods: readonly ConnectMethod[];
  /** One plain line on its state. */
  readonly detail: string;
  /** The end of the saved key (`…a1b2`), to tell two keys for the same account name apart. Never the key. */
  readonly keyHint: string | null;
}

/** The service a capability's `needs` entry stands for: `composio:slack` runs through Composio. */
export function serviceOfNeed(need: string): IntegrationId | null {
  const head = need.split(':')[0]!.trim().toLowerCase();
  return isIntegrationId(head) ? head : null;
}

export function methodsOf(def: IntegrationDef, signInReady: boolean): ConnectMethod[] {
  const out: ConnectMethod[] = [];
  if (def.authTypes.includes('oauth') && signInReady) out.push('sign-in');
  if (def.authTypes.includes('device-flow') && signInReady) out.push('device');
  if (def.authTypes.includes('api-key')) out.push('key');
  return out;
}

/** 401/403, an `ok:false` "rejected", or a scope refusal: only a new key or sign-in fixes it. */
export function needsReconnect(status: IntegrationStatus): boolean {
  const t = status.lastTest;
  if (!t || t.ok) return false;
  return t.status === 401 || t.status === 403 || /\b(?:rejected|revoked|expired|invalid_auth|token_revoked|lack permission)\b/i.test(t.message);
}

export function identityOf(status: IntegrationStatus): string | null {
  if (status.status === 'disconnected') return null;
  return [status.id, status.accountLabel ?? '', status.workspaceLabel ?? '', status.connectedAt ?? ''].join('|');
}

export function viewOf(status: IntegrationStatus, overview: Pick<IntegrationsOverview, 'keychainAvailable' | 'signInReady'>, connecting = false): ConnectionView {
  const def = getIntegration(status.id);
  const methods = methodsOf(def, Boolean(overview.signInReady[status.id]));
  const base = {
    id: status.id,
    name: def.name,
    account: status.accountLabel,
    workspace: status.workspaceLabel ?? null,
    identity: identityOf(status),
    methods,
    keyHint: status.secrets[0]?.masked.split('…')[1] ? `…${status.secrets[0].masked.split('…')[1]}` : null,
  };
  if (connecting) return { ...base, state: 'connecting', detail: `Connecting ${def.name}…` };
  if (status.status === 'disconnected') {
    if (!overview.keychainAvailable) return { ...base, state: 'unavailable', detail: "This Mac's keychain can't be used, so nothing can be saved safely." };
    if (!methods.length) return { ...base, state: 'unavailable', detail: `Sign-in for ${def.name} isn't set up in this version of SkimpCode.` };
    return { ...base, state: 'available', detail: 'Not connected.' };
  }
  if (status.status === 'connected') return { ...base, state: 'connected', detail: 'Connected.' };
  if (status.status === 'unverified') return { ...base, state: 'connected', detail: 'Saved. Not checked yet.' };
  if (needsReconnect(status)) return { ...base, state: 'reconnect', detail: `${def.name} turned the connection down. Reconnect to keep using it.` };
  return { ...base, state: 'failed', detail: status.lastTest?.message ?? `${def.name} couldn't be checked.` };
}

/**
 * The line that names an account so it can't be mistaken for another: the account, its workspace, and, when another
 * connection shows the very same name, which service and which key it is.
 */
export function accountLine(view: ConnectionView, all: readonly ConnectionView[]): string {
  if (!view.identity) return '';
  const name = view.account ?? 'Account not named by the provider';
  const parts = [name];
  if (view.workspace && view.workspace !== view.account) parts.push(view.workspace);
  const twin = all.some((o) => o.id !== view.id && o.identity && o.account && o.account === view.account && (o.workspace ?? '') === (view.workspace ?? ''));
  if (twin) parts.push(view.name);
  if ((twin || !view.account) && view.keyHint) parts.push(`key ${view.keyHint}`);
  return parts.join(' · ');
}

export const STATE_WORDS: Readonly<Record<ConnectionState, string>> = {
  connected: 'Connected',
  connecting: 'Connecting',
  reconnect: 'Reconnect needed',
  unavailable: 'Unavailable',
  failed: "Couldn't check",
  available: 'Not connected',
};
