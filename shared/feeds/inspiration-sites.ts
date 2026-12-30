/** The sites Home › Tools opens, by tab. Work on them belongs to its authors: each says how it is shared. */
import type { EmbeddedSite } from './social-sites.js';

export interface InspirationSite extends EmbeddedSite {
  /** What to go there for. */
  readonly about: string;
  readonly tab: ToolsTab;
}
export type ToolsTab = 'frontend' | 'backend' | 'ai' | 'launch';

const on = (tab: ToolsTab) => (name: string, home: string, about: string, ...hosts: string[]): InspirationSite => ({ name, home, about, hosts, tab });
const site = on('frontend'), backend = on('backend'), ai = on('ai'), launch = on('launch');

export const INSPIRATION_SITES = {
  '21st': site('21st.dev', 'https://21st.dev/community/components', 'React components and whole screens', '21st.dev'),
  codrops: site('Codrops', 'https://tympanus.net/codrops/', 'Demos and tutorials for unusual interfaces', 'tympanus.net'),
  codepen: site('CodePen', 'https://codepen.io/trending', 'Small front-end experiments you can read and fork', 'codepen.io'),
  shadertoy: site('Shadertoy', 'https://www.shadertoy.com/browse', 'Live shaders with their source', 'shadertoy.com'),
  threejs: site('three.js', 'https://threejs.org/examples/', 'Official 3D examples', 'threejs.org'),
  getlayers: site('GetLayers', 'https://www.getlayers.ai/', 'Cinematic sites and scenes', 'getlayers.ai'),
  horizonx: site('HorizonX', 'https://horizonx.so/', 'UI kits, textures, shaders and mockups', 'horizonx.so'),
  reactbits: site('React Bits', 'https://reactbits.dev/', 'Animated React components', 'reactbits.dev'),
  magicui: site('Magic UI', 'https://magicui.design/', 'Landing page parts that move', 'magicui.design'),
  aceternity: site('Aceternity UI', 'https://ui.aceternity.com/components', 'React and Tailwind effects', 'aceternity.com'),
  uiverse: site('Uiverse', 'https://uiverse.io/elements', 'Buttons, loaders and inputs in plain CSS', 'uiverse.io'),
  awwwards: site('Awwwards', 'https://www.awwwards.com/websites/', 'Award-winning websites', 'awwwards.com'),
  supabase: backend('Supabase', 'https://supabase.com/docs', 'Postgres, sign-in and storage, explained', 'supabase.com'),
  hono: backend('Hono', 'https://hono.dev/examples/', 'Small API examples that run anywhere', 'hono.dev'),
  indexluke: backend('Use The Index, Luke', 'https://use-the-index-luke.com/', 'Why a query is slow, and what fixes it', 'use-the-index-luke.com'),
  postgres: backend('PostgreSQL', 'https://www.postgresql.org/docs/current/', 'The manual, and it is a good one', 'postgresql.org'),
  stripe: backend('Stripe Docs', 'https://docs.stripe.com/', 'Payments, and how to write an API guide', 'stripe.com'),
  owasp: backend('OWASP Top 10', 'https://owasp.org/www-project-top-ten/', 'The mistakes that get apps broken into', 'owasp.org'),
  huggingface: ai('Hugging Face Spaces', 'https://huggingface.co/spaces', 'Try new models in the browser', 'huggingface.co'),
  openrouter: ai('OpenRouter models', 'https://openrouter.ai/models', 'Compare models by price and context', 'openrouter.ai'),
  claude: ai('Claude Platform', 'https://platform.claude.com/docs', 'Tool use, caching and agents', 'claude.com'),
  aisdk: ai('AI SDK', 'https://ai-sdk.dev/docs', 'Streaming chat in React and Node', 'ai-sdk.dev'),
  mcp: ai('Model Context Protocol', 'https://modelcontextprotocol.io/', 'Give any agent your own tools', 'modelcontextprotocol.io'),
  promptguide: ai('Prompting Guide', 'https://www.promptingguide.ai/', 'Prompt patterns with examples', 'promptingguide.ai'),
  landbook: launch('Landbook', 'https://land-book.com/', 'Landing pages, sorted by style', 'land-book.com'),
  lapa: launch('Lapa Ninja', 'https://www.lapa.ninja/', 'Thousands of landing pages to learn from', 'lapa.ninja'),
  betalist: launch('BetaList', 'https://betalist.com/', 'New startups, and a place to list yours', 'betalist.com'),
  pagespeed: launch('PageSpeed Insights', 'https://pagespeed.web.dev/', 'How fast your page is for real visitors', 'web.dev'),
  learnweb: launch('Learn web development', 'https://web.dev/learn', 'Speed, access and search, step by step', 'web.dev'),
} as const satisfies Readonly<Record<string, InspirationSite>>;
export type InspirationId = keyof typeof INSPIRATION_SITES;
export const INSPIRATION_IDS = Object.keys(INSPIRATION_SITES) as InspirationId[];

export const inspirationPartition = (id: InspirationId): string => `persist:skimpcode-inspiration-${id}`;
