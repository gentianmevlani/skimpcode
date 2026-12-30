/**
 * Company marks in full colour beside a widget's name (Hacker News and other public feeds). Service widgets draw their
 * mark as a brand tile instead (service-widgets.tsx, WholeStack's look).
 */
import { BRAND_LOGOS } from './brand-logos';
import './feed-native.css';

/** The company's mark, beside its name (so it is decorative to screen readers). Parts a mark draws in black take the text color. */
export function BrandMark({ brand }: { brand: string }) {
  const logo = BRAND_LOGOS[brand];
  // Static vendored SVG markup (brand-logos.ts), never anything read at runtime.
  return logo ? <svg className="hw-brand" viewBox={logo.viewBox} fill="currentColor" aria-hidden="true" focusable="false" dangerouslySetInnerHTML={{ __html: logo.body }} /> : null;
}
