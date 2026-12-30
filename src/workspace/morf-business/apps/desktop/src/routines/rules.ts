/** What each maker's acts mean to a routine: what ends the work, what is only looking, what reaches other people. */
import type { Act, RoutineInput, RoutineTool, ToolRules } from './routines';

const named = (kind: string, steps: readonly Act[]) => steps.some((s) => s.kind === kind);
const valueOf = (steps: readonly Act[], kind: string, key: string): string | null => {
  const v = steps.find((s) => s.kind === kind)?.[key];
  return typeof v === 'string' ? v : null;
};
const slot = (inputs: readonly RoutineInput[], id: string, fallback: string) => (inputs.some((i) => i.id === id) ? `{${id}}` : fallback);

export const INVOICE_RULES: ToolRules = {
  finishes: ['issue', 'email', 'text', 'pdf'],
  ignore: ['new', 'open'],
  asksFirst: ['email', 'text'],
  name: (steps, inputs) => [
    `Invoice ${slot(inputs, 'customer', 'a customer')}`,
    valueOf(steps, 'style', 'style'),
    named('email', steps) ? 'email it' : named('text', steps) ? 'text it' : named('pdf', steps) ? 'PDF' : named('issue', steps) ? 'issue' : null,
  ].filter(Boolean).join(' · '),
};

export const SCHEDULE_RULES: ToolRules = {
  finishes: ['post', 'pdf', 'calendar', 'keep'],
  ignore: ['week', 'open', 'discard'],
  asksFirst: ['post'],
  name: (steps) => [
    'Week schedule',
    named('copy', steps) ? 'copy last week' : null,
    named('post', steps) ? 'post to staff' : named('pdf', steps) ? 'PDF' : named('calendar', steps) ? 'calendar' : null,
  ].filter(Boolean).join(' · '),
};

export const PAYROLL_RULES: ToolRules = {
  finishes: ['approve', 'paid', 'stubs', 'csv', 'pdf'],
  ignore: ['open', 'period'],
  asksFirst: [],
  name: (steps) => [
    'Pay run',
    named('approve', steps) ? 'approve' : null,
    named('stubs', steps) ? 'pay stubs' : named('csv', steps) ? 'CSV' : named('pdf', steps) ? 'PDF' : null,
    named('paid', steps) ? 'mark paid' : null,
  ].filter(Boolean).join(' · '),
};

export const RULES: Readonly<Record<RoutineTool, ToolRules>> = { invoice: INVOICE_RULES, schedule: SCHEDULE_RULES, payroll: PAYROLL_RULES };
