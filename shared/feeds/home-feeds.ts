/**
 * Home's public feeds (owner, 2026-11-02): startup news, Hacker News videos and market prices, so Morf is a place to
 * stay. Public endpoints only, no keys. Main reads them (the renderer's CSP reaches no third-party host); the parsers
 * here are pure, so each is tested against the providers' recorded shapes.
 */

export const HOME_FEED_CHANNELS = Object.freeze({
  news: 'home-feeds:news',
  videos: 'home-feeds:videos',
  markets: 'home-feeds:markets',
  open: 'home-feeds:open',
  search: 'home-feeds:search',
} as const);

export type NewsSourceId =
  | 'constructiondive' | 'enr' | 'fcp'
  | 'mobilecuisine' | 'restaurantdive' | 'nrn' | 'gn-foodtruck' | 'gn-restaurant'
  | 'craftindustry' | 'practicalecommerce' | 'gn-handmade'
  | 'aftermarketnews' | 'tirereview' | 'gn-autorepair'
  | 'hardwareretailing' | 'retaildive' | 'lbmjournal' | 'gn-hardware'
  | 'smallbiztrends' | 'sba' | 'gn-smallbusiness'
  | 'modernsalon' | 'americansalon' | 'massagemag' | 'gn-salon'
  | 'dentistrytoday' | 'dvm360' | 'healthcaredive' | 'gn-clinic'
  | 'athleticbusiness' | 'clubsolutions' | 'yogajournal' | 'gn-studio'
  | 'cleanfax' | 'cmm' | 'gn-homecare'
  | 'cpapractice' | 'marketingdive' | 'creativebloq' | 'gn-services'
  | 'hn' | 'ai' | 'yc' | 'techcrunch' | 'startupfortune';
export interface NewsSource { readonly id: NewsSourceId; readonly name: string; readonly url: string; readonly kind: 'hn' | 'rss'; readonly short?: string }
/** A Google News search, as RSS (public, no key): the last two weeks, US English. Main reads only these fixed searches. */
export const googleNewsUrl = (query: string): string =>
  `https://news.google.com/rss/search?q=${encodeURIComponent(`${query} when:14d`)}&hl=en-US&gl=US&ceid=US:en`;
/**
 * Every source the News card can show. Each business's trade (BUSINESS_TRADES) picks its own from these (owner,
 * 2026-11-12: "relevant articles of their actual business"); the tech sources stay for whoever picks them.
 */
