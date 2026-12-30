/**
 * Plumbline GC: the sample business Morf answers from when the owner turns the sample on. A mid-size commercial general
 * contractor on the Plumbline contract (the same tables the owner's own store has), with a year of pay applications,
 * a full week of inspections, deadlines and crews, receivables at every age, and a few jobs running over.
 *
 * Every date is placed relative to `now`, so "this week" always has work in it. The numbers are invented and the app
 * shows them unlabeled (owner, 2026-11-11); nothing here is ever written into the owner's own store.
 */
import type { LocalStore } from '../../data/local-store';

export const PLUMBLINE = { id: 'plumbline', name: 'Plumbline GC', kind: 'Commercial general contractor' } as const;

export type Cell = string | number | null;
export type Row = Record<string, Cell>;
export type SampleTables = Record<string, Row[]>;

/** Tables in the order they can be filled (parents first). */
export const SAMPLE_TABLE_ORDER = [
  'clients', 'subcontractors', 'projects', 'bids', 'budget_lines', 'subcontracts', 'change_orders', 'rfis', 'submittals',
  'schedule_tasks', 'daily_logs', 'inspections', 'safety_incidents', 'pay_applications', 'punch_items', 'payroll_entries',
  'materials', 'price_items',
] as const;

// ---------------------------------------------------------------------------------------------------------------------
// Small deterministic helpers: the same `now` always gives the same business.

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pad = (n: number) => String(n).padStart(2, '0');
/** A civil date in the Mac's own time zone, as the store's `date` columns hold it. */
export const ymd = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const daysBetween = (a: Date, b: Date) => Math.round((startOfDay(b).getTime() - startOfDay(a).getTime()) / 86_400_000);
const monthEnd = (y: number, m: number) => new Date(y, m + 1, 0);
const isWeekday = (d: Date) => d.getDay() >= 1 && d.getDay() <= 5;
const money = (n: number) => Math.round(n * 100) / 100;

/**
 * The week the business is planned around: this Monday on a weekday, next Monday at the weekend (on a Sunday "my week"
 * means the one starting tomorrow). Answers use the same rule (answers/period.ts).
 */
export function anchorMonday(now: Date): Date {
  const today = startOfDay(now);
  const dow = today.getDay();
  if (dow === 6) return addDays(today, 2);
  if (dow === 0) return addDays(today, 1);
  return addDays(today, -(dow - 1));
}

// ---------------------------------------------------------------------------------------------------------------------
// The firm.

const CLIENTS = [
  { key: 'frontrange', name: 'Front Range Health Partners', contact: 'Priya Raman', phone: '(720) 555-0141' },
  { key: 'cedarvalley', name: 'Cedar Valley School District', contact: 'Mark Ellison', phone: '(303) 555-0187' },
  { key: 'harbor', name: 'Harbor Lofts LLC', contact: 'Jenna Cho', phone: '(720) 555-0112' },
  { key: 'northgate', name: 'Northgate Commons Partners', contact: 'Victor Hale', phone: '(303) 555-0164' },
  { key: 'coppercreek', name: 'City of Copper Creek', contact: 'Alicia Moreno', phone: '(970) 555-0120' },
  { key: 'aspen', name: 'Aspen Dental Group', contact: 'Dr. Sam Lowry', phone: '(720) 555-0193' },
  { key: 'lakeview', name: 'Lakeview Properties', contact: 'Grace Whitman', phone: '(303) 555-0108' },
  { key: 'ironworks', name: 'Ironworks Brewing Co.', contact: 'Dave Kessler', phone: '(720) 555-0176' },
  { key: 'pine', name: 'Pine Street Development', contact: 'Owen Strand', phone: '(303) 555-0135' },
  { key: 'westfield', name: 'Westfield County', contact: 'Hannah Pierce', phone: '(970) 555-0159' },
  { key: 'meridian', name: 'Meridian Hospitality Group', contact: 'Luis Ferreira', phone: '(720) 555-0102' },
  { key: 'silverline', name: 'Silverline Logistics', contact: 'Rachel Tan', phone: '(303) 555-0171' },
  { key: 'brightwater', name: 'Brightwater Senior Living', contact: 'Tom Albright', phone: '(720) 555-0148' },
  { key: 'granitepeak', name: 'Granite Peak Storage', contact: 'Nora Quinn', phone: '(970) 555-0183' },
] as const;
type ClientKey = (typeof CLIENTS)[number]['key'];

interface ProjectDef {
  key: string;
  name: string;
  job: string;
  client: ClientKey;
  address: string;
  value: number;
  cost: number;
  /** Days from today. */
  start: number;
  finish: number;
  status: 'awarded' | 'active' | 'closeout' | 'complete';
  /** Share of the work done today (active and closeout). */
  done: number;
}

