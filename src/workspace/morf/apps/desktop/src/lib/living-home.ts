// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT); type-checked in Morf, not here.
/**
 * What Home remembers between launches: which business Living works on, and the workspace that was on screen.
 *
 * Specs only (layout, filters, names, ids of sections): never rows. A remembered workspace is reopened through the
 * session, which validates it against the app's current capabilities and fetches fresh, authorized data.
 */
import { parseWorkspace, type AdaptiveWorkspace } from '../../shared/adaptive-workspace';
import { parseModelCommand, type WorkspaceReadCommand } from '../../shared/adaptive-intent';

/** Only read-only view requests may resume automatically. Actions and software changes never replay. */
export type LivingRequest = WorkspaceReadCommand;
export interface LivingRequestMemory {
  read(projectId: string): LivingRequest | null;
  write(projectId: string, request: LivingRequest | null): void;
}

export const LIVING_BUSINESS_KEY = 'wholestack.living.business';

export interface LivingBusiness {
  readonly id: string;
  readonly name: string;
  /** Labeled sample data (browser preview): never presented as the business's own records. */
  readonly fixture?: boolean;
}
const workspaceKey = (projectId: string) => `wholestack.living.workspace.${projectId}`;
const requestKey = (projectId: string) => `wholestack.living.request.${projectId}`;

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function store(): Store | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function readLivingBusiness(s: Store | null = store()): string | null {
  try {
    const v = s?.getItem(LIVING_BUSINESS_KEY);
    return v && v.length <= 200 ? v : null;
  } catch {
    return null;
  }
}

export function writeLivingBusiness(projectId: string | null, s: Store | null = store()): void {
  try {
    if (projectId) s?.setItem(LIVING_BUSINESS_KEY, projectId);
    else s?.removeItem(LIVING_BUSINESS_KEY);
  } catch {
    /* not remembered: Home asks again next time */
  }
}

/** The workspace spec to remember, without the selected record (a record id is business data the next launch need not carry). */
export function rememberable(ws: AdaptiveWorkspace): AdaptiveWorkspace {
  return { ...ws, selected: null };
}

export function readLivingWorkspace(projectId: string, s: Store | null = store()): AdaptiveWorkspace | null {
  try {
    const raw = s?.getItem(workspaceKey(projectId));
    if (!raw) return null;
    const ws = parseWorkspace(JSON.parse(raw));
    return ws && ws.projectId === projectId ? ws : null;
  } catch {
    return null;
  }
}

/** Remember the workspace on screen, or forget it when the owner went back to Home (null). */
export function writeLivingWorkspace(projectId: string, ws: AdaptiveWorkspace | null, s: Store | null = store()): void {
  try {
    if (ws) s?.setItem(workspaceKey(projectId), JSON.stringify(rememberable(ws)));
    else s?.removeItem(workspaceKey(projectId));
  } catch {
    /* not remembered */
  }
}

export function readLivingRequest(projectId: string, s: Store | null = store()): LivingRequest | null {
  try {
    const raw = s?.getItem(requestKey(projectId));
    if (!raw || raw.length > 8_000) return null;
    const saved = JSON.parse(raw);
    if (saved?.version !== 1 || saved.projectId !== projectId) return null;
    const command = parseModelCommand(saved.command, 'any');
    return command?.kind === 'view' || command?.kind === 'compose' ? command : null;
  } catch { return null; }
}

/** Persist a validated request, with no rows, selected records, model history or executable actions. */
export function writeLivingRequest(projectId: string, request: LivingRequest | null, s: Store | null = store()): void {
  try {
    const command = request ? parseModelCommand(request, 'any') : null;
    if (command?.kind !== 'view' && command?.kind !== 'compose') { s?.removeItem(requestKey(projectId)); return; }
    const raw = JSON.stringify({ version: 1, projectId, command });
    if (raw.length <= 8_000) s?.setItem(requestKey(projectId), raw);
    else s?.removeItem(requestKey(projectId));
  } catch { /* Storage unavailable: the request can still resume within this session. */ }
}