export const NEWS_SOURCES: readonly NewsSource[] = [
  { id: 'constructiondive', name: 'Construction Dive', kind: 'rss', url: 'https://www.constructiondive.com/feeds/news/' },
  { id: 'enr', name: 'ENR', kind: 'rss', url: 'https://www.enr.com/rss/articles' },
  { id: 'fcp', name: 'For Construction Pros', short: 'ForConstructionPros', kind: 'rss', url: 'https://www.forconstructionpros.com/rss' },
  { id: 'mobilecuisine', name: 'Mobile Cuisine', kind: 'rss', url: 'https://mobile-cuisine.com/feed/' },
  { id: 'restaurantdive', name: 'Restaurant Dive', kind: 'rss', url: 'https://www.restaurantdive.com/feeds/news/' },
  { id: 'nrn', name: "Nation's Restaurant News", short: 'NRN', kind: 'rss', url: 'https://www.nrn.com/rss.xml' },
  { id: 'gn-foodtruck', name: 'Food truck stories', short: 'Food trucks', kind: 'rss', url: googleNewsUrl('"food truck"') },
  { id: 'gn-restaurant', name: 'Restaurant stories', short: 'Restaurants', kind: 'rss', url: googleNewsUrl('"restaurant owners" OR "independent restaurants"') },
  { id: 'craftindustry', name: 'Craft Industry Alliance', short: 'Craft Industry', kind: 'rss', url: 'https://craftindustryalliance.org/feed/' },
  { id: 'practicalecommerce', name: 'Practical Ecommerce', kind: 'rss', url: 'https://www.practicalecommerce.com/feed' },
  { id: 'gn-handmade', name: 'Handmade sellers', short: 'Handmade', kind: 'rss', url: googleNewsUrl('"Etsy sellers" OR "handmade business" OR "craft fair"') },
  { id: 'aftermarketnews', name: 'Aftermarket News', kind: 'rss', url: 'https://www.aftermarketnews.com/feed/' },
  { id: 'tirereview', name: 'Tire Review', kind: 'rss', url: 'https://www.tirereview.com/feed/' },
  { id: 'gn-autorepair', name: 'Auto repair stories', short: 'Repair shops', kind: 'rss', url: googleNewsUrl('"auto repair shop" OR "auto repair shops"') },
  { id: 'hardwareretailing', name: 'Hardware Retailing', kind: 'rss', url: 'https://hardwareretailing.com/feed/' },
  { id: 'retaildive', name: 'Retail Dive', kind: 'rss', url: 'https://www.retaildive.com/feeds/news/' },
  { id: 'lbmjournal', name: 'LBM Journal', kind: 'rss', url: 'https://lbmjournal.com/feed/' },
  { id: 'gn-hardware', name: 'Hardware store stories', short: 'Hardware stores', kind: 'rss', url: googleNewsUrl('"hardware store" OR "independent retailers"') },
  { id: 'smallbiztrends', name: 'Small Business Trends', short: 'Small Biz Trends', kind: 'rss', url: 'https://www.smallbiztrends.com/feed' },
  { id: 'sba', name: 'U.S. Small Business Administration', short: 'SBA', kind: 'rss', url: 'https://www.sba.gov/rss' },
  { id: 'gn-smallbusiness', name: 'Small business stories', short: 'Small business', kind: 'rss', url: googleNewsUrl('"small business owners"') },
  // Businesses that work by appointment or bill their clients (2026-11-16); every feed answered with stories that day.
  { id: 'modernsalon', name: 'Modern Salon', kind: 'rss', url: 'https://www.modernsalon.com/rss' },
  { id: 'americansalon', name: 'American Salon', kind: 'rss', url: 'https://www.americansalon.com/rss.xml' },
  { id: 'massagemag', name: 'Massage Magazine', short: 'Massage Mag', kind: 'rss', url: 'https://www.massagemag.com/feed/' },
  { id: 'gn-salon', name: 'Salon & spa stories', short: 'Salons & spas', kind: 'rss', url: googleNewsUrl('"salon owners" OR "barbershop" OR "day spa"') },
  { id: 'dentistrytoday', name: 'Dentistry Today', kind: 'rss', url: 'https://www.dentistrytoday.com/feed/' },
  { id: 'dvm360', name: 'dvm360', kind: 'rss', url: 'https://www.dvm360.com/rss' },
  { id: 'healthcaredive', name: 'Healthcare Dive', kind: 'rss', url: 'https://www.healthcaredive.com/feeds/news/' },
  { id: 'gn-clinic', name: 'Practice stories', short: 'Practices', kind: 'rss', url: googleNewsUrl('"dental practice" OR "private practice" OR "physical therapy clinic"') },
  { id: 'athleticbusiness', name: 'Athletic Business', kind: 'rss', url: 'https://www.athleticbusiness.com/rss' },
  { id: 'clubsolutions', name: 'Club Solutions', kind: 'rss', url: 'https://www.clubsolutionsmagazine.com/feed/' },
  { id: 'yogajournal', name: 'Yoga Journal', kind: 'rss', url: 'https://www.yogajournal.com/feed/' },
  { id: 'gn-studio', name: 'Studio & gym stories', short: 'Studios & gyms', kind: 'rss', url: googleNewsUrl('"gym owners" OR "yoga studio" OR "fitness studio"') },
  { id: 'cleanfax', name: 'Cleanfax', kind: 'rss', url: 'https://www.cleanfax.com/feed/' },
  { id: 'cmm', name: 'Cleaning & Maintenance Management', short: 'CMM', kind: 'rss', url: 'https://cmmonline.com/feed/' },
  { id: 'gn-homecare', name: 'Home service stories', short: 'Home services', kind: 'rss', url: googleNewsUrl('"cleaning business" OR "lawn care business" OR "home services"') },
  { id: 'cpapractice', name: 'CPA Practice Advisor', short: 'CPA Practice', kind: 'rss', url: 'https://www.cpapracticeadvisor.com/rss' },
  { id: 'marketingdive', name: 'Marketing Dive', kind: 'rss', url: 'https://www.marketingdive.com/feeds/news/' },
  { id: 'creativebloq', name: 'Creative Bloq', kind: 'rss', url: 'https://www.creativebloq.com/feed' },
  { id: 'gn-services', name: 'Agency & firm stories', short: 'Agencies & firms', kind: 'rss', url: googleNewsUrl('"small agency" OR "consulting firm" OR "accounting firm" OR "freelancers"') },
  { id: 'hn', name: 'Hacker News', kind: 'hn', url: 'https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=30' },
  // SkimpCode: the most discussed AI stories on Hacker News (same search API and parser as the front page).
  { id: 'ai', name: 'AI on Hacker News', short: 'AI', kind: 'hn', url: 'https://hn.algolia.com/api/v1/search?query=AI%20LLM%20GPT%20Claude%20model&optionalWords=AI%20LLM%20GPT%20Claude%20model&tags=story&numericFilters=points%3E40&hitsPerPage=30' },
  { id: 'yc', name: 'Y Combinator', kind: 'rss', url: 'https://www.ycombinator.com/blog/rss/' },
  { id: 'techcrunch', name: 'TechCrunch Startups', short: 'TechCrunch', kind: 'rss', url: 'https://techcrunch.com/category/startups/feed/' },
  { id: 'startupfortune', name: 'Startup Fortune', kind: 'rss', url: 'https://startupfortune.com/feed/' },
];
export const NEWS_SOURCE_IDS = NEWS_SOURCES.map((s) => s.id);
export const isNewsSourceId = (v: unknown): v is NewsSourceId => NEWS_SOURCES.some((s) => s.id === v);

