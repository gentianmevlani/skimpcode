/**
 * Browser-safe canonical PostgreSQL schema diff. Shared by generated migrations
 * and Morf's embedded store; no filesystem, Node crypto, clock or network.
 */
export interface SchemaEvolutionReport {
  readonly addedTables: readonly string[];
  readonly addedColumns: readonly string[];
  /** Required columns added to existing tables: enforced for new rows, existing rows need a value. */
  readonly backfill: readonly string[];
  /** Policies, indexes, constraints, triggers and functions rebuilt because their definition changed. */
  readonly rebuilt: readonly string[];
  /** Non-data objects the contract no longer has. */
  readonly dropped: readonly string[];
  /** Tables and columns kept although the contract no longer names them. */
  readonly retained: readonly string[];
  /** Changes that cannot be applied without rewriting or losing data. */
  readonly refused: readonly string[];
}

type StatementKind =
  | 'extension'
  | 'type'
  | 'table'
  | 'index'
  | 'constraint'
  | 'rls'
  | 'rlsforce'
  | 'policy'
  | 'function'
  | 'trigger'
  | 'comment'
  | 'prelude'
  | 'other';

interface Statement {
  readonly key: string;
  readonly kind: StatementKind;
  /** Owning table, schema-qualified and unquoted (`public.cranes`). */
  readonly table?: string;
  /** The object's own name as written (quoted when the DDL quotes it). */
  readonly name?: string;
  readonly text: string;
  readonly norm: string;
}

/** Split SQL into statements at top-level semicolons; comments dropped, quoting respected. */
export function splitSqlStatements(sql: string): string[] {
  const out: string[] = [];
  let cur = '';
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i]!;
    if (ch === '-' && sql[i + 1] === '-') {
      const end = sql.indexOf('\n', i);
      i = end < 0 ? sql.length : end + 1;
      cur += '\n';
      continue;
    }
    if (ch === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end < 0 ? sql.length : end + 2;
      cur += ' ';
      continue;
    }
    if (ch === "'" || ch === '"') {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === ch) {
          if (sql[j + 1] === ch) {
            j += 2;
            continue;
          }
          break;
        }
        j += 1;
      }
      cur += sql.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (ch === '$') {
      const tag = /^\$[A-Za-z_]*\$/.exec(sql.slice(i))?.[0];
      if (tag) {
        const close = sql.indexOf(tag, i + tag.length);
        const end = close < 0 ? sql.length : close + tag.length;
        cur += sql.slice(i, end);
        i = end;
        continue;
      }
    }
    if (ch === ';') {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
      i += 1;
      continue;
    }
    cur += ch;
    i += 1;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const NAME = '(?:"[^"]+"|[A-Za-z_][\\w$]*)';
const QN = `(${NAME}(?:\\.${NAME})?)`;

function unquote(name: string): string {
  return name.startsWith('"') ? name.slice(1, -1).replace(/""/g, '"') : name.toLowerCase();
}

/** `"public"."cranes"`, `public.cranes` and `"cranes"` are the same table. */
function qualified(raw: string): string {
  const parts = raw.match(new RegExp(NAME, 'g')) ?? [raw];
  return parts.length >= 2 ? `${unquote(parts[0]!)}.${unquote(parts[1]!)}` : `public.${unquote(parts[0]!)}`;
}

function quoteQualified(fqn: string): string {
  const [schema, table] = fqn.split('.') as [string, string];
  return `"${schema}"."${table}"`;
}

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')').trim();
}

