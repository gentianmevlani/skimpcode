import { extrasHash } from './extras-hash';

export { extrasHash };

export const DEFAULT_EXTRAS_RULES = `# Shared customer-work policy: Extras draft preparation and Jobs scheduling/invoice preparation.
domain ExtrasRules {
  version: "1.0.0"
  description: "Invoice draft eligibility for extra work. Customer acceptance applies to the exact accepted work and amount."

  entity DraftEligibility {
    customer_acceptance_required: Boolean [default: true]
    commercial_po_required: Boolean [default: false]
    scheduling_deposit_percent: Int [default: 0]
    excluded_statuses: String [default: "rejected"]
  }
}
`;

export interface ExtrasRules {
  readonly customerAcceptanceRequired: boolean;
  readonly commercialPoRequired: boolean;
  readonly schedulingDepositPercent: number;
  readonly excludedStatuses: readonly string[];
}

interface Token {
  readonly kind: 'ident' | 'string' | 'number' | 'bool' | 'punct';
  readonly value: string;
  readonly isFloat: boolean;
  readonly start: number;
  readonly end: number;
}

interface ParsedField {
  readonly name: string;
  readonly optional: boolean;
  readonly typeName: string;
  readonly annCount: number;
  readonly annName: string;
  readonly litKind: 'bool' | 'string' | 'number' | 'other';
  readonly boolValue?: boolean;
  readonly strValue?: string;
  readonly numValue?: number;
  readonly isFloat?: boolean;
  readonly litStart: number;
  readonly litEnd: number;
}

interface ParsedPolicy {
  readonly entityCount: number;
  readonly entityName: string;
  readonly entityStart: number;
  readonly entityEnd: number;
  readonly hasExtraEntityMembers: boolean;
  readonly hasExtraDecls: boolean;
  readonly fields: readonly ParsedField[];
}

function tokenizePolicy(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i]!;
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') { i++; continue; }
    if (ch === '#') { while (i < n && source[i] !== '\n') i++; continue; }
    if (ch === '/' && source[i + 1] === '/') { while (i < n && source[i] !== '\n') i++; continue; }
    if (ch === '/' && source[i + 1] === '*') {
      const close = source.indexOf('*/', i + 2);
      if (close < 0) throw new Error('Extras rules could not be parsed.');
      i = close + 2;
      continue;
    }
    if (ch === '"') {
      const start = i++;
      let out = '';
      while (i < n && source[i] !== '"') {
        if (source[i] === '\\' && i + 1 < n) {
          const esc = source[++i]!;
          out += esc === 'n' ? '\n' : esc === 'r' ? '\r' : esc === 't' ? '\t' : esc;
          i++;
        } else {
          out += source[i++];
        }
      }
      if (i >= n) throw new Error('Extras rules could not be parsed.');
      tokens.push({ kind: 'string', value: out, isFloat: false, start, end: ++i });
      continue;
    }
    if ('{}[]:?'.includes(ch)) {
      tokens.push({ kind: 'punct', value: ch, isFloat: false, start: i, end: i + 1 });
      i++;
      continue;
    }
    if ((ch >= '0' && ch <= '9') || (ch === '-' && i + 1 < n && source[i + 1]! >= '0' && source[i + 1]! <= '9')) {
      const start = i;
      if (source[i] === '-') i++;
      while (i < n && source[i]! >= '0' && source[i]! <= '9') i++;
      let isFloat = false;
      if (source[i] === '.' && i + 1 < n && source[i + 1]! >= '0' && source[i + 1]! <= '9') {
        isFloat = true;
        i++;
        while (i < n && source[i]! >= '0' && source[i]! <= '9') i++;
      }
      tokens.push({ kind: 'number', value: source.slice(start, i), isFloat, start, end: i });
      continue;
    }
    if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_') {
      const start = i++;
      while (i < n && /[A-Za-z0-9_]/.test(source[i]!)) i++;
      const value = source.slice(start, i);
      tokens.push({ kind: value === 'true' || value === 'false' ? 'bool' : 'ident', value, isFloat: false, start, end: i });
      continue;
    }
    throw new Error('Extras rules could not be parsed.');
  }
  return tokens;
}

