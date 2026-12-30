/** Intake prompts only. Prices, scope, acceptance and completed work always come from actual records. */
export const JOB_TRADES = {
  plumbing: { label: 'Plumbing', prompt: 'Fixture or system, reported problem, requested work and access details.' },
  hvac: { label: 'HVAC', prompt: 'Heating or cooling system, reported problem, model if known and access details.' },
  electrical: { label: 'Electrical', prompt: 'Circuit or equipment, reported problem, requested work and site access.' },
  'general-contracting': { label: 'General contracting', prompt: 'Site, agreed scope, requested milestones and access details.' },
} as const;
export type JobTrade = keyof typeof JOB_TRADES;
export interface JobInquiryDetails { trade: JobTrade; site: string; requestSummary: string; contactInstructions: string }
