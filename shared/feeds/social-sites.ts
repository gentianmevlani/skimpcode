/**
 * Home's social widgets show the real site, signed in by the owner inside the widget. Each site
 * keeps its own cookies in its own partition; nothing here needs an API key. Main: electron/feeds/social-sites.ts.
 */
export const SOCIAL_NETWORKS = ['x', 'linkedin', 'instagram', 'threads', 'reddit', 'facebook', 'discord'] as const;
export type SocialNetwork = (typeof SOCIAL_NETWORKS)[number];

/** A website shown inside the app (electron/feeds/social-sites.ts). */
export interface EmbeddedSite {
  readonly name: string;
  /** The page it opens on: for a network, the owner's feed. */
  readonly home: string;
  /** Pages that stay in the widget, with their subdomains. Everything else opens in the owner's browser. */
  readonly hosts: readonly string[];
}
export interface SocialSite extends EmbeddedSite {
  readonly login: string;
  /** The cookie the site sets once someone is signed in. Null when its home page asks for the sign-in itself. */
  readonly cookie: string | null;
}

export const SOCIAL_SITES: Readonly<Record<SocialNetwork, SocialSite>> = {
  x: { name: 'X', home: 'https://x.com/home', login: 'https://x.com/i/flow/login', cookie: 'auth_token', hosts: ['x.com', 'twitter.com'] },
  reddit: { name: 'Reddit', home: 'https://www.reddit.com/', login: 'https://www.reddit.com/login/', cookie: 'reddit_session', hosts: ['reddit.com'] },
  instagram: { name: 'Instagram', home: 'https://www.instagram.com/', login: 'https://www.instagram.com/accounts/login/', cookie: 'sessionid', hosts: ['instagram.com'] },
  // Threads signs in with the Instagram account.
  threads: { name: 'Threads', home: 'https://www.threads.com/', login: 'https://www.threads.com/login', cookie: 'sessionid', hosts: ['threads.com', 'threads.net', 'instagram.com'] },
  linkedin: { name: 'LinkedIn', home: 'https://www.linkedin.com/feed/', login: 'https://www.linkedin.com/login', cookie: 'li_at', hosts: ['linkedin.com'] },
  facebook: { name: 'Facebook', home: 'https://www.facebook.com/', login: 'https://www.facebook.com/login/', cookie: 'c_user', hosts: ['facebook.com'] },
  // Discord keeps its sign-in in the page's storage, where main cannot look; its app shows the sign-in when it needs one.
  discord: { name: 'Discord', home: 'https://discord.com/channels/@me', login: 'https://discord.com/login', cookie: null, hosts: ['discord.com'] },
};

/** The site's own search, newest first where it offers that. */
export function socialSearch(network: SocialNetwork, query: string): string {
  const q = encodeURIComponent(query);
  return {
    x: `https://x.com/search?q=${q}&f=live`,
    linkedin: `https://www.linkedin.com/search/results/content/?keywords=${q}&sortBy=%22date_posted%22`,
    instagram: `https://www.instagram.com/explore/search/keyword/?q=${q}`,
    threads: `https://www.threads.com/search?q=${q}&filter=recent`,
    reddit: `https://www.reddit.com/search/?q=${q}&sort=new`,
    facebook: `https://www.facebook.com/search/posts/?q=${q}`,
    discord: `https://discord.com/servers?query=${q}`,
  }[network];
}
/** The site's own "new post" page with the text already in it. Null where the site takes no text. Nothing is posted. */
export function socialCompose(network: SocialNetwork, text: string, title = ''): string | null {
  const t = encodeURIComponent(text);
  return {
    x: `https://x.com/intent/post?text=${t}`,
    linkedin: `https://www.linkedin.com/feed/?shareActive=true&text=${t}`,
    instagram: null,
    threads: `https://www.threads.com/intent/post?text=${t}`,
    reddit: `https://www.reddit.com/submit?type=TEXT&title=${encodeURIComponent(title)}&text=${t}`,
    facebook: null,
    discord: null,
  }[network];
}

export const socialPartition = (network: SocialNetwork): string => `persist:skimpcode-social-${network}`;

/** "Continue with Google / Apple / Microsoft" on those sites; GitHub is matched by its sign-in pages. */
const SIGN_IN_HOSTS = ['accounts.google.com', 'appleid.apple.com', 'login.live.com', 'login.microsoftonline.com'];

export type Destination = 'widget' | 'sign-in' | 'browser' | 'blocked';
export const socialDestination = (network: SocialNetwork, raw: string): Destination => siteDestination(SOCIAL_SITES[network].hosts, raw);

/** Where a page a widget wants to open belongs: in the widget, in a sign-in window, in the browser, or nowhere. */
export function siteDestination(hosts: readonly string[], raw: string): Destination {
  let url: URL;
  try { url = new URL(raw); } catch { return 'blocked'; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'blocked';
  if (url.protocol === 'https:') {
    // l.facebook.com and l.instagram.com only forward to another site, so they belong where that site does.
    if (/^lm?\./.test(url.hostname)) return 'browser';
    if (hosts.some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`))) return 'widget';
    if (SIGN_IN_HOSTS.includes(url.hostname)) return 'sign-in';
    if (url.hostname === 'github.com' && /^\/(login|sessions?)(\/|$)/.test(url.pathname)) return 'sign-in';
  }
  return 'browser';
}
