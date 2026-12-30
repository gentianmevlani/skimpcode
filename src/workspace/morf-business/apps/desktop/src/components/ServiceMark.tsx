/** An account's own mark (Square, QuickBooks, Shopify, Stripe), white, for a tile in that brand's colour. */
import type { ReactElement } from 'react';

import { SERVICE_MARKS, type ServiceMarkId } from '../../shared/integration-logos';

export const isServiceMark = (id: string): id is ServiceMarkId => Object.prototype.hasOwnProperty.call(SERVICE_MARKS, id);

/** The brand colour a tile behind the mark wears. */
export const serviceColor = (id: ServiceMarkId): string => SERVICE_MARKS[id].color;

export function ServiceGlyph({ id, size }: { id: ServiceMarkId; size: number }): ReactElement {
  const mark = SERVICE_MARKS[id];
  return (
    <svg viewBox={mark.viewBox} width={size} height={size} fill="#fff" aria-hidden="true" focusable="false">
      {mark.paths.map((p, i) => <path key={i} d={p.d} fillRule={p.fillRule} clipRule={p.fillRule} />)}
    </svg>
  );
}
