/** Keep the notch, the workspace and the native IPC allowlist on the same set of destinations. */
export const MAKER_IDS = ['invoice', 'schedule', 'payroll', 'newsletter', 'announcement', 'campaign', 'landing'] as const;
export type MakerId = (typeof MAKER_IDS)[number];
export const isMakerId = (v: unknown): v is MakerId => typeof v === 'string' && (MAKER_IDS as readonly string[]).includes(v);
export type MakeChoice = MakerId | 'text-to-paid';
export const MAKE_CHOICES = [...MAKER_IDS, 'text-to-paid'] as const satisfies readonly MakeChoice[];
export const isMakeChoice = (v: unknown): v is MakeChoice => v === 'text-to-paid' || isMakerId(v);
