/** Who tells the user about damaged or unsaved files. Problems from before anyone listened come first. Null stops it. */
export function onSavedDataProblem(tell: ((message: string) => void) | null): void;
/** Tells the user, or keeps it until someone listens. */
export function savedDataProblem(message: string): void;
/**
 * The saved value, or null when there is none to use. A damaged file is moved aside and reported.
 * `what` names it for the user, as in "your saved chats". Without `valid` it must be an object, not a list.
 */
export function readSaved<T = Record<string, unknown>>(file: string, what: string, valid?: (value: unknown) => boolean): T | null;
/** Replaces the file in one step, or throws and leaves it as it was. */
export function writeSaved(file: string, value: unknown, options?: { readonly mode?: number; readonly indent?: number }): void;
