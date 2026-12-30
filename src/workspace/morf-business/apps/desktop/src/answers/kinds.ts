/**
 * What Morf can turn into: a fixed set of answers, each one a component over the business's own records. A question is
 * only ever routed to one of these (never to generated UI), and every number in an answer is computed from the store.
 *
 * `strong` phrases nearly settle the question on their own; `words` add evidence. Both are matched against the normalized
 * question (morph's normalizeText: lowercase, no apostrophes, "change orders" -> change_order, "brought in" -> collected).
 * The examples teach the model fallback and seed the reliability corpus (tests/answers-understand.test.ts).
 */
export type AnswerKind =
  | 'pulse'
  | 'week'
  | 'sales'
  | 'money_owed'
  | 'jobs'
  | 'job_costs'
  | 'bids'
  | 'attention'
  | 'change_orders'
  | 'crew'
  | 'paperwork'
  | 'subs'
  | 'customers'
  | 'safety'
  | 'inspections'
  // A business that sells (owner, 2026-11-12): what sold, what ships, what is low, what is in the shop.
  | 'top_items'
  | 'orders'
  | 'stock'
  | 'work_orders'
  // A business that works by appointment (2026-11-16): a salon, a clinic, a studio's classes, a cleaner's visits.
  | 'appointments'
  // Price memory (2026-11-12): what a customer was charged, what an item sells for and since when, what something costs.
  | 'customer_prices'
  | 'item_prices'
  | 'item_costs'
  // Replay (2026-11-14): the business's real past rerun with one rule changed. Rules: drop the worst jobs, deposits, raise prices.
  | 'replay';

export type FocusType = 'project' | 'client' | 'sub';

export interface AnswerSpec {
  readonly kind: AnswerKind;
  /** What the answer is, as a chip or a choice. */
  readonly title: string;
  /** One line for the model chooser. */
  readonly about: string;
  readonly examples: readonly string[];
  readonly strong: readonly RegExp[];
  readonly words: Readonly<Record<string, number>>;
  /** Which named things it can narrow to. */
  readonly focus: readonly FocusType[];
  /** The card's width on the stage, in px. */
  readonly width: number;
}

const w = (list: string, weight = 1): Record<string, number> => Object.fromEntries(list.split(' ').map((word) => [word, weight]));