/** A YouTube channel Morf recommends, read from its public feed (no account, no key). Each id was checked to resolve. */
/** `lead`: a channel about running the business or doing the work; its videos come before the others'. */
export interface Channel { readonly id: string; readonly name: string; readonly lead?: boolean }
/**
 * Recommended videos for each trade: how-tos, trade tips and running-the-business advice, from the channels' own public
 * feeds. The `lead` channels (running the business, doing the work) come first; the rest (food shows, home improvement)
 * after, so the first view helps run the business. Shorts are left out. YouTube search would need a Data API key, so these are curated lists instead (2026-11-12).
 */
export const CHANNEL_LISTS = {
  /** Contractor videos (owner, 2026-11-11: "videos about contractors on youtube"). */
  contractors: [
    { id: 'UCzr30osBdTmuFUS8IfXtXmg', name: 'Essential Craftsman', lead: true },
    { id: 'UCFCTrfb1JUJjs3Im8OZDtBw', name: 'Matt Risinger', lead: true },
    { id: 'UCUtWNBWbFL9We-cdXkiAuJA', name: 'This Old House', lead: true },
    { id: 'UCWXEQsK3UiHszjwgGN5HUeQ', name: 'RR Buildings', lead: true },
    { id: 'UCnorhjQR4zJkT7AVNhu395Q', name: 'Home RenoVision DIY', lead: true },
  ],
  food: [
    { id: 'UCJV7Qy0bakHCGnsx4tK7iaw', name: 'The Restaurant Boss', lead: true },
    { id: 'UCJSERtxnAE3V7T9PQ19w_Og', name: 'Restaurant Unstoppable', lead: true },
    { id: 'UCRzPUBhXUZHclB7B5bURFXw', name: 'Eater' },
    { id: 'UCaLfMkkHhSA_LaCta0BzyhQ', name: 'Munchies' },
    { id: 'UCLGNeElk4sNgzUrZr0c9krA', name: 'Chef Jean-Pierre' },
  ],
  makers: [
    { id: 'UCrU8iuSBmgZUNUoU1-sYfbQ', name: 'Etsy', lead: true },
    { id: 'UCIv38OrggTu3vNkCAo96-CQ', name: 'Shopify', lead: true },
    { id: 'UCmaglnFeg6S_Qh1IfrIuPuA', name: 'CandleScience', lead: true },
    { id: 'UCqZL_f4Jp8yHnv2KNvcsWeg', name: 'Florian Gadsby' },
    { id: 'UCdvn5uUmBMRktSNfs9wJbTg', name: 'Craft Industry Alliance', lead: true },
  ],
  auto: [
    { id: 'UCtAGzm9e_liY7ko1PBhzTHA', name: 'South Main Auto', lead: true },
    { id: 'UCn4Ifss-t3wMT6VBzQoKPUA', name: 'Pine Hollow Auto Diagnostics', lead: true },
    { id: 'UC_q-UNDJeEBSHqKzAP_8x_A', name: 'EricTheCarGuy', lead: true },
    { id: 'UC2kEuLCRUrWAvHlupobn4aw', name: 'Watch Wes Work', lead: true },
    { id: 'UC2gRQKQgI3CsrcnMuHPyYsQ', name: 'HumbleMechanic', lead: true },
  ],
  retail: [
    { id: 'UCwVXWIlRuw0SlMHhAyfQu0A', name: 'The Retail Doctor', lead: true },
    { id: 'UC9k7s72NgvhOhTxQGtW21Og', name: 'Do it Best', lead: true },
    { id: 'UC75EYu084suwIz23xAwMMkw', name: 'Ace Hardware' },
    { id: 'UCUtWNBWbFL9We-cdXkiAuJA', name: 'This Old House' },
  ],
  smallbiz: [
    { id: 'UCxXd9AWfNNaNipcXNmFuCAw', name: 'U.S. Small Business Administration', lead: true },
    { id: 'UCIv38OrggTu3vNkCAo96-CQ', name: 'Shopify', lead: true },
    { id: 'UCuoxrRDDgk3UUnxR4tlkJYQ', name: 'Marie Forleo', lead: true },
  ],
} as const satisfies Record<string, readonly Channel[]>;
export type ChannelListId = keyof typeof CHANNEL_LISTS;
export const isChannelListId = (v: unknown): v is ChannelListId => typeof v === 'string' && Object.prototype.hasOwnProperty.call(CHANNEL_LISTS, v);
/** Kept for anything that still names the contractors' list directly. */
export const CONTRACTOR_CHANNELS: readonly Channel[] = CHANNEL_LISTS.contractors;

/**
 * What kind of business is open, as far as the News and Videos cards care: which news sources lead, which channels
 * recommend videos, and what the cards are called.
 */