/** Closed recursive-descent parser for `domain ExtrasRules` (zero Node or ISL-compiler dependencies). */
function parseClosedPolicy(source: string): ParsedPolicy {
  const tokens = tokenizePolicy(source);
  let pos = 0;
  const peek = (offset = 0) => tokens[pos + offset];
  const next = () => {
    const t = tokens[pos++];
    if (!t) throw new Error('Extras rules could not be parsed.');
    return t;
  };
  const expectPunct = (ch: string) => {
    const t = next();
    if (t.kind !== 'punct' || t.value !== ch) throw new Error('Extras rules could not be parsed.');
    return t;
  };
  const domainKw = next();
  if (domainKw.kind !== 'ident' || domainKw.value !== 'domain') throw new Error('Extras rules could not be parsed.');
  const domainName = next();
  if (domainName.kind !== 'ident' || domainName.value !== 'ExtrasRules') throw new Error('Extras rules could not be parsed.');
  expectPunct('{');

  let entities = 0;
  let hasExtraDecls = false;
  let entityName = '';
  let entityStart = 0;
  let entityEnd = 0;
  let hasExtraEntityMembers = false;
  const fields: ParsedField[] = [];

  while (pos < tokens.length && !(peek()?.kind === 'punct' && peek()?.value === '}')) {
    const head = next();
    if (head.kind !== 'ident') throw new Error('Extras rules could not be parsed.');
    if ((head.value === 'version' || head.value === 'description') && peek()?.kind === 'punct' && peek()?.value === ':') {
      next();
      const val = next();
      if (val.kind !== 'string') throw new Error('Extras rules could not be parsed.');
      continue;
    }
    if (head.value !== 'entity') { hasExtraDecls = true; break; }
    entities++;
    if (entities > 1) break;
    const eName = next();
    if (eName.kind !== 'ident') throw new Error('Extras rules could not be parsed.');
    entityName = eName.value;
    if (peek()?.kind === 'punct' && peek()?.value === '[') { hasExtraEntityMembers = true; break; }
    entityStart = expectPunct('{').start;
    while (pos < tokens.length && !(peek()?.kind === 'punct' && peek()?.value === '}')) {
      const fTok = next();
      if (fTok.kind !== 'ident') throw new Error('Extras rules could not be parsed.');
      if (['invariants', 'lifecycle', 'permissions'].includes(fTok.value) && peek()?.kind === 'punct' && peek()?.value === '{') {
        hasExtraEntityMembers = true;
        break;
      }
      expectPunct(':');
      const typeTok = next();
      const optional = peek()?.kind === 'punct' && peek()?.value === '?';
      if (optional) next();
      if (typeTok.kind !== 'ident') throw new Error('Extras rules could not be parsed.');
      let annCount = 0;
      let annName = '';
      let litKind: ParsedField['litKind'] = 'other';
      let boolValue: boolean | undefined;
      let strValue: string | undefined;
      let numValue: number | undefined;
      let isFloat: boolean | undefined;
      let litStart = 0;
      let litEnd = 0;
      if (peek()?.kind === 'punct' && peek()?.value === '[') {
        next();
        const aTok = next();
        if (aTok.kind !== 'ident') throw new Error('Extras rules could not be parsed.');
        annCount = 1;
        annName = aTok.value;
        expectPunct(':');
        const lit = next();
        litStart = lit.start;
        litEnd = lit.end;
        if (lit.kind === 'bool') { litKind = 'bool'; boolValue = lit.value === 'true'; }
        else if (lit.kind === 'string') { litKind = 'string'; strValue = lit.value; }
        else if (lit.kind === 'number') { litKind = 'number'; numValue = Number(lit.value); isFloat = lit.isFloat; }
        if (peek()?.kind === 'punct' && peek()?.value === ',') hasExtraEntityMembers = true;
        expectPunct(']');
        if (peek()?.kind === 'punct' && peek()?.value === '[') annCount = 2;
      }
      fields.push({ name: fTok.value, optional, typeName: typeTok.value, annCount, annName, litKind, boolValue, strValue, numValue, isFloat, litStart, litEnd });
    }
    if (hasExtraEntityMembers) break;
    entityEnd = expectPunct('}').end;
  }
  if (!hasExtraDecls && !hasExtraEntityMembers && entities === 1) {
    expectPunct('}');
    if (pos !== tokens.length) throw new Error('Extras rules could not be parsed.');
  }
  return { entityCount: entities, entityName, entityStart, entityEnd, hasExtraEntityMembers, hasExtraDecls, fields };
}

