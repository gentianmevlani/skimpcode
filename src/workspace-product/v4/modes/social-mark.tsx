import { SOCIAL_MARKS } from '../../../../shared/feeds/integration-logos';
import type { SocialNetwork } from '../../../../shared/feeds/social-sites';
import type { MailWebProvider } from '../../../../shared/feeds/mail-sites';

export type SiteId = SocialNetwork | MailWebProvider;

export function SiteMark({ id }: { readonly id: SiteId }) {
  if (id === 'gmail' || id === 'outlook') return <svg className="pu-mail" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5" /><path d="m4 7 8 6 8-6" /></svg>;
  const m = SOCIAL_MARKS[id];
  return <svg className="so-mark" viewBox={m.viewBox} aria-hidden="true">{m.paths.map((p) => <path key={p.d} d={p.d} fillRule={p.fillRule} />)}</svg>;
}