const PROJECTS: readonly ProjectDef[] = [
  { key: 'riverside', name: 'Riverside Medical Office', job: 'P-2401', client: 'frontrange', address: '1450 Riverside Pkwy', value: 6_850_000, cost: 6_030_000, start: -270, finish: 120, status: 'active', done: 0.68 },
  { key: 'summit', name: 'Summit Ridge Elementary Addition', job: 'P-2403', client: 'cedarvalley', address: '800 Summit Ridge Rd', value: 4_200_000, cost: 3_760_000, start: -180, finish: 150, status: 'active', done: 0.52 },
  { key: 'harbor', name: 'Harbor Lofts Tenant Fit-Out', job: 'P-2405', client: 'harbor', address: '22 Harbor St, Suite 300', value: 1_480_000, cost: 1_290_000, start: -95, finish: 30, status: 'active', done: 0.81 },
  { key: 'northgate', name: 'Northgate Retail Shell', job: 'P-2406', client: 'northgate', address: '3100 Northgate Blvd', value: 2_950_000, cost: 2_610_000, start: -125, finish: 120, status: 'active', done: 0.44 },
  { key: 'copper', name: 'Copper Creek Fire Station 4', job: 'P-2408', client: 'coppercreek', address: '415 Station Way', value: 5_300_000, cost: 4_700_000, start: -60, finish: 300, status: 'active', done: 0.18 },
  { key: 'aspen', name: 'Aspen Dental Clinic Remodel', job: 'P-2409', client: 'aspen', address: '97 Aspen Grove Ln', value: 640_000, cost: 548_000, start: -42, finish: 21, status: 'active', done: 0.74 },
  { key: 'lakeview', name: 'Lakeview Office Renovation', job: 'P-2402', client: 'lakeview', address: '600 Lakeview Dr', value: 1_920_000, cost: 1_700_000, start: -345, finish: -14, status: 'closeout', done: 1 },
  { key: 'ironworks', name: 'Ironworks Brewery Expansion', job: 'P-2410', client: 'ironworks', address: '1201 Foundry Ave', value: 2_240_000, cost: 1_960_000, start: 21, finish: 240, status: 'awarded', done: 0 },
  { key: 'pine', name: 'Pine Street Parking Structure', job: 'P-2311', client: 'pine', address: '250 Pine St', value: 7_600_000, cost: 6_840_000, start: -600, finish: -150, status: 'complete', done: 1 },
  { key: 'westfield', name: 'Westfield Community Library', job: 'P-2314', client: 'westfield', address: '18 Library Ln', value: 3_100_000, cost: 2_760_000, start: -480, finish: -90, status: 'complete', done: 1 },
];
type ProjectKey = 'riverside' | 'summit' | 'harbor' | 'northgate' | 'copper' | 'aspen' | 'lakeview' | 'ironworks' | 'pine' | 'westfield';

const SUBS = [
  { key: 'apex', name: 'Apex Steel Erectors', trade: 'Structural steel', insured: 12 },
  { key: 'blueridge', name: 'Blue Ridge Mechanical', trade: 'HVAC', insured: 200 },
  { key: 'summitelectric', name: 'Summit Electric', trade: 'Electrical', insured: 90 },
  { key: 'clearwater', name: 'Clearwater Plumbing', trade: 'Plumbing', insured: 45 },
  { key: 'granite', name: 'Granite Concrete Co.', trade: 'Concrete', insured: 150 },
  { key: 'peak', name: 'Peak Drywall & Acoustics', trade: 'Drywall', insured: -5 },
  { key: 'skyline', name: 'Skyline Roofing', trade: 'Roofing', insured: 25 },
  { key: 'frontfire', name: 'Front Range Fire Protection', trade: 'Fire sprinklers', insured: 300 },
  { key: 'prairie', name: 'Prairie Glass & Glazing', trade: 'Glazing', insured: 60 },
  { key: 'ridgeline', name: 'Ridgeline Earthworks', trade: 'Sitework', insured: 120 },
  { key: 'mountain', name: 'Mountain Painting', trade: 'Painting', insured: 18 },
  { key: 'precision', name: 'Precision Millwork', trade: 'Millwork', insured: 240 },
  { key: 'alpine', name: 'Alpine Elevator', trade: 'Elevators', insured: 330 },
  { key: 'cornerstone', name: 'Cornerstone Masonry', trade: 'Masonry', insured: 80 },
  { key: 'evergreen', name: 'Evergreen Landscaping', trade: 'Landscaping', insured: 190 },
  { key: 'keystone', name: 'Keystone Flooring', trade: 'Flooring', insured: 28 },
] as const;
type SubKey = (typeof SUBS)[number]['key'];

const COST_CODES: readonly { code: string; name: string; share: number; phase: number }[] = [
  { code: '01 50 00', name: 'General conditions', share: 0.11, phase: 1 },
  { code: '03 30 00', name: 'Cast-in-place concrete', share: 0.12, phase: 1.6 },
  { code: '05 12 00', name: 'Structural steel', share: 0.13, phase: 1.4 },
  { code: '06 10 00', name: 'Rough carpentry', share: 0.06, phase: 1.15 },
  { code: '08 40 00', name: 'Entrances & storefronts', share: 0.07, phase: 0.8 },
  { code: '09 20 00', name: 'Gypsum board', share: 0.09, phase: 0.85 },
  { code: '09 60 00', name: 'Flooring', share: 0.05, phase: 0.5 },
  { code: '22 00 00', name: 'Plumbing', share: 0.1, phase: 1 },
  { code: '23 00 00', name: 'HVAC', share: 0.14, phase: 0.95 },
  { code: '26 00 00', name: 'Electrical', share: 0.13, phase: 0.95 },
];

