/**
 * Staff access, the apps' client of the contract (shared/staff-api.ts). Pure over one injected request function, so the
 * same calls run in the Mac's main process (the owner's token, a staff Mac's pairing), in the iPhone's page (Capacitor's
 * native HTTP) and in tests.
 *
 *  - Owner calls take no token here: on the Mac the request function is the `morfStaff` bridge, and main adds the
 *    owner's desktop token itself (shared/staff-ipc.ts).
 *  - Staff calls take the person's 12-hour session token, from POST /api/staff/sign-in.
 */
import {
  STAFF_GRANTS,
  STAFF_PIN,
  type CreateStaffRequest,
  type CreateStaffResponse,
  type PairResponse,
  type PostStaffTapRequest,
  type PutStaffBoardRequest,
  type StaffGrant,
  type StaffInvite,
  type StaffMember,
  type StaffRole,
  type StaffSignInResponse,
  type StaffTap,
  type UpdateStaffRequest,
} from '../../shared/staff-api';
import type { StaffBoardResult, StaffHttpAnswer, StaffMethod, StaffPairResult, StaffShift, StaffSignInResult, StaffTapResult } from '../../shared/staff-ipc';

/** One request to trymorf.com. Resolves for every status; `status: 0` when the server could not be reached. */
export type StaffHttp = (method: StaffMethod, path: string, init?: { readonly token?: string; readonly body?: unknown }) => Promise<StaffHttpAnswer>;

/** The largest board the site takes, as JSON (shared/staff-api.ts PUT /api/staff/board). */
export const STAFF_BOARD_MAX_BYTES = 512 * 1024;
const TIMEOUT_MS = 20_000;

