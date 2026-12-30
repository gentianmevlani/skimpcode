/**
 * Projects and milestones (owner, 2026-11-11: "Keep project progress, milestone status, invoicing, and payment state
 * distinct"). A milestone's status is work (planned, in progress, done); whether it is billed is whether an invoice links
 * to it; whether it is paid is that invoice's own state. None implies another: a done milestone is not billed, a billed
 * one is not paid.
 */
import { stateOf, type Invoice } from '../invoices/model';
import { findById, newRecordId, replaceById, type BusinessRecords, type Milestone, type MilestoneStatus, type Project, type ProjectStatus } from './records';
import type { Result } from './scheduling';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function addProject(rec: BusinessRecords, input: { customerId: string; name: string; start?: string | null; due?: string | null; lead?: string | null }, now: Date = new Date()): Result<{ records: BusinessRecords; project: Project }> {
  if (!findById(rec.customers, input.customerId)) return { ok: false, say: 'That client is not on the list.' };
  const name = input.name.trim();
  if (!name) return { ok: false, say: 'The project needs a name.' };
  if (rec.projects.some((p) => p.customerId === input.customerId && p.name.toLowerCase() === name.toLowerCase())) return { ok: false, say: `There is already a project called ${name} for that client.` };
  for (const d of [input.start, input.due]) if (d && !DAY.test(d)) return { ok: false, say: 'Dates are written as YYYY-MM-DD.' };
  if (input.start && input.due && input.due < input.start) return { ok: false, say: 'It is due before it starts.' };
  const project: Project = { id: newRecordId('pr', now), customerId: input.customerId, name, status: 'active', start: input.start ?? null, due: input.due ?? null, billing: 'milestones', lead: input.lead ?? null };
  return { ok: true, value: { records: { ...rec, projects: [...rec.projects, project] }, project } };
}

const PROJECT_MOVES: Readonly<Record<ProjectStatus, readonly ProjectStatus[]>> = {
  active: ['on-hold', 'completed', 'cancelled'],
  'on-hold': ['active', 'cancelled'],
  completed: ['active'],
  cancelled: [],
};
export function setProjectStatus(rec: BusinessRecords, id: string, status: ProjectStatus): Result<{ records: BusinessRecords; project: Project }> {
  const p = findById(rec.projects, id);
  if (!p) return { ok: false, say: 'That project is not on the list.' };
  if (!PROJECT_MOVES[p.status].includes(status)) return { ok: false, say: `A ${p.status} project can't become ${status}.` };
  const next = { ...p, status };
  return { ok: true, value: { records: { ...rec, projects: replaceById(rec.projects, next) }, project: next } };
}

export function addMilestone(rec: BusinessRecords, input: { projectId: string; name: string; due?: string | null; amount?: number | null; assignee?: string | null }, now: Date = new Date()): Result<{ records: BusinessRecords; milestone: Milestone }> {
  const project = findById(rec.projects, input.projectId);
  if (!project) return { ok: false, say: 'That project is not on the list.' };
  if (project.status === 'cancelled') return { ok: false, say: 'That project was cancelled.' };
  const name = input.name.trim();
  if (!name) return { ok: false, say: 'The milestone needs a name.' };
  if (input.due && !DAY.test(input.due)) return { ok: false, say: 'Dates are written as YYYY-MM-DD.' };
  if (input.amount !== undefined && input.amount !== null && (!Number.isInteger(input.amount) || input.amount < 0)) return { ok: false, say: 'The amount has to be a whole number of cents, zero or more.' };
  const milestone: Milestone = { id: newRecordId('ms', now), projectId: project.id, name, due: input.due ?? null, status: 'planned', amount: input.amount ?? null, assignee: input.assignee ?? null, invoiceId: null };
  return { ok: true, value: { records: { ...rec, milestones: [...rec.milestones, milestone] }, milestone } };
}

const MILESTONE_MOVES: Readonly<Record<MilestoneStatus, readonly MilestoneStatus[]>> = {
  planned: ['in-progress', 'done'],
  'in-progress': ['planned', 'done'],
  done: ['in-progress'],
};
export function setMilestoneStatus(rec: BusinessRecords, id: string, status: MilestoneStatus): Result<{ records: BusinessRecords; milestone: Milestone }> {
  const m = findById(rec.milestones, id);
  if (!m) return { ok: false, say: 'That milestone is not on the list.' };
  if (!MILESTONE_MOVES[m.status].includes(status)) return { ok: false, say: `A ${m.status} milestone can't become ${status}.` };
  const next = { ...m, status };
  return { ok: true, value: { records: { ...rec, milestones: replaceById(rec.milestones, next) }, milestone: next } };
}

/** Links an invoice to the milestone it bills. A milestone is billed once: a second invoice is refused while the first stands. */
export function linkInvoice(rec: BusinessRecords, milestoneId: string, invoiceId: string, ledger: readonly Invoice[]): Result<{ records: BusinessRecords; milestone: Milestone }> {
  const m = findById(rec.milestones, milestoneId);
  if (!m) return { ok: false, say: 'That milestone is not on the list.' };
  const current = m.invoiceId ? ledger.find((i) => i.id === m.invoiceId) : undefined;
  if (current && current.status !== 'void') return { ok: false, say: `It is already billed on ${current.number}.` };
  const next = { ...m, invoiceId };
  return { ok: true, value: { records: { ...rec, milestones: replaceById(rec.milestones, next) }, milestone: next } };
}

/** How a milestone stands with money, from its invoice alone: never from its progress. */
export type Billed = 'not billed' | 'draft' | 'issued' | 'part paid' | 'paid';
export function billedState(m: Milestone, ledger: readonly Invoice[]): Billed {
  const inv = m.invoiceId ? ledger.find((i) => i.id === m.invoiceId) : undefined;
  if (!inv || inv.status === 'void') return 'not billed';
  return stateOf(inv) as Billed;
}

/** Milestones past their due date and not done, as of a civil day. */
export const behind = (rec: BusinessRecords, day: string): Milestone[] =>
  rec.milestones.filter((m) => m.status !== 'done' && m.due !== null && m.due < day && findById(rec.projects, m.projectId)?.status === 'active');