/** Where a job is running hot: committed and actual cost against budget, per cost code. */
const COST_DRIFT: Partial<Record<ProjectKey, Record<string, { committed?: number; actual?: number }>>> = {
  harbor: { '09 20 00': { committed: 1.08, actual: 1.22 }, '26 00 00': { committed: 1.06, actual: 1.15 } },
  northgate: { '05 12 00': { committed: 1.11, actual: 1.08 }, '01 50 00': { actual: 1.12 } },
  riverside: { '23 00 00': { actual: 1.06 } },
  lakeview: { '09 60 00': { actual: 1.09 } },
};

// Schedule tasks: [name, start, finish] in days from the anchor Monday, and the share done.
const TASKS: Record<ProjectKey, readonly (readonly [string, number, number, number])[]> = {
  riverside: [
    ['Level 3 drywall hang & tape', -12, 4, 70], ['Level 4 MEP rough-in', -18, 2, 88], ['Curtain wall – north elevation', -25, 18, 45],
    ['Roof membrane & flashing', -6, 5, 55], ['Elevator install', 3, 30, 0], ['Exam room casework', 8, 28, 0],
  ],
  summit: [
    ['Gym steel erection', -20, -2, 100], ['Classroom wing framing', -10, 6, 60], ['Roof deck & insulation', 2, 12, 0],
    ['Masonry veneer – east wall', -4, 15, 25], ['Underground plumbing – new wing', -28, -8, 100],
  ],
  harbor: [
    ['Drywall finish & paint', -14, 3, 80], ['Kitchen millwork install', 1, 6, 0], ['Lighting trim-out', -2, 5, 30],
    ['Flooring – LVT & carpet', 4, 12, 0],
  ],
  northgate: [
    ['Structural steel erection', -30, 6, 58], ['Slab on grade – bays 3–5', -8, -1, 100], ['Storefront framing', 5, 20, 0],
    ['Roof joists & deck', 7, 21, 0],
  ],
  copper: [
    ['Foundations & footings', -30, -5, 100], ['Underground utilities', -15, 3, 75], ['Apparatus bay slab prep', -6, 4, 45],
    ['CMU walls – living quarters', 5, 35, 0],
  ],
  aspen: [
    ['Operatory plumbing rough-in', -12, -3, 100], ['Drywall & ceiling grid', -4, 3, 65], ['Dental equipment rough-in', 2, 6, 0],
    ['Final finishes', 7, 16, 0],
  ],
  lakeview: [['Punch list completion', -10, 4, 70], ['Closeout documents & O&M manuals', -5, 9, 40]],
  ironworks: [['Mobilization', 19, 23, 0], ['Site demo & excavation', 22, 40, 0]],
  pine: [],
  westfield: [],
};

// Inspections: [type, project, day from the anchor Monday, inspector, result when it is in the past].
const INSPECTIONS: readonly (readonly [string, ProjectKey, number, string, 'passed' | 'failed'])[] = [
  ['Slab pre-pour', 'northgate', -35, 'R. Castillo', 'passed'],
  ['Rough plumbing', 'harbor', -50, 'J. Park', 'passed'],
  ['Insulation', 'riverside', -14, 'D. Moss', 'passed'],
  ['Structural steel connections', 'northgate', -3, 'M. Okafor', 'failed'],
  ['Underground plumbing', 'copper', -4, 'J. Park', 'passed'],
  ['Framing – classroom wing (partial)', 'summit', -6, 'D. Moss', 'passed'],
  ['Framing – Level 3', 'riverside', 0, 'D. Moss', 'passed'],
  ['Fire sprinkler rough-in – L4', 'riverside', 1, 'Fire marshal', 'passed'],
  ['Electrical rough-in', 'harbor', 2, 'L. Bauer', 'passed'],
  ['Steel re-inspection', 'northgate', 3, 'M. Okafor', 'passed'],
  ['Foundation & footings', 'copper', 3, 'R. Castillo', 'passed'],
  ['Plumbing top-out', 'aspen', 4, 'J. Park', 'passed'],
  ['Above-ceiling', 'aspen', 8, 'L. Bauer', 'passed'],
  ['Final fire alarm', 'lakeview', 9, 'Fire marshal', 'passed'],
  ['Roof nailing', 'summit', 15, 'D. Moss', 'passed'],
];

// RFIs: [subject, project, due from the anchor Monday, status].
const RFIS: readonly (readonly [string, ProjectKey, number, 'open' | 'answered' | 'closed'])[] = [
  ['Duct conflicts with beam at grid C-4', 'riverside', 1, 'open'],
  ['Nurse call device locations', 'riverside', -3, 'open'],
  ['Gym floor finish – alternate allowed?', 'summit', 3, 'open'],
  ['Storefront mullion depth', 'northgate', 4, 'open'],
  ['Steel connection detail at roof', 'northgate', -6, 'open'],
  ['Kitchen hood exhaust routing', 'harbor', 2, 'open'],
  ['Apparatus bay trench drain locations', 'copper', 9, 'open'],
  ['Exam room door hardware set', 'riverside', -10, 'answered'],
  ['Classroom whiteboard backing', 'summit', -8, 'answered'],
  ['Sterilization room sink size', 'aspen', -9, 'answered'],
  ['Footing step at grid A-7', 'copper', -16, 'answered'],
  ['Ceiling height at corridor 120', 'harbor', -12, 'answered'],
  ['Lobby tile pattern', 'lakeview', -60, 'closed'],
  ['Parking lot striping layout', 'lakeview', -48, 'closed'],
  ['Roof drain size', 'riverside', -70, 'closed'],
  ['Masonry control joint spacing', 'summit', -40, 'closed'],
  ['Embed plate locations', 'northgate', -55, 'closed'],
  ['Generator pad dimensions', 'copper', -30, 'closed'],
  ['Demising wall rating', 'harbor', -65, 'closed'],
  ['X-ray room shielding', 'aspen', -28, 'closed'],
];

