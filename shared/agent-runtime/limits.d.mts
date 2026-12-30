/** Whether a message says a plan or a key is used up, and the reset time as it was written. */
export function usageLimit(text: string): { limited: boolean; resetsAt: string | null };
/** Whether a whole reply is nothing but a limit notice. */
export function isUsageLimitNotice(text: string): boolean;
/** When a limit message says the window opens again, as a time after `now`, or null when it does not say. */
export function resetTime(text: string, now: number): number | null;
/** " until Dec 26, 4:29 PM", or nothing when the provider did not say. */
export function untilText(limit: { readonly resetAt?: number | null } | null | undefined): string;