export type TradeId = 'construction' | 'foodtruck' | 'restaurant' | 'makers' | 'auto' | 'retail' | 'beauty' | 'health' | 'classes' | 'homecare' | 'services' | 'smallbiz';
export interface Trade {
  readonly id: TradeId;
  /** "Food truck": the cards read "Food truck news" and "Food truck videos". */
  readonly label: string;
  /** The News card's title (the label's own words when it reads better than "<label> news"). */
  readonly news: string;
  /** This trade's sources, the one shown first leading: a trade publication, so the first view is industry news. */
  readonly sources: readonly NewsSourceId[];
  readonly videos: ChannelListId;
}
export const BUSINESS_TRADES: Readonly<Record<TradeId, Trade>> = {
  construction: { id: 'construction', label: 'Contractor', news: 'Construction news', sources: ['constructiondive', 'enr', 'fcp'], videos: 'contractors' },
  foodtruck: { id: 'foodtruck', label: 'Food truck', news: 'Food truck news', sources: ['restaurantdive', 'mobilecuisine', 'nrn', 'gn-foodtruck'], videos: 'food' },
  restaurant: { id: 'restaurant', label: 'Restaurant', news: 'Restaurant news', sources: ['restaurantdive', 'nrn', 'mobilecuisine', 'gn-restaurant'], videos: 'food' },
  makers: { id: 'makers', label: 'Maker', news: 'Maker & seller news', sources: ['craftindustry', 'practicalecommerce', 'gn-handmade'], videos: 'makers' },
  auto: { id: 'auto', label: 'Auto repair', news: 'Auto repair news', sources: ['aftermarketnews', 'tirereview', 'gn-autorepair'], videos: 'auto' },
  retail: { id: 'retail', label: 'Hardware & retail', news: 'Hardware & retail news', sources: ['hardwareretailing', 'retaildive', 'lbmjournal', 'gn-hardware'], videos: 'retail' },
  beauty: { id: 'beauty', label: 'Salon & spa', news: 'Salon & spa news', sources: ['modernsalon', 'americansalon', 'massagemag', 'gn-salon'], videos: 'smallbiz' },
  health: { id: 'health', label: 'Clinic', news: 'Practice news', sources: ['healthcaredive', 'dentistrytoday', 'dvm360', 'gn-clinic'], videos: 'smallbiz' },
  classes: { id: 'classes', label: 'Studio & gym', news: 'Studio & gym news', sources: ['athleticbusiness', 'clubsolutions', 'yogajournal', 'gn-studio'], videos: 'smallbiz' },
  homecare: { id: 'homecare', label: 'Home services', news: 'Home service news', sources: ['cleanfax', 'cmm', 'gn-homecare'], videos: 'smallbiz' },
  services: { id: 'services', label: 'Agency & firm', news: 'Agency & firm news', sources: ['marketingdive', 'cpapractice', 'creativebloq', 'gn-services'], videos: 'smallbiz' },
  smallbiz: { id: 'smallbiz', label: 'Small business', news: 'Small business news', sources: ['smallbiztrends', 'sba', 'gn-smallbusiness'], videos: 'smallbiz' },
};
export const isTradeId = (v: unknown): v is TradeId => typeof v === 'string' && Object.prototype.hasOwnProperty.call(BUSINESS_TRADES, v);

/** The sample businesses' trades, by sample id (src/answers/sample/mode.ts). */
export const SAMPLE_TRADES: Readonly<Record<string, TradeId>> = {
  plumbline: 'construction',
  'rosas-cocina': 'foodtruck',
  'kiln-and-wick': 'makers',
  'dantes-auto': 'auto',
  'main-street-goods': 'retail',
  'fern-and-finch': 'beauty',
  'harbor-physio': 'health',
  'northside-yoga': 'classes',
  'tidy-nest': 'homecare',
  'slate-studio': 'services',
};

/**
 * The trade of a business from what its owner said it is (the onboarding's business_kind), and whether Morf took it for
 * a contractor. Anything it cannot place is a small business.
 */