// Submittals: [title, spec section, project, due from the anchor Monday, status].
const SUBMITTALS: readonly (readonly [string, string, ProjectKey, number, 'pending' | 'submitted' | 'approved' | 'revise'])[] = [
  ['Curtain wall shop drawings', '08 44 13', 'riverside', 2, 'submitted'],
  ['Casework samples', '12 35 53', 'riverside', 10, 'pending'],
  ['Elevator cab finishes', '14 21 00', 'riverside', 5, 'pending'],
  ['Gym flooring product data', '09 64 66', 'summit', 3, 'pending'],
  ['Storefront system', '08 41 13', 'northgate', -2, 'revise'],
  ['Hollow metal frames', '08 11 13', 'copper', -8, 'revise'],
  ['Apparatus bay doors', '08 36 13', 'copper', 14, 'pending'],
  ['Dental equipment cut sheets', '11 70 00', 'aspen', 1, 'submitted'],
  ['LVT flooring samples', '09 65 19', 'harbor', -5, 'approved'],
  ['Lighting fixtures', '26 51 00', 'harbor', -12, 'approved'],
  ['Roof membrane', '07 54 23', 'summit', -20, 'approved'],
  ['Masonry samples', '04 20 00', 'summit', -15, 'approved'],
  ['Fire alarm devices', '28 31 00', 'lakeview', -60, 'approved'],
  ['Plumbing fixtures', '22 40 00', 'aspen', -18, 'approved'],
];

// Change orders: [title, reason, project, amount, schedule days, status].
const CHANGE_ORDERS: readonly (readonly [string, string, ProjectKey, number, number, 'draft' | 'submitted' | 'approved' | 'rejected'])[] = [
  ['Exam room reconfiguration', 'Owner request', 'riverside', 84_500, 6, 'approved'],
  ['Unforeseen rock excavation', 'Site condition', 'riverside', 126_000, 9, 'approved'],
  ['Added nurse call stations', 'Owner request', 'riverside', 38_200, 2, 'submitted'],
  ['LED gym lighting upgrade', 'Owner request', 'summit', 22_400, 0, 'approved'],
  ['Additional fire separation', 'Code requirement', 'summit', 41_750, 4, 'submitted'],
  ['Kitchen millwork upgrade', 'Tenant request', 'harbor', 56_300, 3, 'approved'],
  ['Electrical service upgrade', 'Tenant request', 'harbor', 31_900, 2, 'submitted'],
  ['Steel delay – expedite fee', 'Supplier delay', 'northgate', 18_600, 0, 'draft'],
  ['Storefront glazing change', 'Design change', 'northgate', 27_350, 5, 'submitted'],
  ['Apparatus bay door upgrade', 'Owner request', 'copper', 64_000, 0, 'draft'],
  ['Sterilization room plumbing', 'Owner request', 'aspen', 12_800, 1, 'approved'],
  ['Lobby finish upgrade', 'Owner request', 'lakeview', 46_900, 5, 'approved'],
  ['Parking lot striping – reduced scope', 'Owner request', 'lakeview', -8_500, 0, 'approved'],
  ['Courtyard pavers', 'Owner request', 'lakeview', 33_000, 7, 'rejected'],
];