/** A request function over fetch (main, tests, a browser preview). */
export function fetchStaffHttp(fetchImpl: typeof fetch, origin: string, headers: Readonly<Record<string, string>> = {}): StaffHttp {
  return async (method, path, init = {}) => {
    try {
      const res = await fetchImpl(new URL(path, origin).toString(), {
        method,
        headers: {
          accept: 'application/json',
          ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
          ...headers,
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      let body: unknown = null;
      try { body = await res.json(); } catch { /* 204, or no JSON */ }
      return { status: res.status, body: body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {} };
    } catch {
      return { status: 0, body: {} };
    }
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The owner.

export type StaffFailure = { readonly ok: false; readonly status: number; readonly reason: 'signed-out' | 'offline' | 'invalid' | 'refused'; readonly message: string };
export type StaffResult<T> = { readonly ok: true; readonly value: T } | StaffFailure;

const OK = <T>(value: T): StaffResult<T> => ({ ok: true, value });

/**
 * The site's staff routes answer with codes (apps/site lib/staff: invalid_request, slow_down, server_error…), often with
 * no sentence. A code is never shown to the owner: Settings › Team once showed a bare red "not_found" (2026-11-17).
 */
const CODE_WORDS: Readonly<Record<string, string>> = {
  slow_down: 'SkimpCode’s servers are busy. Try again in a moment.',
  upstream_busy: 'SkimpCode’s servers are busy. Try again in a moment.',
  too_large: 'That was too much to send at once. Take something off and try again.',
  invalid_token: 'Sign in to SkimpCode on this Mac to manage your staff.',
  invalid_grant: 'Sign in to SkimpCode on this Mac to manage your staff.',
};
const TRY_AGAIN = 'SkimpCode couldn’t reach your staff list on trymorf.com just now. Try again in a moment.';
/** A sentence the site wrote, or null for a bare code ("not_found") or nothing. */
const sentence = (v: unknown): string | null => (typeof v === 'string' && /\s/.test(v.trim()) ? v.trim() : null);

function failure(answer: StaffHttpAnswer): StaffFailure {
  const code = typeof answer.body.error === 'string' ? answer.body.error : '';
  const said = sentence(answer.body.message) ?? sentence(answer.body.error_description) ?? sentence(answer.body.error) ?? CODE_WORDS[code] ?? null;
  if (answer.status === 0) return { ok: false, status: 0, reason: 'offline', message: 'SkimpCode couldn’t reach trymorf.com. Check the connection and try again.' };
  if (answer.status === 401) return { ok: false, status: 401, reason: 'signed-out', message: 'Sign in to SkimpCode on this Mac to manage your staff.' };
  return { ok: false, status: answer.status, reason: 'refused', message: said ?? TRY_AGAIN };
}

const invalid = (message: string): StaffFailure => ({ ok: false, status: 0, reason: 'invalid', message });

const isGrant = (g: unknown): g is StaffGrant => typeof g === 'string' && (STAFF_GRANTS as readonly string[]).includes(g);
const isRole = (r: unknown): r is StaffRole => r === 'staff' || r === 'manager';

/** A member as the site sent it, or null when it is not one. */
export function asMember(raw: unknown): StaffMember | null {
  const m = raw as Partial<StaffMember> | null;
  if (!m || typeof m !== 'object' || typeof m.id !== 'string' || typeof m.name !== 'string') return null;
  return {
    id: m.id,
    name: m.name,
    role: isRole(m.role) ? m.role : 'staff',
    grants: Array.isArray(m.grants) ? m.grants.filter(isGrant) : [],
    devices: typeof m.devices === 'number' && m.devices >= 0 ? m.devices : 0,
    invitePending: m.invitePending === true,
    lockedUntil: typeof m.lockedUntil === 'string' ? m.lockedUntil : null,
    createdAt: typeof m.createdAt === 'string' ? m.createdAt : '',
  };
}

function asInvite(raw: unknown): StaffInvite | null {
  const i = raw as Partial<StaffInvite> | null;
  return i && typeof i.url === 'string' && /^https:\/\//.test(i.url) && typeof i.expiresAt === 'string' ? { url: i.url, expiresAt: i.expiresAt } : null;
}

function asTap(raw: unknown): StaffTap | null {
  const t = raw as Partial<StaffTap> | null;
  return t && typeof t.id === 'string' && typeof t.key === 'string' && typeof t.actionKey === 'string'
    ? { id: t.id, staffName: typeof t.staffName === 'string' ? t.staffName : 'Someone', key: t.key, actionKey: t.actionKey, label: typeof t.label === 'string' ? t.label : '', at: typeof t.at === 'string' ? t.at : '' }
    : null;
}

/** A name for a person: trimmed, one line, at most 60 characters; null when there is none. */
export function staffName(raw: string): string | null {
  const name = raw.replace(/\s+/g, ' ').trim().slice(0, 60);
  return name || null;
}

/** Checks what the owner typed before anything leaves the Mac. Null when it is fine, else what to say. */
export function checkNewPerson(req: { name: string; pin: string; grants: readonly StaffGrant[] }): string | null {
  if (!staffName(req.name)) return 'Give them a name.';
  if (!STAFF_PIN.test(req.pin)) return 'The PIN is 4 to 8 digits.';
  if (!req.grants.length) return 'Pick at least one thing they can see.';
  return null;
}

export interface OwnerStaffClient {
  members(): Promise<StaffResult<StaffMember[]>>;
  create(req: CreateStaffRequest): Promise<StaffResult<CreateStaffResponse>>;
  update(id: string, req: UpdateStaffRequest): Promise<StaffResult<StaffMember | null>>;
  invite(id: string): Promise<StaffResult<StaffInvite>>;
  putBoard(req: PutStaffBoardRequest): Promise<StaffResult<null>>;
  taps(): Promise<StaffResult<StaffTap[]>>;
  ack(ids: readonly string[]): Promise<StaffResult<null>>;
}

export function ownerStaffClient(http: StaffHttp): OwnerStaffClient {
  return {
    async members() {
      const a = await http('GET', '/api/staff/members');
      if (a.status !== 200) return failure(a);
      return OK(Array.isArray(a.body.members) ? a.body.members.map(asMember).filter((m): m is StaffMember => m !== null) : []);
    },
    async create(req) {
      const problem = checkNewPerson(req);
      if (problem) return invalid(problem);
      const body: CreateStaffRequest = { name: staffName(req.name)!, pin: req.pin, role: req.role ?? 'staff', grants: [...new Set(req.grants.filter(isGrant))] };
      const a = await http('POST', '/api/staff/members', { body });
      if (a.status !== 201 && a.status !== 200) return failure(a);
      const member = asMember(a.body.member);
      const invite = asInvite(a.body.invite);
      return member && invite ? OK({ member, invite }) : failure({ status: a.status, body: { message: 'trymorf.com sent back something SkimpCode did not expect.' } });
    },
    async update(id, req) {
      if (req.pin !== undefined && !STAFF_PIN.test(req.pin)) return invalid('The PIN is 4 to 8 digits.');
      if (req.grants !== undefined && !req.grants.length) return invalid('Pick at least one thing they can see.');
      if (req.name !== undefined && !staffName(req.name)) return invalid('Give them a name.');
      const body: UpdateStaffRequest = {
        ...(req.name !== undefined ? { name: staffName(req.name)! } : {}),
        ...(req.pin !== undefined ? { pin: req.pin } : {}),
        ...(req.role !== undefined ? { role: req.role } : {}),
        ...(req.grants !== undefined ? { grants: [...new Set(req.grants.filter(isGrant))] } : {}),
        ...(req.revoke ? { revoke: true } : {}),
      };
      const a = await http('PATCH', `/api/staff/members/${encodeURIComponent(id)}`, { body });
      if (a.status !== 200 && a.status !== 204) return failure(a);
      return OK(asMember(a.body.member));
    },
    async invite(id) {
      const a = await http('POST', `/api/staff/members/${encodeURIComponent(id)}/invite`, { body: {} });
      if (a.status !== 201 && a.status !== 200) return failure(a);
      const invite = asInvite(a.body.invite);
      return invite ? OK(invite) : failure({ status: a.status, body: { message: 'trymorf.com sent back no link.' } });
    },
    async putBoard(req) {
      if (new TextEncoder().encode(JSON.stringify(req)).length > STAFF_BOARD_MAX_BYTES) return invalid('The staff board is too big to send.');
      const a = await http('PUT', '/api/staff/board', { body: req });
      return a.status === 204 || a.status === 200 ? OK(null) : failure(a);
    },
    async taps() {
      const a = await http('GET', '/api/staff/taps');
      if (a.status !== 200) return failure(a);
      return OK(Array.isArray(a.body.taps) ? a.body.taps.map(asTap).filter((t): t is StaffTap => t !== null) : []);
    },
    async ack(ids) {
      if (!ids.length) return OK(null);
      const a = await http('POST', '/api/staff/taps/ack', { body: { ids: [...ids] } });
      return a.status === 204 || a.status === 200 ? OK(null) : failure(a);
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// A staff device.

/** `morf://staff?token=…` → the token; anything else → null. */
export function parseStaffDeepLink(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'morf:' || u.hostname !== 'staff') return null;
    const token = u.searchParams.get('token');
    return token && /^[A-Za-z0-9_-]{16,200}$/.test(token) ? token : null;
  } catch {
    return null;
  }
}

/** POST /api/staff/pair. The pairing comes back to be kept by the device; the result is what the page may see. */
export async function pairDevice(http: StaffHttp, token: string, deviceName: string): Promise<{ result: StaffPairResult; pairing: PairResponse | null }> {
  const a = await http('POST', '/api/staff/pair', { body: { token, deviceName: deviceName.slice(0, 80) || 'SkimpCode' } });
  if (a.status === 200 || a.status === 201) {
    const b = a.body as Partial<PairResponse>;
    if (typeof b.deviceId === 'string' && typeof b.deviceSecret === 'string' && typeof b.staffName === 'string' && typeof b.businessName === 'string') {
      const pairing: PairResponse = { deviceId: b.deviceId, deviceSecret: b.deviceSecret, staffName: b.staffName, businessName: b.businessName };
      return { result: { ok: true, staffName: pairing.staffName, businessName: pairing.businessName }, pairing };
    }
    return { result: { ok: false, reason: 'refused' }, pairing: null };
  }
  const reason = a.status === 0 ? 'offline' : a.status === 410 ? 'used' : a.status === 404 ? 'unknown' : 'refused';
  return { result: { ok: false, reason }, pairing: null };
}

/** POST /api/staff/sign-in. The access token comes back to be held by the device, never shown to the page. */
export async function signInDevice(http: StaffHttp, pairing: Pick<PairResponse, 'deviceId' | 'deviceSecret'>, pin: string): Promise<{ result: StaffSignInResult; accessToken: string | null }> {
  if (!STAFF_PIN.test(pin)) return { result: { ok: false, reason: 'wrong-pin', triesLeft: null }, accessToken: null };
  const a = await http('POST', '/api/staff/sign-in', { body: { deviceId: pairing.deviceId, deviceSecret: pairing.deviceSecret, pin } });
  if (a.status === 200) {
    const b = a.body as Partial<StaffSignInResponse>;
    if (typeof b.accessToken !== 'string' || typeof b.expiresAt !== 'string' || typeof b.staffName !== 'string') return { result: { ok: false, reason: 'refused' }, accessToken: null };
    const shift: StaffShift = { staffName: b.staffName, role: isRole(b.role) ? b.role : 'staff', grants: Array.isArray(b.grants) ? b.grants.filter(isGrant) : [], expiresAt: b.expiresAt };
    return { result: { ok: true, shift }, accessToken: b.accessToken };
  }
  if (a.status === 0) return { result: { ok: false, reason: 'offline' }, accessToken: null };
  if (a.status === 423) return { result: { ok: false, reason: 'locked', until: typeof a.body.until === 'string' ? a.body.until : null }, accessToken: null };
  // 401 with tries left is a wrong PIN; 401 without them (or 403/404) is a device the owner removed.
  if (a.status === 401 && typeof a.body.triesLeft === 'number') return { result: { ok: false, reason: 'wrong-pin', triesLeft: a.body.triesLeft }, accessToken: null };
  if (a.status === 401 || a.status === 403 || a.status === 404 || a.status === 410) return { result: { ok: false, reason: 'unpaired' }, accessToken: null };
  return { result: { ok: false, reason: 'refused' }, accessToken: null };
}

/** GET /api/staff/board with the person's session. A 204 is "the owner has not sent one yet". */
export async function fetchStaffBoard(http: StaffHttp, accessToken: string): Promise<StaffBoardResult> {
  const a = await http('GET', '/api/staff/board', { token: accessToken });
  if (a.status === 204) return { ok: true, board: null };
  if (a.status === 200) {
    const b = a.body;
    return typeof b.businessName === 'string' && b.board && typeof b.board === 'object'
      ? { ok: true, board: { businessName: b.businessName, board: b.board, builtAt: typeof b.builtAt === 'string' ? b.builtAt : '' } }
      : { ok: false, reason: 'refused' };
  }
  return { ok: false, reason: a.status === 0 ? 'offline' : a.status === 401 || a.status === 403 ? 'signed-out' : 'refused' };
}

/** The longest tap label trymorf.com takes (apps/site/lib/staff/service.ts MAX_TAP_LABEL). */
export const STAFF_TAP_LABEL_MAX = 120;

/** POST /api/staff/taps with the person's session. */
export async function postStaffTap(http: StaffHttp, accessToken: string, tap: PostStaffTapRequest): Promise<StaffTapResult> {
  const body: PostStaffTapRequest = { key: tap.key.slice(0, 200), actionKey: tap.actionKey.slice(0, 60), label: tap.label.slice(0, STAFF_TAP_LABEL_MAX) };
  const a = await http('POST', '/api/staff/taps', { token: accessToken, body });
  if (a.status === 202 || a.status === 200 || a.status === 204) return { ok: true };
  return { ok: false, reason: a.status === 0 ? 'offline' : a.status === 401 || a.status === 403 ? 'signed-out' : 'refused' };
}