export const ANSWERS: readonly AnswerSpec[] = [
  {
    kind: 'pulse',
    title: 'Business at a glance',
    about: 'Overall health of the business: billing, money owed, pipeline, active jobs and what needs attention.',
    examples: ['how is business', 'give me the rundown', 'how are we doing', 'catch me up', 'morning briefing'],
    strong: [
      /\bhow(?:s| is| are)? (?:business|things|biz|everything|it going|we doing|we looking|the business|the company|my business|our business)\b/,
      /\bhow (?:am i|are we|is the company|is the business) (?:doing|going|looking|tracking)\b/,
      /\bhow (?:did|have) we (?:do|done)\b/,
      /\b(?:rundown|run down|run-down|snapshot|briefing|overview|big picture|bird s eye|state of (?:things|the business|play))\b/,
      /\b(?:catch|bring) me up\b|\bup to speed\b|\bbrief me\b|\bwhat did i miss\b|\bwhats new\b|\bdashboard\b|\bkpis?\b|\bpulse\b/,
      /\b(?:update|report|status|summary) (?:on|for|of) (?:the )?(?:business|company|everything|things|it all)\b|\bstatus report\b|\bquick update\b|\b(?:good|bad|great|slow|strong) (?:month|week|quarter|year)\b|\bhighlights?\b|\blowlights?\b/,
      // A shop, a truck, a garage, a studio: "how's the shop doing", "how did this week go".
      /\bhow(?:s| is| are| was)? (?:the|my|our) (?:shop|store|truck|food truck|garage|studio|bakery|cafe|restaurant|salon|place|business) (?:doing|going|looking|been)?\b/,
      /\bhow (?:did|was|is|has) (?:this|the|my|our|last|that) (?:week|month|weekend|quarter|year|day) (?:go|going|gone|been|look|looking|shape up)\b|\bhow (?:did|was) (?:it|business|today) (?:go|been)?\s?(?:this|last) (?:week|month)\b/,
    ],
    words: { ...w('business overall overview summary snapshot health kpi dashboard everything rundown company'), ...w('numbers things', 0.5) },
    focus: [],
    width: 880,
  },
  {
    kind: 'week',
    title: 'Your week',
    about: 'Calendar of the week (or a day): inspections, deadlines, bids due, work in progress on site.',
    examples: ['what does my week look like', 'whats on today', 'what is coming up next week', 'how busy am i', 'show my schedule'],
    // Scene-setting phrases ("what's coming up") are FRAMES in understand.ts: they lead only when nothing else is asked.
    strong: [
      /\b(?:my|the|this|our|next|whole) week (?:look|looking|shaping)\b|\bwhat does (?:my|the|this|our|next) week\b/,
      /\b(?:schedule|calendar|agenda|planner|itinerary)\b/,
      /\bhow busy\b|\bam i busy\b|\bslammed\b|\bfree time\b|\bwhere (?:am i|should i be|do i need to be)\b|\bmy day\b/,
    ],
    words: { ...w('schedule calendar agenda busy upcoming plan planned day days week weekend deadline appointment meeting'), ...w('due tomorrow today', 0.5) },
    focus: ['project'],
    width: 1040,
  },
  {
    kind: 'sales',
    title: 'Sales & billing',
    about: 'Revenue: billed and collected by month, compared with the month before, the year trend and backlog.',
    examples: ['how are sales doing', 'how much did we bill this month', 'revenue this year', 'are we up from last month', 'how much have we brought in'],
    strong: [
      /\bsales\b|\brevenue\b|\bincome\b|\bturnover\b|\btop ?line\b|\bgross (?:sales|revenue|receipts|billings?)\b/,
      /\b(?:take|took|taking|taken|pull|pulled|rake|raked) in\b|\bon pace\b|\bbeat last (?:year|month|quarter)\b|\bpacing\b/,
      /\bbill(?:ed|ing)?\b|\binvoiced\b|\bcollect(?:ed|ion|ions)?\b|\bbacklog\b|\bbookings?\b|\bunder contract\b/,
      /\bhow much (?:money |cash |work |revenue )?(?:did|have|has|do|is) (?:we|i) (?:make|made|earn|earned|bring|brought|bill|billed|do|done|pull|pulled|collect|collected|booked|have)\b/,
      /\bhow much (?:work|business) (?:is |do we have )?(?:booked|signed|under contract|on the books)\b/,
      /\b(?:made|make|earn|earned|making) (?:this|last|so far|any)\b|\bmoney (?:in|coming in)\b/,
      /\b(?:up|down) (?:from|vs|versus|compared)\b|\b(?:up|down) on (?:last|the year|the month)\b|\bgrowing\b|\bgrowth\b/,
    ],
    words: { ...w('sales revenue billed billing bill invoiced collected collect collection income earned made make backlog growth trend booked bookings'), ...w('money month year', 0.5) },
    focus: ['project', 'client'],
    width: 920,
  },
  {
    kind: 'money_owed',
    title: 'Money owed to you',
    about: 'Receivables: unpaid pay applications or open sales by age, who owes what, retainage held.',
    examples: ['who owes me money', 'what is overdue', 'unpaid invoices', 'show my receivables', 'who hasnt paid'],
    strong: [
      /\bowes? (?:me|us|you)\b|\bowed\b|\bowing\b|\bin the hole\b|\bun ?paid\b/,
      /\bowes? (?:the )?(?:most|anything|money)\b|\bwho owes\b|\b(?:clients?|customers?) (?:who |that )?owe\b|\blate (?:paying|payers?|on payments?|with payments?)\b/,
      /\b(?:invoice|invoices|bill|bills|pay_app|payment|payments)\b.{0,30}\b(?:\d+|thirty|sixty|ninety) days?\b|\bdays? (?:old|past due|overdue)\b/,
      /\b(?:un ?paid|outstanding|overdue|past due|late|open) (?:for )?(?:invoice|invoices|bill|bills|pay_app|payment|payments|balance|balances|money)\b/,
      /\b(?:invoice|invoices|bill|bills|pay_app|payment|payments|money|balance|balances|cash)\b.{0,20}\b(?:past due|overdue|late|unpaid|outstanding|owed)\b/,
      /\breceivables?\b|\baging\b|\bar\b|\bretainage\b|\bholdback\b|\b(?:whats|what is|how much is) outstanding\b/,
      /\b(?:hasnt|havent|has not|have not|didnt|did not|not) (?:paid|pay)\b|\bwaiting (?:on|for) (?:any |the |a |our |some )?(?:money|payment|payments|checks?|deposits?)\b/,
      /\bchase\b|\bchasing\b|\bcollect from\b|\bslow (?:payers?|paying)\b|\bbehind on (?:paying|payments?|pay)\b|\bpaid (?:up|in full)\b/,
      /\b(?:call|chase|ping|follow up with|nudge|bug) (?:\w+ )?(?:about|for|on) (?:a |the |their )?(?:payment|payments|money|invoices?|checks?)\b/,
    ],
    words: { ...w('owe owed owes owing unpaid overdue receivable aging retainage chase pay_app'), outstanding: 1.5, ...w('late invoice payment paid money check checks', 0.5) },
    focus: ['project', 'client'],
    width: 860,
  },
  {
    kind: 'jobs',
    title: 'Jobs in progress',
    about: 'Active projects: progress, schedule health, contract value, what is behind.',
    examples: ['how are my jobs going', 'project status', 'which jobs are behind schedule', 'where are we on riverside', 'show active projects'],
    strong: [
      /\bhow(?:s| is| are)? (?:(?!many\b|much\b)\w+ ){0,3}(?:job|jobs|project|projects)\b/,
      /\b(?:jobs?|projects?) (?:are |is )?(?:running |going )?(?:late|behind)\b|\brunning (?:late|behind)\b|\bwrap(?:ping)? up\b|\bclose to (?:done|finished|complete)\b/,
      /\bupdate (?:on|for) (?:all )?(?:the |my |our )?(?:jobs|projects|job|project)\b/,
      /\b(?:job|project) (?:status|update|updates|progress|list|board)\b|\bactive (?:job|jobs|project|projects)\b/,
      /\b(?:what|which) (?:jobs|projects) (?:are|do) we (?:running|have|doing|working)\b|\b(?:list|show)(?: me)? (?:my |our |the |all )?(?:jobs|projects)\b/,
      /\b(?:behind|ahead of|on) schedule\b|\bon track\b|\bfalling behind\b|\bslipping\b|\bdelayed\b/,
      /\bprogress\b|\bpercent (?:complete|done)\b|\bhow far along\b|\bwhere are we (?:at|on)\b|\bstatus of\b/,
    ],
    words: { ...w('job jobs project projects progress behind track delayed delay complete completion finish finished status'), ...w('late schedule', 0.5) },
    focus: ['project', 'client'],
    width: 960,
  },
  {
    kind: 'job_costs',
    title: 'Job costs & profit',
    about: 'Budget against actual cost per job and cost code, margins, which jobs are over budget.',
    examples: ['which jobs are over budget', 'are we making money on our jobs', 'job costs', 'what are my margins', 'budget vs actual'],
    strong: [
      /\bbudget\b|\bcost\b|\bcosts\b|\bmargins?\b|\bprofit\w*\b|\boverruns?\b|\bfade\b/,
      /\b(?:making|losing|make|lose) money\b|\bin the (?:red|black)\b|\bunderwater\b|\bbleeding (?:money|cash)\b/,
      /\bspent\b|\bspend(?:ing)?\b|\bexpenses?\b|\bcommitted\b/,
    ],
    words: { ...w('budget cost costs margin margins profit profitable profitability overrun spent spend spending expense expenses committed actual'), ...w('money losing making', 0.5) },
    focus: ['project'],
    width: 920,
  },
  {
    kind: 'bids',
    title: 'Bids & pipeline',
    about: 'Bids and estimates: what is being drafted, what is out waiting, win rate, what is due.',
    examples: ['how is my pipeline', 'what bids are due', 'whats our win rate', 'any estimates out', 'new work coming in'],
    strong: [
      /\bbids?\b|\bbidding\b|\bpipeline\b|\b(?:win|hit|close) (?:rate|ratio)\b/,
      /\bestimates?\b|\bproposals?\b|\bquotes?\b|\btenders?\b|\bprospects?\b|\bleads?\b|\bopportunit(?:y|ies)\b/,
      /\b(?:work|jobs|projects|leads) (?:are )?we (?:are )?chasing\b|\bchasing (?:work|jobs|leads|projects)\b/,
      /\bwinning (?:work|bids|jobs|projects)\b|\bwin (?:more )?(?:work|bids|jobs)\b/,
      /\bnew (?:work|business|jobs|projects|clients)\b|\bwork coming in\b|\b(?:did we|have we|we) (?:win|won|lose|lost)\b|\b(?:won|lost) (?:any|anything|bids?|jobs?|work|contracts?)\b/,
    ],
    words: { ...w('bid bids bidding pipeline estimate estimates proposal proposals quote quotes tender prospect prospects lead leads won win winning lost lose'), ...w('new', 0.5) },
    focus: ['client'],
    width: 900,
  },
  {
    kind: 'attention',
    title: 'Needs your attention',
    about: 'What is late, failing or waiting on the owner: overdue items, failed inspections, expiring insurance, pending approvals.',
    examples: ['what needs my attention', 'anything urgent', 'what should i worry about', 'whats overdue', 'any fires to put out'],
    strong: [
      /\battention\b|\burgent\b|\b(?:any|putting out|put out|fighting) fires?\b|\bfires? to put out\b|\bred flags?\b|\bheads up\b|\bescalat\w*\b/,
      /\bproblems?\b|\bissues?\b|\bconcerns?\b|\brisks?\b|\bwhats wrong\b|\bgoing wrong\b|\bfalling through\b|\bdropp\w* the ball\b/,
      /\bwhat should i (?:do|focus|look|worry|deal|handle|know|be (?:worried|concerned|watching))\b|\bworr(?:y|ied|ying)\b|\bconcern(?:ed|ing)?\b|\bpriorit\w*\b|\bto ?do\b|\bfollow ?ups?\b|\baction items?\b/,
      /\boverdue\b|\bslipping\b|\bstuck\b|\bblocked\b|\bwaiting on me\b|\bneeds? (?:me|my|a decision|approval|sign off|fixing|fixed|looking at|doing|done|handling)\b/,
      /\b(?:forgetting|forgot|overlooking|neglecting|missing anything)\b|\bblowing up\b|\bon fire\b|\bsign(?: |-)?off\b|\bneed to (?:approve|sign|decide|review)\b/,
    ],
    words: { ...w('attention urgent problem problems issue issues worry risk risks wrong overdue stuck blocked priority priorities focus todo followup'), ...w('late need needs', 0.5) },
    focus: ['project'],
    width: 820,
  },
  {
    kind: 'change_orders',
    title: 'Change orders',
    about: 'Change orders by status and job: pending approval, approved value, schedule days added.',
    examples: ['any pending change orders', 'how much in change orders', 'change orders on riverside', 'what extras are waiting for approval'],
    strong: [/\bchange_order\b|\bcos\b|\bextras?\b|\bscope changes?\b|\bowner changes?\b|\badd ons?\b/],
    words: { ...w('change_order extras extra scope'), ...w('pending approval approved', 0.5) },
    focus: ['project'],
    width: 860,
  },
  {
    kind: 'crew',
    title: 'Crew & labor',
    about: 'People on site per day and job (daily logs), hours and payroll for the crew.',
    examples: ['how many guys are on site', 'whats payroll this week', 'labor hours', 'who is working where', 'how much overtime'],
    strong: [
      /\bcrews?\b|\blabou?r\b|\bpayroll\b|\bmanpower\b|\bheadcount\b|\bovertime\b|\btimesheets?\b|\bwages?\b/,
      /\bhow many (?:guys|people|workers|men|hands|folks|bodies)\b|\bwho(?:s| is) working\b/,
      /\bhours\b|\bworkers?\b|\bguys\b|\bemployees?\b|\bstaff\b/,
    ],
    words: { ...w('crew crews labor labour payroll manpower headcount hours overtime worker workers guys employees staff team people wage wages timesheet daily_log'), ...w('working site', 0.5) },
    focus: ['project'],
    width: 900,
  },
  {
    kind: 'paperwork',
    title: 'RFIs & submittals',
    about: 'Open RFIs and submittals by job, with due dates; what is waiting on the architect or engineer.',
    examples: ['open rfis', 'any submittals due', 'what are we waiting on from the architect', 'show rfis on northgate'],
    strong: [/\brfis?\b|\bsubmittals?\b|\bshop drawings?\b|\bpaperwork\b|\bopen questions\b|\b(?:architect|engineer|designer)\b/],
    words: { ...w('rfi rfis submittal submittals architect engineer drawings paperwork'), ...w('answer answered approval', 0.5) },
    focus: ['project'],
    width: 860,
  },
  {
    kind: 'subs',
    title: 'Subcontractors',
    about: 'Subcontractors by trade, insurance certificates expiring or expired, contracts.',
    examples: ['whose insurance is expiring', 'show my subs', 'any expired cois', 'which subcontractors are on riverside'],
    strong: [
      /\bsubs\b|\bsubcontractors?\b|\binsurance\b|\bcois?\b|\bcoi\b|\bcompliance\b|\btrades?\b|\bexpir\w*\b|\bvendors?\b/,
      /\bwho does (?:our|the|all our) \w+\b|\b(?:electrician|plumber|framer|roofer|painter|mason|glazier|drywaller|excavator|landscaper|millworker|steel erector)s?\b|\b(?:hvac|steel|concrete|drywall|roofing|paint|glass|flooring|electrical|plumbing) (?:guy|guys|sub|company|contractor)\b/,
    ],
    words: { ...w('sub subs subcontractor subcontractors insurance coi compliance trade trades expiring expired vendor vendors certificate'), ...w('contract contracts', 0.5) },
    focus: ['sub', 'project'],
    width: 860,
  },
  {
    kind: 'customers',
    title: 'Clients',
    about: 'Clients ranked by contract value, their active work and contacts.',
    examples: ['who are my biggest clients', 'show my customers', 'top clients this year', 'client list'],
    strong: [/\bclients?\b|\bcustomers?\b|\bwho (?:are|do) we work (?:for|with)\b|\bcontacts?\b|\bphone numbers?\b|\bowners? list\b/],
    words: { ...w('client clients customer customers contact contacts relationship relationships repeat'), ...w('biggest top best', 0.5) },
    focus: ['client'],
    width: 860,
  },
  {
    kind: 'safety',
    title: 'Safety',
    about: 'Safety incidents and near misses, their severity and status.',
    examples: ['any safety incidents', 'has anyone been hurt', 'near misses this month', 'safety report'],
    strong: [/\bsafety\b|\bincidents?\b|\binjur\w*\b|\baccidents?\b|\bnear miss\w*\b|\bosha\b|\bhurt\b|\bhazards?\b/],
    words: w('safety incident incidents injury injuries accident accidents osha hurt hazard'),
    focus: ['project'],
    width: 800,
  },
  {
    kind: 'inspections',
    title: 'Inspections',
    about: 'Inspections scheduled and their results, by job and date.',
    examples: ['when are my inspections', 'did we pass inspection', 'any failed inspections', 'inspections this week'],
    strong: [
      /\binspections?\b|\binspectors?\b|\bre ?inspection\b|\bpass(?:ed)? (?:the )?inspection\b|\bfail(?:ed)? (?:the )?inspection\b/,
      /\bdid (?:the |we |it |they |our )?(?:\w+ ){0,2}(?:pass|fail)\b/,
    ],
    words: { ...w('inspection inspections inspector reinspection'), ...w('passed failed permit', 0.5) },
    focus: ['project'],
    width: 860,
  },
  {
    kind: 'top_items',
    title: 'Best sellers',
    about: 'What sold: every item ranked by sales and units for a period, against the same days before.',
    examples: ['what sold best this week', 'best sellers this month', 'what are my top products', 'what is selling', 'most popular item'],
    strong: [
      /\b(?:sold|sells|selling|seller|sellers)\b.{0,20}\b(?:best|most|top|well|fast(?:est)?|worst|least)\b|\b(?:best|top|fast(?:est)?|worst|hot(?:test)?|biggest)[ -]?(?:selling|sellers?)\b/,
      /\b(?:top|best|most popular|popular|biggest|worst|slowest)\s+(?:\w+\s+)?(?:items?|products?|dishes?|menu items?|skus?|things we sell|candles|tacos)\b/,
      /\bwhat(?:s| is| are)? (?:people |customers |folks )?(?:buying|ordering)\b|\bwhat (?:did|do|does) (?:people|customers|folks) (?:buy|order)\b|\bwhat (?:moved|is moving|sold|is selling|are we selling)\b/,
      /\bsales by (?:item|product|menu item|dish)\b|\b(?:item|product|menu) (?:sales|mix)\b/,
    ],
    words: { ...w('sold sell sells selling seller sellers item items product products menu dish dishes popular buying ordering'), ...w('best top most', 0.5) },
    focus: [],
    width: 880,
  },
  {
    kind: 'orders',
    title: 'Orders to ship',
    about: 'Orders waiting to be packed and shipped: due out today (or the day asked), late, and coming up next.',
    examples: ['how many orders ship today', 'what do i need to ship', 'orders to fulfill', 'what needs to be packed', 'any late orders'],
    strong: [
      /\b(?:ship|ships|shipping|shipped|fulfil|fulfill|fulfilled|fulfillment|fulfilment|pack|packed|packing|go out|goes out|going out|send out|mail out)\b.{0,25}\b(?:orders?|packages?|parcels?|boxes)\b|\b(?:orders?|packages?|parcels?|boxes)\b.{0,25}\b(?:ship|ships|shipping|shipped|to fulfil|to fulfill|fulfilled|to pack|packed|go out|goes out|going out|out the door)\b/,
      /\b(?:need|have|got|has) to (?:ship|pack|send out|fulfil|fulfill|mail out|go out)\b|\bwhat(?:s| is)? (?:shipping|going out|left to ship|left to pack)\b|\b(?:to|still to) (?:ship|pack)\b/,
      /\b(?:open|online|pending|unshipped|unfulfilled|late|new|outstanding|web|etsy|shopify|wholesale) orders?\b|\border queue\b|\bpacking list\b|\bpick list\b/,
    ],
    words: { ...w('order orders ship shipping shipped fulfill fulfil fulfillment pack packing packages parcels unshipped unfulfilled'), ...w('today late', 0.5) },
    focus: ['client'],
    width: 860,
  },
  {
    kind: 'stock',
    title: 'Running low',
    about: 'Inventory: what is at or below its reorder point, and what is out.',
    examples: ['what am i running low on', 'whats running low', 'what do i need to reorder', 'inventory levels', 'are we out of anything'],
    strong: [
      /\brunning (?:low|out|short)\b|\b(?:low|short) (?:on|in) (?:stock|inventory|supplies)?\b|\blow stock\b|\bout of stock\b|\bstock ?outs?\b|\bgetting low\b/,
      /\b(?:re ?order|re ?stock|replenish)\b|\bwhat (?:do|should) (?:i|we) (?:need to )?(?:buy more of|order more of|get more of)\b|\b(?:are|am) (?:we|i) out of\b|\bout of anything\b/,
      /\binventory\b|\bstock levels?\b|\bon hand\b|\bin stock\b|\bsupplies\b|\bpar levels?\b/,
    ],
    words: { ...w('stock inventory supplies low reorder restock short'), ...w('out need', 0.5) },
    focus: [],
    width: 840,
  },
  {
    kind: 'work_orders',
    title: 'In the shop',
    about: 'Work orders on the board: what is in the bays, waiting on parts, ready for pickup, and booked in.',
    examples: ['what cars are in the bay today', 'whats in the shop', 'show the work orders', 'which cars are ready', 'whats waiting on parts'],
    strong: [
      /\bwork ?orders?\b|\brepair orders?\b|\b(?:service )?tickets? (?:open|on the board)\b/,
      /\b(?:cars?|trucks?|vehicles?|rigs?)\b.{0,30}\b(?:bays?|lifts?|shop|garage|ready|waiting|in today|in for|pick ?up|parts|working on)\b|\b(?:in|on) the (?:bays?|lifts?)\b/,
      // Normalizing turns "what's" into "what" (it strips 's), so the old "whats in the shop" never matched what owners actually type.
      /\bwaiting (?:on|for) parts\b|\bready (?:for|to be) pick(?:ed)? ?up\b|\bwhat(?:s| is| are)? (?:we )?working on\b|\bwhat(?:s| is)? in the shop\b|\bin the shop (?:today|right now)\b/,
    ],
    words: { ...w('car cars truck trucks vehicle vehicles bay bays lift lifts repair repairs pickup work_order'), ...w('shop parts', 0.5) },
    focus: ['client'],
    width: 960,
  },
  {
    kind: 'appointments',
    title: 'Appointments',
    about: 'The appointment book: who is coming in today or on the days asked, when, for what and with whom, with no-shows and cancellations.',
    examples: ['who is coming in today', 'how many appointments this week', 'any no shows this week', 'who do i have tomorrow', 'what classes are on today'],
    // "My schedule" and "how busy am I" stay the week's; a business that keeps a book and no job schedule is moved here (ask.ts kindFor).
    strong: [
      /\bappointments?\b|\bappts?\b|\bno[ -]?shows?\b|\bcancell?ations?\b/,
      /\bwho(?:s| is| are)? (?:coming in|coming by|booked|booked in|in today|in tomorrow|on (?:the|my) books?)\b|\bwho (?:do|did) (?:i|we) (?:have|see)\b|\bwho (?:am i|are we) seeing\b/,
      /\b(?:clients?|patients?|class|classes|sessions?|visits?|cleanings?|cleans|lessons?|treatments?|consults?|consultations?) (?:(?:do|did) (?:i|we) have |are |is )?(?:booked |scheduled |on |coming in |coming )?(?:for |in )?(?:today|tomorrow|tonight|this (?:week|morning|afternoon|evening|weekend)|next week|on (?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/,
      /\bhow booked\b|\bfully booked\b|\bbooked (?:up|solid|out)\b|\b(?:first|next|last) (?:client|patient|class|session|visit|booking)\b/,
    ],
    words: { ...w('appointment appointments appt appts'), ...w('booked patients sessions classes visits', 0.5) },
    focus: ['client'],
    width: 920,
  },
  {
    kind: 'customer_prices',
    title: 'What you charged them',
    about: 'What one customer was charged: the last time, each line and its price, the times before, or one item for them over time.',
    examples: ['what did i charge the hendersons last time', 'what did maria pay for the ring dish', 'what did i quote tom for brakes', 'how much did i charge fern and fable', 'what does dana usually pay'],
    // "Charge for" and "quote for" are an item's price; with a customer named, understand.ts makes it theirs.
    strong: [
      /\b(?:what|how much) (?:did|do|have|would) (?:i|we) (?:usually |normally |always )?(?:charge|charged|quote|quoted)\b(?! for\b| on\b)/,
      // Someone else paying ("what did Maria pay"): the name may already be taken out of the words.
      /\b(?:what|how much) (?:did|does|do) (?:(?!i\b|we\b|you\b|people\b|customers\b|folks\b|everyone\b)\w+ ){0,4}(?:usually |normally |always )?(?:pay|paid|get charged)\b/,
    ],
    words: { ...w('charge charged quoted'), ...w('usually normally', 0.5) },
    focus: ['client'],
    width: 880,
  },
  {
    kind: 'item_prices',
    title: 'Your prices',
    about: 'What the owner charges for an item over time: the price now, each change and its date, and prices sold side by side (wholesale and retail).',
    examples: ['what do i charge for the fig candle', 'have i raised my taco price', 'when did i last change the price of an oil change', 'how much is a brisket taco', 'show me my prices'],
    strong: [
      /\bprices?\b|\bpricing\b|\bpriced\b/,
      /\b(?:charg(?:e|ed|ing)|quot(?:e|ed|ing)) (?:for|on)\b|\bsell (?:(?:a|an|the|my|our|it|them|\w+) ){0,3}for\b|\bwhat (?:do|does|did|should) (?:i|we) (?:get|ask) for\b/,
      /\bwholesale\b.{0,20}\bretail\b|\bretail\b.{0,20}\bwholesale\b|\bhow long (?:has|have) .{0,40}\bbeen \d/,
    ],
    words: { ...w('price prices pricing priced raise raised lowered'), ...w('charge sell', 0.5) },
    focus: [],
    width: 880,
  },
  {
    kind: 'item_costs',
    title: 'What it costs you',
    about: "What the owner pays for supplies and stock: today's cost from inventory and products, and whether past purchases are on record.",
    examples: ['is propane getting more expensive', 'what did i pay for flour in march', 'what does propane cost me', 'is propane costing me more than in spring', 'what do my supplies cost me'],
    // A job's cost is job_costs (understand.ts vetoes job words here, and these phrases there).
    strong: [
      /\b(?:more|less) expensive\b|\bpricier\b|\bcheaper\b|\bcost(?:s|ing)? (?:me|us) more\b|\bcosting (?:me|us)\b|\b(?:run|runs|running) (?:me|us)\b/,
      /\b(?:what|how much) (?:did|do|have|am|are) (?:i|we) (?:pay|paid|paying|been paying) (?:for|on)\b/,
      // A thing named before "cost": morph's normalizing makes "the job cost" "the cost", which is no item. A hyphenated name ("pour-over kit", "t-shirt") is one thing, and normalizing keeps its hyphen, so \w alone could not step over it.
      /\b(?:what|how much) (?:does|do|did) (?:a |an |the |my |our )?(?!(?:a|an|the|my|our) )(?:[\w-]+ ){1,3}cost\b|\bmy costs? (?:on|for|of)\b|\bunit costs?\b|\bsupplier prices?\b/,
      /\bcosts?\b.{0,25}\b(?:going|gone|went|go|gotten|got) (?:up|down)\b/,
    ],
    words: w('expensive cheaper pricier costing supplier'),
    focus: [],
    width: 820,
  },
  {
    kind: 'replay',
    title: 'Replay your year',
    about: "Reruns the last 12 months of the business's own records with one rule changed (without its worst jobs or slowest items, with deposits or no-show deposits taken up front, with prices raised, or closed on its slowest day) and compares the real months with the replayed ones.",
    examples: ['what if i dropped my worst jobs', 'replay last year without my 5 worst jobs', 'what if i hadnt taken the 3 worst jobs', 'how would my year look without my worst jobs', 'replay my year', 'what if i took 30% deposits', 'what if i raised prices 10%', 'what if i dropped my 3 slowest items', 'what if i took no-show deposits', 'what if i closed on my slowest day'],
    // A "what if" about leaving the worst jobs out, or the word replay. "Which jobs are losing money" has neither: it stays job_costs.
    strong: [
      /\bwhat if\b.{0,40}\b(?:drop|dropped|dropping|skip|skipped|skipping|cut|ditch|ditched|without|never (?:took|taken|take|did)|(?:hadnt|havent|didnt|had not|have not|did not) (?:taken|take|took|done|do)|turned down|passed on)\b/,
      /\b(?:drop|dropped|dropping|skip|skipped|skipping|cut|cutting|ditch|ditched|without|remove|removed|removing)\b.{0,25}\b(?:worst|losing|unprofitable|least profitable|bad)\b.{0,12}\b(?:jobs?|projects?)\b/,
      /\b(?:hadnt|havent|didnt|never|not) (?:taken|take|took|done|do)\b.{0,25}\b(?:worst|losing|unprofitable|bad)\b/,
      /\breplay\b|\bre-?run (?:my |the |last )?(?:year|months?)\b/,
      // Deposits up front: "what if I took 30% deposits", "a deposit up front on every job".
      /\bwhat if\b.{0,40}\bdeposits?\b|\b(?:took|take|taking|asked for|ask for|asking for|required|require|collected|collect) (?:an? |a |the |some )?(?:\d+\s*(?:%|percent) )?deposits?\b|\bdeposits? (?:up ?front|on every job|on all jobs)\b/,
      // A price rise: "what if I raised prices 10%", "what if I charged 15% more".
      /\bwhat if\b.{0,40}\b(?:rais(?:e|ed|ing)|increas(?:e|ed|ing)|bump(?:ed|ing)?|put up) (?:all )?(?:my |our |the )?(?:prices?|rates?)\b(?! (?:of|for|on)\b)|\bwhat if\b.{0,30}\bcharg(?:e|ed|ing)\b.{0,12}(?:%|percent|per ?cent) more\b/,
      // One item's price raised by a percent: "what if I raised the price of haircuts 10%" (a price history has no percent).
      /\bwhat if\b.{0,40}\b(?:rais\w*|increas\w*|bump\w*|put up)\b.{0,40}\b(?:prices?|rates?)\b.{0,40}(?:%|percent|per ?cent)/,
      // Sales rules: no-show deposits, the slowest items, closing on the slowest day.
      /\bwhat if\b.{0,40}\bno[- ]?shows?\b|\bno[- ]?show (?:deposits?|fees?)\b/,
      /\b(?:drop|dropped|dropping|cut|cutting|ditch\w*|remov\w*|without|stop(?:ped)? selling)\b.{0,25}\b(?:slow\w*|worst[- ]sell\w*|least profitable|dead)\b.{0,15}\b(?:items?|products?|dishes|menu items?|services?|sellers?)\b/,
      /\bwhat if\b.{0,40}\b(?:clos\w*|shut\w*|took off|take off)\b.{0,40}\b(?:slow\w*|quiet\w*|dead)\b|\b(?:drop|cut|close|skip)\w*\b.{0,20}\bslow(?:est)? (?:hours?|days?|nights?|shifts?)\b/,
    ],
    words: w('replay'),
    focus: [],
    width: 920,
  },
];

export const ANSWER_BY_KIND: Readonly<Record<AnswerKind, AnswerSpec>> = Object.fromEntries(ANSWERS.map((a) => [a.kind, a])) as Record<AnswerKind, AnswerSpec>;

/** A card's title for what it shows: a business that sells has customers, a contractor clients. */
/** `basis` is an answer's own: a word on most ('sales'), an object on a Time Warp replay (which never changes a title). */
export function answerTitle(kind: AnswerKind, basis?: unknown): string {
  if (kind === 'customers' && basis === 'sales') return 'Customers';
  return ANSWER_BY_KIND[kind].title;
}

/** Questions to offer when Morf could not place one: the answers people reach for most. */
export const STARTERS: readonly { kind: AnswerKind; ask: string }[] = [
  { kind: 'week', ask: 'What does my week look like?' },
  { kind: 'sales', ask: 'How are sales doing?' },
  { kind: 'money_owed', ask: 'Who owes me money?' },
  { kind: 'attention', ask: 'What needs my attention?' },
];