/** Closed, executable subset: unsupported ISL is refused, never silently ignored. */
export function parseExtrasRules(source: string): ExtrasRules {
  if (source.length > 8000) throw new Error('Extras rules are too large.');
  const policy = parseClosedPolicy(source);
  if (policy.hasExtraDecls) throw new Error('Extras rules contain unsupported declarations.');
  if (policy.entityCount !== 1 || policy.entityName !== 'DraftEligibility' || policy.hasExtraEntityMembers) {
    throw new Error('Extras rules need one plain DraftEligibility entity.');
  }
  const expected = new Map([['customer_acceptance_required', 'Boolean'], ['commercial_po_required', 'Boolean'], ['excluded_statuses', 'String'], ['scheduling_deposit_percent', 'Int']]);
  const values = new Map<string, string | boolean | number>();
  for (const field of policy.fields) {
    if (!expected.has(field.name) || values.has(field.name) || field.optional || field.typeName !== expected.get(field.name)
      || field.annCount !== 1 || field.annName !== 'default' || field.litKind === 'other') {
      throw new Error('Extras rules contain unsupported fields.');
    }
    if (field.name === 'scheduling_deposit_percent' && field.litKind === 'number' && field.isFloat) {
      throw new Error('Scheduling deposit percent must be a whole number from 0 to 100.');
    }
    if (field.litKind === 'bool') values.set(field.name, field.boolValue!);
    else if (field.litKind === 'string') values.set(field.name, field.strValue!);
    else if (field.litKind === 'number') values.set(field.name, field.numValue!);
  }
  if (typeof values.get('customer_acceptance_required') !== 'boolean' || typeof values.get('commercial_po_required') !== 'boolean' || typeof values.get('excluded_statuses') !== 'string') {
    throw new Error('Extras rules are incomplete.');
  }
  const schedulingDepositPercent = values.get('scheduling_deposit_percent') ?? 0;
  if (typeof schedulingDepositPercent !== 'number' || !Number.isInteger(schedulingDepositPercent) || schedulingDepositPercent < 0 || schedulingDepositPercent > 100) {
    throw new Error('Scheduling deposit percent must be a whole number from 0 to 100.');
  }
  const excludedStatuses = String(values.get('excluded_statuses')).split(',').map((value) => value.trim()).filter(Boolean);
  if (!excludedStatuses.length || excludedStatuses.some((value) => !/^[a-z_]{1,40}$/.test(value))) {
    throw new Error('Extras excluded statuses are invalid.');
  }
  return {
    customerAcceptanceRequired: values.get('customer_acceptance_required') as boolean,
    commercialPoRequired: values.get('commercial_po_required') as boolean,
    schedulingDepositPercent,
    excludedStatuses,
  };
}

/** Independent minimum acceptance checks, also run before any version is activated. */
export function verifyExtrasRules(source: string): ExtrasRules {
  const rules = parseExtrasRules(source);
  if (!rules.customerAcceptanceRequired || !rules.excludedStatuses.includes('rejected')) {
    throw new Error('Rules failed checks: customer acceptance and rejected-work exclusion must remain required.');
  }
  return rules;
}

export function withCommercialPo(source: string, required: boolean): string {
  verifyExtrasRules(source);
  if (typeof required !== 'boolean') throw new Error('Choose whether commercial jobs require a purchase order.');
  const next = setRuleDefault(source, 'commercial_po_required', required);
  if (verifyExtrasRules(next).commercialPoRequired !== required) throw new Error('The purchase-order rule could not be changed safely.');
  return next;
}

export function withSchedulingDeposit(source: string, percent: number): string {
  verifyExtrasRules(source);
  if (!Number.isInteger(percent) || percent < 0 || percent > 100) throw new Error('Scheduling deposit percent must be a whole number from 0 to 100.');
  const next = setRuleDefault(source, 'scheduling_deposit_percent', percent);
  if (verifyExtrasRules(next).schedulingDepositPercent !== percent) throw new Error('The scheduling deposit rule could not be changed safely.');
  return next;
}

/** Edit the parsed literal, not a matching comment or description. Preserve all other source bytes. */
function setRuleDefault(source: string, name: 'commercial_po_required' | 'scheduling_deposit_percent', value: boolean | number): string {
  const policy = parseClosedPolicy(source);
  if (!policy.entityName || policy.entityEnd <= policy.entityStart) throw new Error('The saved rule source could not be located.');
  const field = policy.fields.find((candidate) => candidate.name === name);
  if (field) {
    if (field.litEnd <= field.litStart) throw new Error('The rule literal has an invalid source location.');
    return source.slice(0, field.litStart) + String(value) + source.slice(field.litEnd);
  }
  if (name !== 'scheduling_deposit_percent') throw new Error('The purchase-order rule is missing.');
  const end = policy.entityEnd - 1;
  if (source[end] !== '}') throw new Error('The scheduling rule insertion point is invalid.');
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  return source.slice(0, end) + `${eol}    scheduling_deposit_percent: Int [default: ${value}]${eol}  ` + source.slice(end);
}