function classify(text: string): Statement {
  const norm = normalize(text);
  const make = (kind: StatementKind, key: string, extra: { table?: string; name?: string } = {}): Statement => ({
    key,
    kind,
    text,
    norm,
    ...extra,
  });
  let m: RegExpExecArray | null;
  if ((m = /^CREATE EXTENSION (?:IF NOT EXISTS )?("?[\w-]+"?)/i.exec(norm))) return make('extension', `extension:${unquote(m[1]!)}`);
  if ((m = new RegExp(`^CREATE (?:UNLOGGED )?TABLE (?:IF NOT EXISTS )?${QN} ?\\(`, 'i').exec(norm))) {
    const table = qualified(m[1]!);
    return make('table', `table:${table}`, { table });
  }
  if ((m = new RegExp(`^CREATE (?:UNIQUE )?INDEX (?:CONCURRENTLY )?(?:IF NOT EXISTS )?(${NAME}) ON (?:ONLY )?${QN}`, 'i').exec(norm))) {
    const table = qualified(m[2]!);
    return make('index', `index:${table.split('.')[0]}.${unquote(m[1]!)}`, { table, name: m[1]! });
  }
  if ((m = new RegExp(`^ALTER TABLE (?:ONLY )?${QN} ENABLE ROW LEVEL SECURITY$`, 'i').exec(norm))) {
    const table = qualified(m[1]!);
    return make('rls', `rls:${table}`, { table });
  }
  if ((m = new RegExp(`^ALTER TABLE (?:ONLY )?${QN} FORCE ROW LEVEL SECURITY$`, 'i').exec(norm))) {
    const table = qualified(m[1]!);
    return make('rlsforce', `rlsforce:${table}`, { table });
  }
  if ((m = new RegExp(`^ALTER TABLE (?:ONLY )?${QN} ADD CONSTRAINT (${NAME})`, 'i').exec(norm))) {
    const table = qualified(m[1]!);
    return make('constraint', `constraint:${table}:${unquote(m[2]!)}`, { table, name: m[2]! });
  }
  if (/^DO \$/i.test(norm)) {
    const con = new RegExp(`conname = '([^']+)'.*?conrelid = '(${NAME}(?:\\.${NAME})?)'::regclass`, 'i').exec(norm);
    if (con) {
      const table = qualified(con[2]!);
      return make('constraint', `constraint:${table}:${con[1]!.toLowerCase()}`, { table, name: `"${con[1]!}"` });
    }
    const type = /typname = '([^']+)'/i.exec(norm);
    if (type) return make('type', `type:${type[1]!.toLowerCase()}`);
  }
  if ((m = new RegExp(`^CREATE POLICY (${NAME}) ON ${QN}`, 'i').exec(norm))) {
    const table = qualified(m[2]!);
    return make('policy', `policy:${table}:${unquote(m[1]!)}`, { table, name: m[1]! });
  }
  if ((m = new RegExp(`^CREATE (?:OR REPLACE )?FUNCTION ${QN} ?\\(`, 'i').exec(norm))) {
    return make('function', `function:${qualified(m[1]!)}`, { name: m[1]! });
  }
  if ((m = new RegExp(`^CREATE (?:OR REPLACE )?(?:CONSTRAINT )?TRIGGER (${NAME}) .*? ON ${QN}`, 'i').exec(norm))) {
    const table = qualified(m[2]!);
    return make('trigger', `trigger:${table}:${unquote(m[1]!)}`, { table, name: m[1]! });
  }
  if (/^DROP (?:POLICY|TRIGGER|INDEX|FUNCTION) IF EXISTS /i.test(norm)) return make('prelude', `prelude:${norm}`);
  if ((m = /^COMMENT ON (TABLE|COLUMN) (\S+) IS/i.exec(norm))) return make('comment', `comment:${m[1]!.toLowerCase()}:${m[2]!.toLowerCase()}`);
  return make('other', `other:${norm}`);
}

// ── Tables ────────────────────────────────────────────────────────────────────

interface Column {
  readonly name: string;
  readonly quoted: string;
  readonly type: string;
  readonly notNull: boolean;
  readonly primaryKey: boolean;
  readonly unique: boolean;
  readonly defaultExpr: string | null;
  readonly references: string | null;
  readonly check: string | null;
  /** The column definition as written, minus nothing. */
  readonly definition: string;
}

interface TableShape {
  readonly table: string;
  readonly columns: ReadonlyMap<string, Column>;
  readonly columnOrder: readonly string[];
  readonly named: ReadonlyMap<string, { quoted: string; def: string }>;
  readonly unnamed: readonly string[];
}