export function tradeOfKind(kind: string | null | undefined, contractor = false): TradeId {
  const t = (kind ?? '').toLowerCase();
  if (/\bfood ?trucks?\b|\btaco (?:truck|stand|cart)\b|\bfood (?:cart|trailer)\b/.test(t)) return 'foodtruck';
  if (/\b(?:auto|car|cars|vehicle|vehicles|mechanics?|tires?|brakes?|transmissions?|oil change|body shop|collision)\b/.test(t)) return 'auto';
  if (contractor || /\b(?:contractors?|construction|remodel(?:ing|er)?|renovations?|roof(?:ing|er)?|plumb(?:ing|er)|electricians?|hvac|carpent(?:ry|er)|handyman|builders?|framing|concrete|landscap(?:ing|er))\b/.test(t)) return 'construction';
  if (/\b(?:restaurants?|caf[eé]s?|bakery|bakeries|catering|diner|pizzeria|pizza|taqueria|tacos?|coffee|kitchen|bistro|food|bar|brewery)\b/.test(t)) return 'restaurant';
  if (/\b(?:candles?|ceramics?|pottery|potter|handmade|crafts?|etsy|makers?|jewel(?:ry|lery)|soaps?|prints?|knit(?:ting)?|woodwork(?:ing)?)\b/.test(t)) return 'makers';
  if (/\b(?:clean(?:ing|ers?)|maids?|janitorial|housekeep\w*|lawn|mowing|pest control|pool (?:service|cleaning|care)|pressure wash\w*|window (?:cleaning|washing)|movers?|moving company|dog walk\w*|pet sitt\w*)\b/.test(t)) return 'homecare';
  if (/\b(?:agenc(?:y|ies)|consult\w*|freelanc\w*|accountants?|accounting|bookkeep\w*|cpa|law(?:yers?)?|attorneys?|architect\w*|photograph\w*|marketing|real estate|realtors?|(?:graphic|web|interior|brand) design\w*|design (?:studio|agency|firm))\b/.test(t)) return 'services';
  if (/\b(?:salons?|barber\w*|hair\w*|stylists?|nails?|lash(?:es)?|spa|massage|estheti\w*|tattoos?|groom(?:ing|er|ers)|beauty)\b/.test(t)) return 'beauty';
  if (/\b(?:clinics?|dental|dentists?|chiropract\w*|physio\w*|physical therap\w*|therap(?:y|ist|ists)|counsel(?:ing|or|ors)|optometr\w*|veterinar\w*|vets?|medical|doctors?)\b/.test(t)) return 'health';
  if (/\b(?:gyms?|fitness|yoga|pilates|crossfit|personal train(?:er|ers|ing)|martial arts|karate|dance|tutor\w*|lessons|classes)\b/.test(t)) return 'classes';
  if (/\b(?:hardware|retail|retailer|shop|store|boutique|gifts?|goods)\b/.test(t)) return 'retail';
  return 'smallbiz';
}

export const youTubeChannelFeed = (channelId: string): string => `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`;
/** YouTube links posted to Hacker News (the idea behind Karpathy's HackerTube, read live from HN's public search). */
export type HnVideoOrder = 'top' | 'month' | 'recent';
/** A video list: a trade's recommended channels, or one of Hacker News's orders. */
export type VideoOrder = ChannelListId | HnVideoOrder;
export const VIDEO_ORDERS: readonly VideoOrder[] = [...(Object.keys(CHANNEL_LISTS) as ChannelListId[]), 'top', 'month', 'recent'];
export const isVideoOrder = (v: unknown): v is VideoOrder => (VIDEO_ORDERS as readonly unknown[]).includes(v);
export const HN_VIDEO_URLS: Readonly<Record<'top' | 'recent', string>> = {
  top: 'https://hn.algolia.com/api/v1/search?query=youtube.com&restrictSearchableAttributes=url&tags=story&numericFilters=points%3E20&hitsPerPage=100',
  recent: 'https://hn.algolia.com/api/v1/search_by_date?query=youtube.com&restrictSearchableAttributes=url&tags=story&numericFilters=points%3E20&hitsPerPage=100',
};
/** The best of the last 30 days: the same search as All-time, limited to what was posted since `nowSec - 30 days`. */
export const hnMonthVideosUrl = (nowSec: number): string =>
  `https://hn.algolia.com/api/v1/search?query=youtube.com&restrictSearchableAttributes=url&tags=story&numericFilters=points%3E20,created_at_i%3E${Math.floor(nowSec - 30 * 86_400)}&hitsPerPage=100`;
export const HACKERTUBE_URL = 'https://hackertube.org/';

/** The search bars on the board (owner, 2026-11-09: Google and Perplexity as simple search bars). Main builds the address, so the page can never ask it to open one of its own. */
export const SEARCH_ENGINES = [
  { id: 'google', name: 'Google', placeholder: 'Search Google', url: 'https://www.google.com/search?q=' },
  { id: 'perplexity', name: 'Perplexity', placeholder: 'Ask Perplexity anything', url: 'https://www.perplexity.ai/search?q=' },
] as const;
export type SearchEngineId = (typeof SEARCH_ENGINES)[number]['id'];
export const MAX_QUERY = 500;
export const isSearchEngineId = (v: unknown): v is SearchEngineId => SEARCH_ENGINES.some((e) => e.id === v);
/** The address of a search, or null for an unknown engine or an empty or oversize question. */
export function searchUrl(engine: unknown, query: unknown): string | null {
  if (!isSearchEngineId(engine) || typeof query !== 'string') return null;
  const q = query.replace(/\s+/g, ' ').trim();
  if (!q || q.length > MAX_QUERY) return null;
  return SEARCH_ENGINES.find((e) => e.id === engine)!.url + encodeURIComponent(q);
}