// Bids: [title, client, amount, due from today, status, project it became].
const BIDS: readonly (readonly [string, ClientKey, number, number, 'drafting' | 'submitted' | 'won' | 'lost', ProjectKey | null])[] = [
  ['Riverside Medical Office', 'frontrange', 6_850_000, -300, 'won', 'riverside'],
  ['Summit Ridge Elementary Addition', 'cedarvalley', 4_200_000, -210, 'won', 'summit'],
  ['Northgate Retail Shell', 'northgate', 2_950_000, -150, 'won', 'northgate'],
  ['Harbor Lofts Tenant Fit-Out', 'harbor', 1_480_000, -120, 'won', 'harbor'],
  ['Copper Creek Fire Station 4', 'coppercreek', 5_300_000, -95, 'won', 'copper'],
  ['Aspen Dental Clinic Remodel', 'aspen', 640_000, -70, 'won', 'aspen'],
  ['Ironworks Brewery Expansion', 'ironworks', 2_240_000, -60, 'won', 'ironworks'],
  ['Ridgeview Church Addition', 'brightwater', 1_750_000, -330, 'lost', null],
  ['Mesa Verde Apartments Amenity', 'pine', 980_000, -260, 'lost', null],
  ['Redstone Office Park Bldg C', 'lakeview', 6_200_000, -230, 'lost', null],
  ['Granite Peak Self Storage', 'granitepeak', 3_400_000, -190, 'lost', null],
  ['Bluebird Daycare Center', 'westfield', 1_100_000, -160, 'lost', null],
  ['Oakmont HOA Clubhouse', 'pine', 760_000, -130, 'lost', null],
  ['Valley Credit Union Branch', 'northgate', 1_350_000, -85, 'lost', null],
  ['Eastgate Car Wash', 'silverline', 890_000, -40, 'lost', null],
  ['Westfield Library Phase 2', 'westfield', 2_100_000, -20, 'submitted', null],
  ['Silverline Logistics Office', 'silverline', 1_250_000, -12, 'submitted', null],
  ['Brightwater Senior Living Commons', 'brightwater', 4_600_000, -6, 'submitted', null],
  ['Cedar Valley Gym Renovation', 'cedarvalley', 1_600_000, -3, 'submitted', null],
  ['City of Copper Creek Public Works Yard', 'coppercreek', 2_700_000, 18, 'drafting', null],
];
/** Drafting bids due inside the planned week: [title, client, amount, day from the anchor Monday]. */
const BIDS_THIS_WEEK: readonly (readonly [string, ClientKey, number, number])[] = [
  ['Meridian Hotel Lobby Refresh', 'meridian', 1_180_000, 3],
  ['Silverline Warehouse Expansion', 'silverline', 3_900_000, 8],
];

const CREW: readonly (readonly [string, number, ProjectKey])[] = [
  ['Tom Becker', 50, 'riverside'], ['Marco Ruiz', 48, 'summit'], ['Sam Patel', 42, 'copper'], ['Kim Nguyen', 40, 'harbor'],
  ['Ben Kowalski', 38, 'riverside'], ['Rosa Delgado', 37, 'northgate'], ['Luis Ortega', 36, 'summit'], ['Tasha Green', 27, 'aspen'],
  ['Andre Price', 26, 'riverside'], ['Jake Morrison', 25, 'copper'], ['Eli Brooks', 22, 'harbor'], ['Nina Alvarez', 34, 'northgate'],
];

const CREW_SIZE: Partial<Record<ProjectKey, readonly [number, number]>> = {
  riverside: [18, 26], summit: [12, 18], harbor: [8, 12], northgate: [5, 11], copper: [10, 16], aspen: [4, 7], lakeview: [2, 4],
};
const WEATHER = ['Sunny, 54°F', 'Partly cloudy, 49°F', 'Clear, 58°F', 'Overcast, 45°F', 'Windy, 51°F', 'Light rain, 47°F', 'Sunny, 61°F'];

const PUNCH: readonly (readonly [string, string, ProjectKey, number, 'open' | 'completed' | 'verified'])[] = [
  ['Touch up paint at door frame 214', 'Suite 210', 'lakeview', -5, 'open'],
  ['Replace cracked ceiling tile', 'Lobby', 'lakeview', -3, 'open'],
  ['Adjust door closer – stair 2', 'Stair 2', 'lakeview', -1, 'open'],
  ['Install missing outlet cover', '2nd floor corridor', 'lakeview', 1, 'open'],
  ['Caulk at window sill', 'Suite 305', 'lakeview', 2, 'open'],
  ['Re-stripe ADA stall', 'Parking lot', 'lakeview', 3, 'open'],
  ['Clean glass at storefront', 'Lobby', 'lakeview', 4, 'open'],
  ['Mount fire extinguisher cabinet', '3rd floor corridor', 'lakeview', 6, 'open'],
  ['Fix sticking restroom door', '2nd floor restrooms', 'lakeview', 9, 'open'],
  ['Replace damaged base trim', 'Suite 210', 'lakeview', -8, 'completed'],
  ['Seal roof penetration', 'Roof', 'lakeview', -7, 'completed'],
  ['Label electrical panels', 'Electrical room', 'lakeview', -6, 'completed'],
  ['Repair scuffed wall', 'Elevator lobby', 'lakeview', -12, 'verified'],
  ['Replace burnt-out lamp', 'Stair 1', 'lakeview', -11, 'verified'],
  ['Patch drywall at operatory 3', 'Operatory 3', 'aspen', 12, 'open'],
  ['Touch up paint – reception', 'Reception', 'aspen', 12, 'open'],
  ['Adjust cabinet doors', 'Sterilization room', 'aspen', 13, 'open'],
];

const SAFETY: readonly (readonly [string, string, string, ProjectKey, number, 'reported' | 'investigating' | 'closed'])[] = [
  ['Near miss – unsecured ladder', 'Low', 'Extension ladder found untied at the east stair opening. Crew retrained.', 'northgate', -3, 'investigating'],
  ['Minor laceration – drywall cutter', 'Low', 'First aid on site. No lost time.', 'riverside', -9, 'closed'],
  ['Falling debris – no injury', 'Medium', 'Unsecured debris fell from level 2 deck. Area barricaded; toe boards added.', 'summit', -24, 'closed'],
];

