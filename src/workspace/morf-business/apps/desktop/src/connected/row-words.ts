// Words the Connected apps rows share (connected/ConnectedRows.tsx, square/SquareConnection.tsx).

/** How a row that signs in through Morf says so: owners don't know Composio, the service behind it (real app, 2026-11-17). */
export const THROUGH_MORF = 'Signs in through Composio · read only';

/**
 * A reply from an earlier try, shown only when the row still offers what it names: "…Try Connect again." beside a Check
 * again button (no Connect) sent the owner looking for a button that wasn't there (real app, 2026-11-17).
 */
export function saidForRow(said: string | null | undefined, offersConnect: boolean): string | null {
  if (!said) return null;
  return offersConnect || !/\bConnect again\b/.test(said) ? said : null;
}