/** What the videos card can narrow to (owner, 2026-11-09: "more of a selection"): by what the title says. */
export const VIDEO_TOPICS = [
  { id: 'all', name: 'All', test: null },
  { id: 'framing', name: 'Framing', test: /\b(fram(e|es|ing)|joists?|rafters?|trusses|studs?|sheathing|walls?|deck(s|ing)?|roof(s|ing)?|stairs?)\b/i },
  { id: 'concrete', name: 'Concrete', test: /\b(concrete|foundations?|footings?|slabs?|rebar|forms?|masonry|block|brick|pour(ed|ing)?)\b/i },
  { id: 'finish', name: 'Finish', test: /\b(drywall|tile|trim|paint(ing)?|cabinets?|flooring|kitchen|bath(room)?|windows?|doors?|siding)\b/i },
  { id: 'ai', name: 'AI', test: /\b(ai|a\.i\.|llms?|gpt|claude|gemini|neural|machine learning|deep learning|transformers?|openai|anthropic|chatgpt|diffusion)\b/i },
  { id: 'code', name: 'Code', test: /\b(programming|code|coding|software|rust|python|javascript|typescript|golang|compiler|linux|kernel|database|api|git|developer|engineering|algorithms?|web|open source)\b/i },
  { id: 'science', name: 'Science', test: /\b(science|physics|math|mathematics|space|nasa|biology|chemistry|quantum|astronomy|universe|brain|climate|medicine|engineering)\b/i },
] as const;
export type VideoTopicId = (typeof VIDEO_TOPICS)[number]['id'];
export const matchesTopic = (title: string, topic: VideoTopicId): boolean => {
  const t = VIDEO_TOPICS.find((x) => x.id === topic);
  return !t?.test || t.test.test(title);
};

export const CRYPTO_IDS = ['bitcoin', 'ethereum', 'solana', 'dogecoin', 'ripple', 'cardano', 'binancecoin', 'avalanche-2', 'chainlink', 'litecoin'] as const;
export const STOCK_SYMBOLS = ['SPY', 'QQQ', 'AAPL', 'NVDA', 'TSLA', 'MSFT', 'GOOGL', 'AMZN', 'META'] as const;
export const coinGeckoUrl = (ids: readonly string[]) =>
  `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${ids.join(',')}&sparkline=true&price_change_percentage=24h`;
export const yahooChartUrl = (symbol: string) => `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=15m`;

export interface NewsItem {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly source: NewsSourceId;
  readonly at: number | null;
  readonly points?: number;
  readonly comments?: number;
  readonly discussUrl?: string;
  /** Who published it, when the feed names someone other than the source (a Google News search names each paper). */
  readonly publisher?: string;
  /** The publisher's own site (example.com), for a story whose link goes through the source. */
  readonly site?: string;
  /** A picture for the story. From the parser: the feed's image URL. From main: a data: image (the renderer's CSP admits no image host), or ''. */
  readonly image?: string;
}
export interface VideoItem {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly videoId: string;
  /** From the parser: YouTube's thumbnail URL. From main: a data: image (the renderer's CSP admits no image host), or ''. */
  readonly thumb: string;
  readonly at: number | null;
  readonly points: number;
  readonly discussUrl: string;
  /** The channel it is from, for a contractor's video. */
  readonly channel?: string;
}
export interface Quote {
  readonly symbol: string;
  readonly name: string;
  readonly price: number;
  readonly changePct: number | null;
  /** Oldest first: 7 days hourly for crypto, today in 15-minute steps for stocks. */
  readonly series: readonly number[];
  readonly kind: 'crypto' | 'stock';
}
export interface Markets { readonly crypto: readonly Quote[]; readonly stocks: readonly Quote[] }
export type FeedRead<T> = { readonly ok: true; readonly value: T; readonly at: number } | { readonly ok: false; readonly message: string };

export interface HomeFeedsBridge {
  news(source: NewsSourceId, force?: boolean): Promise<FeedRead<readonly NewsItem[]>>;
  videos(order: VideoOrder, force?: boolean): Promise<FeedRead<readonly VideoItem[]>>;
  markets(force?: boolean): Promise<FeedRead<Markets>>;
  /** Opens in the browser; main opens only links it served in a feed. */
  open(url: string): Promise<void>;
  /** Runs a search in the browser: main builds the address from the engine and the words. */
  search(engine: SearchEngineId, query: string): Promise<void>;
}
declare global { interface Window { morfHomeFeeds?: HomeFeedsBridge } }

const MAX_ITEMS = 30;
/** The video reel scrolls, so it keeps more than the news list does (owner, 2026-11-09: "add more videos to the HN widget"). */
export const MAX_VIDEOS = 48;
const text = (v: unknown, max = 300): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** Only plain web links leave a feed: https (http upgraded), no credentials. */
export function webLink(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol === 'http:') u.protocol = 'https:';
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    return u.toString();
  } catch {
    return null;
  }
}
const hnItem = (id: string) => `https://news.ycombinator.com/item?id=${id}`;
const hits = (json: unknown): Record<string, unknown>[] =>
  json && typeof json === 'object' && Array.isArray((json as { hits?: unknown }).hits) ? (json as { hits: Record<string, unknown>[] }).hits : [];