/** Split on commas that are not inside parentheses or quotes. */
function splitTopLevel(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let cur = '';
  for (const ch of body) {
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    else if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) {
      parts.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

const MODIFIER = /\s+(NOT NULL|NULL|DEFAULT|PRIMARY KEY|UNIQUE|REFERENCES|CHECK|CONSTRAINT|GENERATED|COLLATE)\b/i;

/** The first index of a modifier keyword at parenthesis depth zero, or -1. */
function modifierAt(rest: string): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < rest.length; i += 1) {
    const ch = rest[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    else if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    else if (depth === 0 && /\s/.test(ch)) {
      const hit = MODIFIER.exec(rest.slice(i));
      if (hit && hit.index === 0) return i;
    }
  }
  return -1;
}

/** Postgres names one type several ways; a respelling is not a change. */
function canonicalType(type: string): string {
  const t = type.toLowerCase().replace(/\s+/g, ' ').trim();
  const synonyms: Record<string, string> = {
    int: 'integer',
    int4: 'integer',
    int8: 'bigint',
    int2: 'smallint',
    bool: 'boolean',
    float8: 'double precision',
    float4: 'real',
    timestamptz: 'timestamp with time zone',
    timestamp: 'timestamp without time zone',
    varchar: 'character varying',
  };
  return synonyms[t] ?? t;
}

function extractModifierValue(modifiers: string, keyword: RegExp, stop: RegExp): string | null {
  // Find `keyword` at top level, then capture until a top-level `stop` keyword boundary or end.
  let i = 0;
  let depth = 0;
  let quote: string | null = null;
  const isTop = () => depth === 0 && quote === null;
  const matchAt = (re: RegExp, at: number) => re.exec(modifiers.slice(at));
  while (i < modifiers.length) {
    const ch = modifiers[i]!;
    if (quote) {
      if (ch === quote) {
        if (modifiers[i + 1] === quote) { i += 2; continue; }
        quote = null;
      }
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; i += 1; continue; }
    if (ch === '$') {
      const tag = /^\$[A-Za-z_]*\$/.exec(modifiers.slice(i))?.[0];
      if (tag) {
        const close = modifiers.indexOf(tag, i + tag.length);
        i = close < 0 ? modifiers.length : close + tag.length;
        continue;
      }
    }
    if (ch === '(') { depth += 1; i += 1; continue; }
    if (ch === ')') { depth = Math.max(0, depth - 1); i += 1; continue; }
    if (isTop() && /\s/.test(ch)) {
      const rest = modifiers.slice(i);
      const kw = keyword.exec(rest);
      if (kw && kw.index === 0) {
        let j = i + kw[0].length;
        // capture value until top-level stop keyword or end
        let vdepth = 0;
        let vquote: string | null = null;
        const start = j;
        while (j < modifiers.length) {
          const c = modifiers[j]!;
          if (vquote) {
            if (c === vquote) {
              if (modifiers[j + 1] === vquote) { j += 2; continue; }
              vquote = null;
            }
            j += 1;
            continue;
          }
          if (c === "'" || c === '"') { vquote = c; j += 1; continue; }
          if (c === '$') {
            const tag = /^\$[A-Za-z_]*\$/.exec(modifiers.slice(j))?.[0];
            if (tag) {
              const close = modifiers.indexOf(tag, j + tag.length);
              j = close < 0 ? modifiers.length : close + tag.length;
              continue;
            }
          }
          if (c === '(') { vdepth += 1; j += 1; continue; }
          if (c === ')') { vdepth = Math.max(0, vdepth - 1); j += 1; continue; }
          if (vdepth === 0 && /\s/.test(c)) {
            const tail = modifiers.slice(j);
            const s = stop.exec(tail);
            if (s && s.index === 0) break;
          }
          j += 1;
        }
        return modifiers.slice(start, j).trim();
      }
    }
    i += 1;
  }
  return null;
}

function parseColumn(element: string): Column {
  const m = /^("[^"]+"|[A-Za-z_][\w$]*)\s+([\s\S]*)$/.exec(element);
  const quoted = m?.[1] ?? element;
  const rest = m?.[2] ?? '';
  const cut = modifierAt(` ${rest}`);
  const type = (cut < 0 ? rest : ` ${rest}`.slice(0, cut)).trim();
  const modifiers = cut < 0 ? '' : ` ${rest}`.slice(cut);
  const defaultExpr = extractModifierValue(modifiers, /^\s+DEFAULT\b/i, /^\s+(?:NOT NULL|NULL|PRIMARY KEY|UNIQUE|REFERENCES|CHECK|CONSTRAINT|GENERATED|COLLATE)\b/i);
  const referencesExpr = extractModifierValue(modifiers, /^\s+REFERENCES\b/i, /^\s+(?:NOT NULL|NULL|DEFAULT|PRIMARY KEY|UNIQUE|CHECK|CONSTRAINT|GENERATED|COLLATE)\b/i);
  const checkMatch = /\bCHECK\s*(\([\s\S]*\))/i.exec(modifiers);
  const primaryKey = /\bPRIMARY KEY\b/i.test(modifiers);
  return {
    name: unquote(quoted),
    quoted,
    type: canonicalType(type),
    notNull: primaryKey || /\bNOT NULL\b/i.test(modifiers),
    primaryKey,
    unique: /\bUNIQUE\b/i.test(modifiers),
    defaultExpr: defaultExpr ? normalize(defaultExpr) : null,
    references: referencesExpr ? normalize(referencesExpr) : null,
    check: checkMatch ? normalize(checkMatch[1]!) : null,
    definition: normalize(element),
  };
}

function parseTable(statement: Statement): TableShape {
  const open = statement.norm.indexOf('(');
  const close = statement.norm.lastIndexOf(')');
  const body = statement.norm.slice(open + 1, close);
  const columns = new Map<string, Column>();
  const columnOrder: string[] = [];
  const named = new Map<string, { quoted: string; def: string }>();
  const unnamed: string[] = [];
  for (const element of splitTopLevel(body)) {
    const constraint = new RegExp(`^CONSTRAINT (${NAME}) ([\\s\\S]*)$`, 'i').exec(element);
    if (constraint) {
      named.set(unquote(constraint[1]!), { quoted: constraint[1]!, def: normalize(constraint[2]!) });
      continue;
    }
    if (/^(?:PRIMARY KEY|UNIQUE|CHECK|FOREIGN KEY|EXCLUDE)\b/i.test(element)) {
      unnamed.push(normalize(element));
      continue;
    }
    const column = parseColumn(element);
    columns.set(column.name, column);
    columnOrder.push(column.name);
  }
  return { table: statement.table!, columns, columnOrder, named, unnamed };
}

// ── Diff ──────────────────────────────────────────────────────────────────────

interface Schema {
  readonly statements: readonly Statement[];
  readonly byKey: ReadonlyMap<string, Statement>;
  readonly tables: ReadonlyMap<string, TableShape>;
}

function readSchema(sql: string): Schema {
  const statements = splitSqlStatements(sql).map(classify);
  const byKey = new Map<string, Statement>();
  const tables = new Map<string, TableShape>();
  for (const statement of statements) {
    if (statement.kind === 'prelude') continue;
    byKey.set(statement.key, statement);
    if (statement.kind === 'table') tables.set(statement.table!, parseTable(statement));
  }
  return { statements, byKey, tables };
}

function dropFor(statement: Statement): string | null {
  const table = statement.table ? quoteQualified(statement.table) : '';
  switch (statement.kind) {
    case 'policy':
      return `DROP POLICY IF EXISTS ${statement.name} ON ${table};`;
    case 'trigger':
      return `DROP TRIGGER IF EXISTS ${statement.name} ON ${table};`;
    case 'index':
      return `DROP INDEX IF EXISTS "${statement.table!.split('.')[0]}".${statement.name};`;
    case 'constraint':
      return `ALTER TABLE ${table} DROP CONSTRAINT IF EXISTS ${statement.name};`;
    case 'rlsforce':
      return `ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY;`;
    case 'rls':
      return `ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY;`;
    default:
      return null;
  }
}

function asStatement(text: string): string {
  const trimmed = text.trim();
  return trimmed.endsWith(';') ? trimmed : `${trimmed};`;
}

function describe(statement: Statement): string {
  const [kind, ...rest] = statement.key.split(':');
  return `${kind} ${rest.join(':')}`;
}

interface Diff {
  readonly statements: string[];
  readonly report: {
    addedTables: string[];
    addedColumns: string[];
    backfill: string[];
    rebuilt: string[];
    dropped: string[];
    retained: string[];
    refused: string[];
  };
}

function diffSchemas(previous: Schema, next: Schema): Diff {
  const report: Diff['report'] = {
    addedTables: [],
    addedColumns: [],
    backfill: [],
    rebuilt: [],
    dropped: [],
    retained: [],
    refused: [],
  };
  const early: string[] = [];
  const newTables: string[] = [];
  const columns: string[] = [];
  const drops: string[] = [];
  const functions: string[] = [];
  const constraints: string[] = [];
  const rest: string[] = [];
  const presence: string[] = [];

  // Tables.
  for (const [name, shape] of next.tables) {
    const fqn = quoteQualified(name);
    const before = previous.tables.get(name);
    if (!before) {
      newTables.push(asStatement(next.byKey.get(`table:${name}`)!.text));
      report.addedTables.push(name);
      continue;
    }
    for (const columnName of shape.columnOrder) {
      const column = shape.columns.get(columnName)!;
      const old = before.columns.get(columnName);
      if (!old) {
        if (column.primaryKey) {
          report.refused.push(`${name}.${columnName}: a new primary key column on a table that already holds rows`);
          continue;
        }
        const parts = [column.quoted, column.type];
        if (column.defaultExpr) parts.push(`DEFAULT ${column.defaultExpr}`);
        if (column.notNull && column.defaultExpr) parts.push('NOT NULL');
        if (column.unique) parts.push('UNIQUE');
        if (column.references) parts.push(`REFERENCES ${column.references}`);
        if (column.check) parts.push(`CHECK ${column.check}`);
        columns.push(`ALTER TABLE ${fqn} ADD COLUMN IF NOT EXISTS ${parts.join(' ')};`);
        report.addedColumns.push(`${name}.${columnName}`);
        if (column.notNull && !column.defaultExpr) {
          presence.push(
            `ALTER TABLE ${fqn} ADD CONSTRAINT "${shape.table.split('.')[1]}_${columnName}_present" CHECK (${column.quoted} IS NOT NULL) NOT VALID;`,
          );
          report.backfill.push(`${name}.${columnName}`);
        }
        continue;
      }
      if (old.type !== column.type) {
        report.refused.push(`${name}.${columnName}: type ${old.type} -> ${column.type} would rewrite stored values`);
        continue;
      }
      if (old.primaryKey !== column.primaryKey) {
        report.refused.push(`${name}.${columnName}: the primary key changes`);
        continue;
      }
      if ((old.references ?? '') !== (column.references ?? '')) {
        report.refused.push(`${name}.${columnName}: the reference changes (${old.references ?? 'none'} -> ${column.references ?? 'none'})`);
        continue;
      }
      if (old.notNull && !column.notNull) {
        columns.push(`ALTER TABLE ${fqn} ALTER COLUMN ${column.quoted} DROP NOT NULL;`);
        // A column made required by an earlier evolution carries a presence check instead.
        drops.push(`ALTER TABLE ${fqn} DROP CONSTRAINT IF EXISTS "${shape.table.split('.')[1]}_${columnName}_present";`);
        report.rebuilt.push(`${name}.${columnName}: optional now`);
      } else if (!old.notNull && column.notNull) {
        presence.push(
          `ALTER TABLE ${fqn} ADD CONSTRAINT "${shape.table.split('.')[1]}_${columnName}_present" CHECK (${column.quoted} IS NOT NULL) NOT VALID;`,
        );
        report.backfill.push(`${name}.${columnName}`);
      }
      if ((old.defaultExpr ?? '') !== (column.defaultExpr ?? '')) {
        columns.push(
          column.defaultExpr
            ? `ALTER TABLE ${fqn} ALTER COLUMN ${column.quoted} SET DEFAULT ${column.defaultExpr};`
            : `ALTER TABLE ${fqn} ALTER COLUMN ${column.quoted} DROP DEFAULT;`,
        );
        report.rebuilt.push(`${name}.${columnName}: default`);
      }
      const inlineKey = `"${shape.table.split('.')[1]}_${columnName}_key"`;
      if (!old.unique && column.unique) constraints.push(`ALTER TABLE ${fqn} ADD CONSTRAINT ${inlineKey} UNIQUE (${column.quoted});`);
      if (old.unique && !column.unique) drops.push(`ALTER TABLE ${fqn} DROP CONSTRAINT IF EXISTS ${inlineKey};`);
      if ((old.check ?? '') !== (column.check ?? '')) {
        const inlineCheck = `"${shape.table.split('.')[1]}_${columnName}_check"`;
        drops.push(`ALTER TABLE ${fqn} DROP CONSTRAINT IF EXISTS ${inlineCheck};`);
        if (column.check) constraints.push(`ALTER TABLE ${fqn} ADD CONSTRAINT ${inlineCheck} CHECK ${column.check};`);
        report.rebuilt.push(`${name}.${columnName}: check`);
      }
    }
    for (const columnName of before.columnOrder) {
      if (shape.columns.has(columnName)) continue;
      const old = before.columns.get(columnName)!;
      report.retained.push(`${name}.${columnName}`);
      if (old.notNull && !old.primaryKey && !old.defaultExpr) {
        // The new app no longer writes it: nothing may still demand it.
        columns.push(`ALTER TABLE ${fqn} ALTER COLUMN ${old.quoted} DROP NOT NULL;`);
        drops.push(`ALTER TABLE ${fqn} DROP CONSTRAINT IF EXISTS "${before.table.split('.')[1]}_${columnName}_present";`);
      }
    }
    for (const [constraintName, constraint] of shape.named) {
      const old = before.named.get(constraintName);
      if (old && old.def === constraint.def) continue;
      if (old) {
        drops.push(`ALTER TABLE ${fqn} DROP CONSTRAINT IF EXISTS ${constraint.quoted};`);
        report.rebuilt.push(`constraint ${name}:${constraintName}`);
      }
      constraints.push(`ALTER TABLE ${fqn} ADD CONSTRAINT ${constraint.quoted} ${constraint.def};`);
    }
    for (const [constraintName, old] of before.named) {
      if (shape.named.has(constraintName)) continue;
      drops.push(`ALTER TABLE ${fqn} DROP CONSTRAINT IF EXISTS ${old.quoted};`);
      report.dropped.push(`constraint ${name}:${constraintName}`);
    }
    const unnamedBefore = [...before.unnamed].sort().join('|');
    const unnamedNext = [...shape.unnamed].sort().join('|');
    if (unnamedBefore !== unnamedNext) report.refused.push(`${name}: an unnamed table key changes (${unnamedBefore || 'none'} -> ${unnamedNext || 'none'})`);
  }
  for (const name of previous.tables.keys()) {
    if (!next.tables.has(name)) report.retained.push(name);
  }

  // Everything that is not a table.
  for (const statement of next.statements) {
    if (statement.kind === 'table' || statement.kind === 'prelude') continue;
    const old = previous.byKey.get(statement.key);
    if (old && old.norm === statement.norm) continue;
    if (old) {
      if (statement.kind === 'type') {
        report.refused.push(`${describe(statement)}: a database type changes`);
        continue;
      }
      const drop = dropFor(old);
      if (drop) drops.push(drop);
      report.rebuilt.push(describe(statement));
    }
    const text =
      statement.kind === 'function' ? asStatement(statement.text.replace(/^(\s*)CREATE\s+FUNCTION\b/i, '$1CREATE OR REPLACE FUNCTION')) : asStatement(statement.text);
    if (statement.kind === 'extension' || statement.kind === 'type') early.push(text);
    else if (statement.kind === 'function') functions.push(text);
    else rest.push(text);
  }
  for (const old of previous.statements) {
    if (old.kind === 'table' || old.kind === 'prelude' || next.byKey.has(old.key)) continue;
    // Objects on a table the contract dropped stay with that table.
    if (old.table && !next.tables.has(old.table)) continue;
    const drop = dropFor(old);
    if (drop) {
      drops.push(drop);
      report.dropped.push(describe(old));
    }
  }

  return {
    statements: [...early, ...newTables, ...columns, ...drops, ...functions, ...constraints, ...rest, ...presence],
    report,
  };
}


/** Diff only compiler-owned full schemas. Refused changes must never be applied. */
export function diffSchemaSql(previous: string, next: string) {
  return diffSchemas(readSchema(previous), readSchema(next));
}

/** Physical column signature used to recognize a supported pre-journal store. */
export function schemaTableSignatures(sql: string) {
  return [...readSchema(sql).tables.values()].map((table) => ({
    table: table.table,
    columns: [...table.columns.values()].map((column) => ({ name: column.name, type: column.type, notNull: column.notNull, primaryKey: column.primaryKey })),
  }));
}
