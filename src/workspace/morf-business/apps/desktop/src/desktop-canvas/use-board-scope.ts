/**
 * Which business a card's desktop belongs to, for the widgets that keep something per business (Notes, each Clock's
 * choice). The desktop says so itself (MacDesktop, from its board's key: board-scope.ts), so a card on any monitor's
 * desktop follows the board it is on. A widget drawn anywhere else (Morf turned into it, the window's Home) follows the
 * business open now, the scope Made by Morf, the supply order and the leads are kept under (plumbline/source.ts).
 */
import { createContext, useContext, useSyncExternalStore } from 'react';

import { business } from '../plumbline/source';

/** The scope of the board the card is on (`demo:<sample>`, `account:<id>`), or null off a per-business board. */
export const BoardScope = createContext<string | null>(null);

const open = (): string => business.get().scope;

export function useBoardScope(): string {
  const board = useContext(BoardScope);
  const now = useSyncExternalStore(business.subscribe, open, open);
  return board ?? now;
}
