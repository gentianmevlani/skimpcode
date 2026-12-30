// Desktop wire types from ISLX Core d779188. No runtime implementations are bundled here.
import type { PreviewRect } from './hub-api';

export interface PreviewPickedElement {
  /** The page's own address when it was picked. */
  readonly url: string;
  readonly tag: string;
  /** A short CSS path that finds this element again (ids and classes where the page has them). */
  readonly selector: string;
  /** Its visible words, collapsed and cut short. */
  readonly text: string;
  /** Its opening markup and a little of its contents. */
  readonly html: string;
  /** A source hint the page carries (data-ws-target, data-isl-object-id, data-testid, id), if any. */
  readonly hint: string | null;
  /** Preview-local pixels. */
  readonly box: PreviewRect;
}