const MATERIALS: readonly (readonly [string, string, string, number, number, number])[] = [
  ['2x4x8 SPF studs', 'LUM-248', 'each', 420, 4.12, 300],
  ['5/8" Type X drywall 4x12', 'GYP-58X', 'sheet', 85, 21.4, 120],
  ['Simpson A35 framing clips', 'HDW-A35', 'each', 900, 0.86, 500],
  ['Concrete form ties', 'CON-FT', 'each', 1200, 0.42, 800],
  ['Rebar #4 × 20 ft', 'REB-4-20', 'stick', 140, 11.25, 150],
  ['Silt fence, 100 ft roll', 'SITE-SF', 'roll', 6, 64, 10],
  ['Safety glasses', 'PPE-GL', 'pair', 40, 3.1, 60],
  ['Tie wire, 3.5 lb coil', 'REB-TW', 'coil', 25, 7.8, 20],
];

const PRICE_ITEMS: readonly (readonly [string, string, string, number])[] = [
  ['Drywall hang & finish', 'Finishes', 'sq ft', 3.85],
  ['Metal stud framing', 'Framing', 'sq ft', 6.4],
  ['Slab on grade, 5"', 'Concrete', 'sq ft', 8.9],
  ['LVT flooring installed', 'Finishes', 'sq ft', 7.25],
  ['Acoustic ceiling tile', 'Finishes', 'sq ft', 5.1],
  ['Interior paint, 2 coats', 'Finishes', 'sq ft', 1.65],
  ['Hollow metal door & frame', 'Doors', 'each', 1_480],
  ['Storefront glazing', 'Glazing', 'sq ft', 92],
  ['Site supervision', 'General', 'week', 3_400],
  ['Dumpster haul', 'General', 'each', 625],
];

// ---------------------------------------------------------------------------------------------------------------------

