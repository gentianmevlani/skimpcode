/**
 * Staff access (owner, 2026-11-14): "if they have employees they can invite them to install Morf and through that link
 * they can see the staff software that's built for their staff; they just log in with a pincode, and the owner who set
 * it up has access to everything and can give others access."
 *
 * The one contract between trymorf.com (apps/site/app/api/staff/*) and the apps (Mac owner panel, staff mode on Mac and
 * iPhone). The site keeps a copy of these types in apps/site/lib/staff/api.ts; keep the two identical.
 *
 * Rules that hold everywhere:
 * - The owner is the account that signed in on the Mac (desktop bearer token, `desktopPrincipal`). The owner can do
 *   everything; nobody else can create, change or revoke staff.
 * - The owner sets each person's PIN (4 to 8 digits) and tells them. trymorf.com stores only a bcrypt hash and checks
 *   it; 5 wrong PINs lock that person for 15 minutes. The PIN never travels in a URL.
 * - An invite link (`https://trymorf.com/staff/<token>`) pairs ONE device, once, within 7 days. Only the token's
 *   sha256 is stored. Pairing returns a device secret the device keeps (Keychain / safeStorage / Capacitor Preferences).
 * - Staff never receive the owner's records. The owner's Mac builds the staff board (src/staff/staff-board.ts,
 *   readStaffBoard: no money, no customer phone numbers) and uploads that board only; the site serves each person only
 *   the sections their grants allow. The board is stored sealed (AES-GCM, as business-sync) with the owner id as AAD.
 * - A staff tap travels as { key, actionKey } and is applied on the owner's Mac only if the Mac's current board still
 *   offers exactly that action (`offeredAction`), the same rule the second-screen relay uses.
 */

export type StaffRole = 'staff' | 'manager';

/** What a person may see: the staff board's section kinds (staff-board.ts StaffSectionKind). */
export type StaffGrant = 'bays' | 'packing' | 'prep' | 'restock' | 'site';
export const STAFF_GRANTS: readonly StaffGrant[] = ['bays', 'packing', 'prep', 'restock', 'site'];

export const STAFF_PIN = /^\d{4,8}$/;
export const STAFF_INVITE_DAYS = 7;
export const STAFF_PIN_TRIES = 5;
export const STAFF_LOCK_MINUTES = 15;
/** A staff session lasts a shift; then the PIN is asked again. */
export const STAFF_SESSION_HOURS = 12;

export interface StaffMember {
  readonly id: string;
  readonly name: string;
  readonly role: StaffRole;
  readonly grants: readonly StaffGrant[];
  /** How many devices are paired and not revoked. */
  readonly devices: number;
  /** An invite link waits to be opened (not used, not expired). */
  readonly invitePending: boolean;
  readonly lockedUntil: string | null;
  readonly createdAt: string;
}

// ---- Owner (desktop bearer token) ---------------------------------------------------------------------------------

/** POST /api/staff/members → 201 { member, invite } */
export interface CreateStaffRequest { name: string; pin: string; role?: StaffRole; grants: StaffGrant[] }
/** GET /api/staff/members → 200 { members } */
export interface StaffListResponse { members: StaffMember[] }
/** PATCH /api/staff/members/:id → 200 { member }. `revoke: true` removes the person and signs out every device. */
export interface UpdateStaffRequest { name?: string; pin?: string; role?: StaffRole; grants?: StaffGrant[]; revoke?: boolean }
/** POST /api/staff/members/:id/invite → 201 { invite }: a new single-use link (any earlier unused one stops working). */
export interface StaffInvite { url: string; expiresAt: string }
export interface CreateStaffResponse { member: StaffMember; invite: StaffInvite }

/** PUT /api/staff/board → 204. The Mac uploads the full staff board (staff-board.ts StaffBoard as JSON, ≤ 512 KB). */
export interface PutStaffBoardRequest { businessName: string; board: unknown; builtAt: string }

/** GET /api/staff/taps → 200 { taps }: staff taps not yet taken, oldest first. POST /api/staff/taps/ack { ids } → 204. */
export interface StaffTap { id: string; staffName: string; key: string; actionKey: string; label: string; at: string }

// ---- Staff device ---------------------------------------------------------------------------------------------------

/** POST /api/staff/pair { token, deviceName } → 200. The token is spent; 410 if used or expired, 404 if unknown. */
export interface PairRequest { token: string; deviceName: string }
export interface PairResponse { deviceId: string; deviceSecret: string; staffName: string; businessName: string }

/** POST /api/staff/sign-in { deviceId, deviceSecret, pin } → 200, 401 wrong PIN { triesLeft }, 423 locked { until }. */
export interface StaffSignInRequest { deviceId: string; deviceSecret: string; pin: string }
export interface StaffSignInResponse { accessToken: string; expiresAt: string; staffName: string; role: StaffRole; grants: StaffGrant[] }

/** GET /api/staff/board (staff bearer) → 200 { businessName, board, builtAt }: only the sections the person's grants allow. 204 when the owner has not uploaded one yet. */
export interface StaffBoardResponse { businessName: string; board: unknown; builtAt: string }

/** POST /api/staff/taps (staff bearer) { key, actionKey, label } → 202. */
export interface PostStaffTapRequest { key: string; actionKey: string; label: string }

/** The deep link a paired invite opens in the app (the /staff/<token> page offers it, with App Store / download links). */
export const staffDeepLink = (token: string): string => `morf://staff?token=${encodeURIComponent(token)}`;