export function parseHnNews(json: unknown): NewsItem[] {
  const out: NewsItem[] = [];
  for (const h of hits(json)) {
    const id = text(h.objectID, 20);
    const title = text(h.title);
    if (!/^\d+$/.test(id) || !title) continue;
    const at = num(h.created_at_i);
    out.push({
      id: `hn-${id}`, title, source: 'hn', url: webLink(h.url) ?? hnItem(id), discussUrl: hnItem(id),
      at: at === null ? null : at * 1000, points: num(h.points) ?? 0, comments: num(h.num_comments) ?? 0,
    });
  }
  return out.slice(0, MAX_ITEMS);
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function decode(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    });
}
const tag = (block: string, name: string): string => {
  const m = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, 'i').exec(block);
  return m ? decode(m[1]!).trim() : '';
};

/** The picture a feed item carries (https only): its media tag, an image enclosure, or the first image in its body; null when it has none. */
export function rssImage(block: string): string | null {
  const media = /<media:(?:content|thumbnail)\b[^>]*\burl=["']([^"']+)["']/i.exec(block);
  const enclosure = /<enclosure\b(?=[^>]*\btype=["']image\/)[^>]*\burl=["']([^"']+)["']/i.exec(block);
  const body = block.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
  const inline = /<img\b[^>]*\bsrc=["']([^"']+)["']/i.exec(body);
  const raw = media?.[1] ?? enclosure?.[1] ?? inline?.[1];
  // Only a picture the feed already serves over https: a plain-http one is not upgraded (it may not exist there), so the
  // phone, which loads pictures straight from the site, never asks for an address the feed did not give.
  const link = raw ? decode(raw).trim() : '';
  return /^https:\/\//i.test(link) ? webLink(link) : null;
}

/** A picture main may fetch: a plain https web address on a public host (never an IP, localhost or a local name). */
export function isPublicImageUrl(raw: string): boolean {
  const link = webLink(raw);
  if (!link) return false;
  const host = new URL(link).hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.localhost')) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':')) return false;
  return host.includes('.');
}

/**
 * Headlines a Google News search may bring that do not belong on an owner's desktop: crime, violence, death, accidents,
 * fires, lawsuits and arrests. Conservative: a business story that only mentions one of these words is dropped too.
 * Only Google News searches are filtered; a trade publication's own feed is shown as it comes.
 */
const GRIM = /\b(?:police|cops?|sheriff'?s?|arrest\w*|charged|accused|indict\w*|sentenc\w*|guilty|convict\w*|prison|jail\w*|inmates?|court docs?|murder\w*|homicides?|kill\w*|shot|shoot\w*|guns?|gunman|gunfire|stab\w*|assault\w*|rap(?:e|ed|es|ing|ist)|sexual\w*|abuse\w*|dead|dies|died|death\w*|fatal\w*|crash\w*|accidents?|explo(?:sion|sions|ded|des|de)|blast|fire|fires|blaze|burn(?:ed|s|t)?|injur\w*|victims?|burglar\w*|robb\w*|theft|thie(?:f|ves)|stolen|steal\w*|vandal\w*|lawsuits?|sued|sues|suing|suit|wrongful|class action|carbon monoxide|poison\w*|overdose\w*|drunk|dui|scam\w*|fraud\w*|missing|hostage|trafficking)\b/i;
export const isCalmHeadline = (title: string): boolean => !GRIM.test(title);

/** RSS 2.0 items: title, link, date and picture. Anything else in the feed (HTML bodies, scripts) is never read as markup. */
export function parseRss(xml: string, source: NewsSourceId): NewsItem[] {
  const out: NewsItem[] = [];
  for (const m of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const block = m[1]!;
    const title = text(tag(block, 'title'));
    const url = webLink(tag(block, 'link'));
    if (!title || !url) continue;
    if (source.startsWith('gn-') && !isCalmHeadline(title)) continue;
    const at = Date.parse(tag(block, 'pubDate'));
    const image = rssImage(block);
    // A Google News search names each story's paper (<source url="…">Paper</source>) and ends the title with " - Paper".
    const publisher = text(tag(block, 'source'), 80);
    const siteUrl = webLink(/<source\b[^>]*\burl=["']([^"']+)["']/i.exec(block)?.[1] ?? '');
    const site = siteUrl ? new URL(siteUrl).hostname.replace(/^www\./, '') : '';
    const shown = publisher && title.endsWith(` - ${publisher}`) ? title.slice(0, -(publisher.length + 3)).trim() || title : title;
    out.push({
      id: `${source}-${url}`, title: shown, url, source, at: Number.isFinite(at) ? at : null,
      ...(image ? { image } : {}), ...(publisher ? { publisher } : {}), ...(site ? { site } : {}),
    });
    if (out.length === MAX_ITEMS) break;
  }
  return out;
}

/** The 11-character id of a YouTube watch, short, embed or shorts link; null for anything else. */
export function youTubeId(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  const host = u.hostname.replace(/^(www\.|m\.)/, '');
  let id: string | null = null;
  if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0] ?? null;
  else if (host === 'youtube.com') {
    if (u.pathname === '/watch') id = u.searchParams.get('v');
    else { const m = /^\/(embed|shorts|live)\/([^/?#]+)/.exec(u.pathname); id = m ? m[2]! : null; }
  }
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}

/** A YouTube Short: the feed links it under /shorts/ (it gives no duration), or its title is tagged #shorts. */
const isShort = (block: string, title: string): boolean =>
  /<link\b[^>]*rel=["']alternate["'][^>]*href=["'][^"']*\/shorts\//i.test(block) || /#shorts?\b/i.test(title);

/** A YouTube channel's Atom feed: each video's id, title, date and the channel, Shorts left out. Nothing in the feed is read as markup. */
export function parseYouTubeFeed(xml: string): VideoItem[] {
  const out: VideoItem[] = [];
  const channel = text(tag(xml.split(/<entry\b/i)[0] ?? '', 'name'));
  const channelUrl = webLink(/<link\b[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["']/i.exec(xml.split(/<entry\b/i)[0] ?? '')?.[1] ?? '');
  for (const m of xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)) {
    const block = m[1]!;
    const videoId = tag(block, 'yt:videoId');
    const title = text(tag(block, 'title'));
    if (!/^[\w-]{11}$/.test(videoId) || !title || isShort(block, title)) continue;
    const at = Date.parse(tag(block, 'published'));
    out.push({
      id: `yt-${videoId}`, title, url: `https://www.youtube.com/watch?v=${videoId}`, videoId,
      thumb: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`, at: Number.isFinite(at) ? at : null,
      points: 0, discussUrl: channelUrl ?? `https://www.youtube.com/watch?v=${videoId}`, ...(channel ? { channel } : {}),
    });
    if (out.length === MAX_VIDEOS) break;
  }
  return out;
}

export function parseHnVideos(json: unknown): VideoItem[] {
  const out: VideoItem[] = [];
  const seen = new Set<string>();
  for (const h of hits(json)) {
    const id = text(h.objectID, 20);
    const title = text(h.title);
    const url = webLink(h.url);
    const videoId = url ? youTubeId(url) : null;
    if (!/^\d+$/.test(id) || !title || !url || !videoId || seen.has(videoId)) continue;
    seen.add(videoId);
    const at = num(h.created_at_i);
    out.push({
      id: `hn-${id}`, title, url: `https://www.youtube.com/watch?v=${videoId}`, videoId,
      thumb: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`, at: at === null ? null : at * 1000,
      points: num(h.points) ?? 0, discussUrl: hnItem(id),
    });
  }
  return out.slice(0, MAX_VIDEOS);
}

/** Keep a chart light: at most `max` evenly spaced points, always ending on the latest. */
export function thin(series: readonly number[], max = 60): number[] {
  const clean = series.filter((v) => Number.isFinite(v));
  if (clean.length <= max) return clean;
  const step = (clean.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => clean[Math.round(i * step)]!);
}

export function parseCoinGecko(json: unknown): Quote[] {
  if (!Array.isArray(json)) return [];
  const out: Quote[] = [];
  for (const c of json as Record<string, unknown>[]) {
    const price = num(c?.current_price);
    const symbol = text(c?.symbol, 12).toUpperCase();
    if (price === null || !symbol) continue;
    const spark = (c.sparkline_in_7d as { price?: unknown } | undefined)?.price;
    out.push({
      symbol, name: text(c.name, 60) || symbol, price, changePct: num(c.price_change_percentage_24h),
      series: thin(Array.isArray(spark) ? (spark as unknown[]).filter((v): v is number => typeof v === 'number') : []), kind: 'crypto',
    });
  }
  return out;
}

export function parseYahooChart(json: unknown, symbol: string): Quote | null {
  const result = (json as { chart?: { result?: unknown[] } } | null)?.chart?.result?.[0] as
    { meta?: Record<string, unknown>; indicators?: { quote?: { close?: unknown[] }[] } } | undefined;
  const meta = result?.meta;
  const price = num(meta?.regularMarketPrice);
  if (!meta || price === null) return null;
  const prev = num(meta.chartPreviousClose) ?? num(meta.previousClose);
  const closes = (result?.indicators?.quote?.[0]?.close ?? []).filter((v): v is number => typeof v === 'number');
  return {
    symbol: text(meta.symbol, 12) || symbol, name: text(meta.shortName, 60) || symbol, price,
    changePct: prev ? ((price - prev) / prev) * 100 : null, series: thin(closes), kind: 'stock',
  };
}