/** Rows for every table, as plain values. Pure: `now` and the tenant decide everything. */
export function plumblineRows(now: Date, tenantId: string): SampleTables {
  const rand = mulberry32(0x9e3779b1);
  const uuid = (): string => {
    const hex = Array.from({ length: 32 }, () => Math.floor(rand() * 16).toString(16)).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  };
  const between = (lo: number, hi: number) => lo + rand() * (hi - lo);
  const today = startOfDay(now);
  const monday = anchorMonday(now);
  const day = (n: number) => ymd(addDays(today, n));
  const weekDay = (n: number) => ymd(addDays(monday, n));
  const org = { organization_id: tenantId };

  const clientId = new Map<string, string>();
  const clients: Row[] = CLIENTS.map((c) => {
    const id = uuid();
    clientId.set(c.key, id);
    const handle = c.contact.toLowerCase().replace(/^dr\. /, '').split(' ')[0];
    return { id, name: c.name, contact_name: c.contact, email_address: `${handle}@${c.key}.example.com`, phone_number: c.phone, ...org };
  });

  const subId = new Map<string, string>();
  const subcontractors: Row[] = SUBS.map((s) => {
    const id = uuid();
    subId.set(s.key, id);
    return { id, company_name: s.name, trade: s.trade, email_address: `office@${s.key}.example.com`, phone_number: `(303) 555-01${pad(10 + SUBS.indexOf(s))}`, insurance_expiry_date: day(s.insured), ...org };
  });

  const projectId = new Map<string, string>();
  const projects: Row[] = PROJECTS.map((p) => {
    const id = uuid();
    projectId.set(p.key, id);
    return {
      id, name: p.name, job_number: p.job, site_address: p.address, contract_value: p.value, estimated_cost: p.cost,
      start_date: day(p.start), finish_date: day(p.finish), client_id: clientId.get(p.client)!, status: p.status, currency: 'USD', ...org,
    };
  });
  const pid = (key: ProjectKey) => projectId.get(key)!;
  const def = (key: ProjectKey) => PROJECTS.find((p) => p.key === key)!;

  const bids: Row[] = [
    ...BIDS.map(([title, client, amount, due, status, project]) => ({
      id: uuid(), title, bid_amount: amount, estimated_cost: money(amount * between(0.86, 0.9)), due_date: day(due),
      scope_summary: project ? `Became ${def(project).job}.` : null, client_id: clientId.get(client)!, project_id: project ? pid(project) : null,
      status, currency: 'USD', ...org,
    })),
    ...BIDS_THIS_WEEK.map(([title, client, amount, due]) => ({
      id: uuid(), title, bid_amount: amount, estimated_cost: money(amount * 0.88), due_date: weekDay(due),
      scope_summary: 'Takeoff and sub quotes in progress.', client_id: clientId.get(client)!, project_id: null,
      status: 'drafting', currency: 'USD', ...org,
    })),
  ];

  // Cost: per cost code, what was budgeted, bought out and spent so far.
  const budget_lines: Row[] = [];
  for (const p of PROJECTS) {
    if (p.status === 'awarded') {
      for (const c of COST_CODES) budget_lines.push({ id: uuid(), cost_code: c.code, description: c.name, budget_amount: money(p.cost * c.share), committed_cost: 0, actual_cost: 0, project_id: pid(p.key as ProjectKey), currency: 'USD', ...org });
      continue;
    }
    const drift = COST_DRIFT[p.key as ProjectKey] ?? {};
    for (const c of COST_CODES) {
      const budget = money(p.cost * c.share);
      const progress = p.status === 'active' ? Math.min(1, p.done * c.phase) : 1;
      const d = drift[c.code] ?? {};
      const committed = money(budget * (d.committed ?? between(0.93, 1.0)));
      const actual = money(budget * progress * (d.actual ?? between(0.95, 1.02)));
      budget_lines.push({ id: uuid(), cost_code: c.code, description: c.name, budget_amount: budget, committed_cost: committed, actual_cost: actual, project_id: pid(p.key as ProjectKey), currency: 'USD', ...org });
    }
  }

  const TRADE_FOR: Record<string, SubKey[]> = {
    riverside: ['granite', 'apex', 'blueridge', 'summitelectric', 'clearwater', 'peak', 'prairie', 'alpine', 'frontfire'],
    summit: ['granite', 'apex', 'cornerstone', 'skyline', 'summitelectric', 'blueridge'],
    harbor: ['peak', 'precision', 'summitelectric', 'keystone', 'mountain'],
    northgate: ['ridgeline', 'granite', 'apex', 'prairie'],
    copper: ['ridgeline', 'granite', 'cornerstone', 'clearwater'],
    aspen: ['clearwater', 'peak', 'mountain'],
    lakeview: ['peak', 'keystone', 'mountain', 'evergreen'],
    ironworks: ['ridgeline', 'granite'],
  };
  const subcontracts: Row[] = [];
  for (const [key, subs] of Object.entries(TRADE_FOR)) {
    const p = def(key as ProjectKey);
    subs.forEach((s, i) => {
      const status = p.status === 'awarded' ? 'draft' : key === 'copper' && i >= 2 ? 'issued' : 'executed';
      const sub = SUBS.find((x) => x.key === s)!;
      subcontracts.push({ id: uuid(), scope: `${sub.trade} – ${p.name}`, amount: money(p.cost * between(0.05, 0.12)), project_id: pid(key as ProjectKey), subcontractor_id: subId.get(s)!, status, currency: 'USD', ...org });
    });
  }

  const change_orders: Row[] = CHANGE_ORDERS.map(([title, reason, project, amount, days, status]) => ({
    id: uuid(), title, reason, amount, schedule_days: days, project_id: pid(project), status, currency: 'USD', ...org,
  }));

  const rfis: Row[] = RFIS.map(([subject, project, due, status]) => ({
    id: uuid(), subject, question: `${subject}? Please confirm the design intent.`, answer: status === 'open' ? null : 'Proceed per the attached sketch.',
    due_date: weekDay(due), project_id: pid(project), status, ...org,
  }));

  const submittals: Row[] = SUBMITTALS.map(([title, spec, project, due, status]) => ({
    id: uuid(), title, spec_section: spec, due_date: weekDay(due), project_id: pid(project), status, ...org,
  }));

  const schedule_tasks: Row[] = [];
  for (const [key, tasks] of Object.entries(TASKS)) {
    for (const [name, start, finish, done] of tasks) {
      schedule_tasks.push({ id: uuid(), name, start_date: weekDay(start), finish_date: weekDay(finish), percent_complete: done, project_id: pid(key as ProjectKey), ...org });
    }
  }

  // Daily logs: every weekday of the last three weeks up to today, on each job with a crew.
  const daily_logs: Row[] = [];
  for (let back = 21; back >= 0; back--) {
    const date = addDays(today, -back);
    if (!isWeekday(date)) continue;
    for (const [key, size] of Object.entries(CREW_SIZE) as [ProjectKey, readonly [number, number]][]) {
      const p = def(key);
      if (daysBetween(addDays(today, p.start), date) < 0) continue;
      const fromMonday = daysBetween(monday, date);
      const working = TASKS[key].filter(([, s, f]) => s <= fromMonday && fromMonday <= f).map(([n]) => n);
      daily_logs.push({
        id: uuid(), log_date: ymd(date), weather: WEATHER[(back + key.length) % WEATHER.length]!, crew_count: Math.round(between(size[0], size[1])),
        summary_of_work: working.length ? working.slice(0, 2).join('; ') : 'Cleanup and site maintenance', project_id: pid(key), ...org,
      });
    }
  }

  const inspections: Row[] = INSPECTIONS.map(([type, project, at, inspector, result]) => {
    const date = addDays(monday, at);
    return { id: uuid(), type, inspector_name: inspector, inspection_date: ymd(date), project_id: pid(project), status: date < today ? result : 'scheduled', ...org };
  });

  const safety_incidents: Row[] = SAFETY.map(([title, severity, description, project, at, status]) => ({
    id: uuid(), title, severity, description, incident_date: day(at), project_id: pid(project), status, ...org,
  }));

  // Pay applications: one per job per month, billed on progress; retainage 10% to half way, then 5%, released at the end.
  const pay_applications: Row[] = [];
  // Unpaid months back per job: Northgate is a slow payer, Riverside has one pay app in dispute.
  const unpaidAges: Partial<Record<ProjectKey, number[]>> = { northgate: [1, 2, 3], harbor: [3], copper: [1, 2], riverside: [4] };
  for (const p of PROJECTS) {
    if (p.status === 'awarded') continue;
    const start = addDays(today, p.start);
    const finish = addDays(today, p.finish);
    const progressAt = (date: Date): number => {
      if (date <= start) return 0;
      if (p.status === 'active') {
        const x = Math.min(1, daysBetween(start, date) / Math.max(1, daysBetween(start, today)));
        return p.done * x;
      }
      const x = Math.min(1, daysBetween(start, date) / Math.max(1, daysBetween(start, finish)));
      return x * x * (3 - 2 * x);
    };
    let billed = 0;
    let held = 0;
    let n = 0;
    // From the job's first month, so billing builds up instead of landing in one lump.
    for (let m = -24; m <= 0; m++) {
      const end = monthEnd(today.getFullYear(), today.getMonth() + m);
      if (end < start) continue;
      const lastMonthOfJob = p.status !== 'active' && end >= finish;
      const cumulative = p.value * progressAt(end);
      const work = money(cumulative - billed);
      if (work < 1_000 && !lastMonthOfJob) continue;
      if (billed >= p.value - 1) break;
      n += 1;
      const rate = billed < p.value / 2 ? 0.1 : 0.05;
      let retainage = money(work * rate);
      if (lastMonthOfJob) retainage = money(-held);
      billed += work;
      held += retainage;
      const age = daysBetween(end, today);
      const monthsBack = -m;
      let status: string;
      if (age < 0) status = 'draft';
      else if (unpaidAges[p.key as ProjectKey]?.includes(monthsBack)) status = monthsBack === 1 && age < 15 ? 'submitted' : 'approved';
      else if (monthsBack <= 1) status = age < 12 ? 'submitted' : 'approved';
      else status = 'paid';
      pay_applications.push({
        id: uuid(), period_end_date: ymd(end), application_number: `${p.job}-${pad(n)}`, work_completed_amount: work,
        stored_materials_amount: p.status === 'active' && rand() < 0.3 ? money(work * 0.04) : 0, retainage_amount: retainage,
        amount_due: money(work - retainage), project_id: pid(p.key as ProjectKey), status, currency: 'USD', ...org,
      });
      if (lastMonthOfJob) break;
    }
  }

  const punch_items: Row[] = PUNCH.map(([description, location, project, due, status]) => ({
    id: uuid(), description, location, due_date: weekDay(due), project_id: pid(project), status, ...org,
  }));

  // Payroll: the self-performed crew, weekly to Friday. Paid, then last week approved, this week pending.
  const payroll_entries: Row[] = [];
  const thisFriday = addDays(monday, 4);
  for (let w = 7; w >= 0; w--) {
    const end = addDays(thisFriday, -7 * w);
    for (const [name, rate, project] of CREW) {
      const hours = Math.round(between(34, 49) * 2) / 2;
      const gross = hours <= 40 ? hours * rate : 40 * rate + (hours - 40) * rate * 1.5;
      const status = end >= today ? 'pending' : w === 1 ? 'approved' : 'paid';
      payroll_entries.push({ id: uuid(), worker_name: name, period_end_date: ymd(end), hours, hourly_rate: rate, gross_pay: money(gross), status, project_id: pid(project), currency: 'USD', ...org });
    }
  }

  const materials: Row[] = MATERIALS.map(([name, sku, unit, qty, cost, reorder]) => ({ id: uuid(), name, sku, unit, quantity_on_hand: qty, unit_cost: cost, reorder_point: reorder, currency: 'USD', ...org }));
  const price_items: Row[] = PRICE_ITEMS.map(([name, category, unit, price]) => ({ id: uuid(), name, category, unit, unit_price: price, currency: 'USD', ...org }));

  return {
    clients, subcontractors, projects, bids, budget_lines, subcontracts, change_orders, rfis, submittals, schedule_tasks,
    daily_logs, inspections, safety_incidents, pay_applications, punch_items, payroll_entries, materials, price_items,
  };
}

/** Rows into a table, `chunk` to a statement (the sample shops have thousands of sales lines). */
export async function insertRows(store: Pick<LocalStore, 'query'>, table: string, rows: Row[], chunk = 80): Promise<void> {
  if (!rows.length) return;
  const cols = Object.keys(rows[0]!);
  for (let i = 0; i < rows.length; i += chunk) {
    const part = rows.slice(i, i + chunk);
    const params: Cell[] = [];
    const values = part.map((row) => `(${cols.map((c) => { params.push(row[c] ?? null); return `$${params.length}`; }).join(', ')})`);
    await store.query(`INSERT INTO "public"."${table}" (${cols.map((c) => `"${c}"`).join(', ')}) VALUES ${values.join(', ')}`, params);
  }
}

/** Fills an empty store with Plumbline GC. Refuses a store that already has projects: the sample never mixes with real work. */
export async function seedPlumbline(store: Pick<LocalStore, 'query' | 'tenantId'>, now: Date = new Date()): Promise<void> {
  const existing = await store.query<{ n: number }>(`SELECT count(*)::int AS n FROM "public"."projects"`);
  if ((existing[0]?.n ?? 0) > 0) throw new Error('seedPlumbline: this store already has projects; the sample only fills an empty store');
  const tables = plumblineRows(now, store.tenantId);
  for (const table of SAMPLE_TABLE_ORDER) await insertRows(store, table, tables[table] ?? []);
}
