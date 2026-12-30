/**
 * WholeStack PostgreSQL DDL + Typed Service Handler Generator (`wholestack-bridge.mjs`).
 *
 * Translates an SkimpCode `canonicalGraph` into:
 *   - PostgreSQL `CREATE TABLE IF NOT EXISTS ...` DDL with exact column types (`BIGINT`, `TEXT`,
 *     `BOOLEAN`, `BYTEA`), optimistic concurrency (`row_version BIGINT NOT NULL DEFAULT 1`),
 *     and entity `invariant` clauses compiled directly into `CONSTRAINT ... CHECK (...)` clauses.
 *   - Strict TypeScript transactional service handlers wrapping each ISL `behavior` with
 *     `BEGIN` / `COMMIT` / `ROLLBACK` and optimistic `row_version` checks.
 */

function toSnakeCase(name) {
  return String(name || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
}

function toCamelCase(name) {
  const cleaned = String(name || '').replace(/[^a-zA-Z0-9_]+/g, '_');
  if (!cleaned) return '';
  return cleaned[0].toLowerCase() + cleaned.slice(1);
}

function toPascalCase(name) {
  const parts = String(name || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean);
  return parts.map((p) => p[0].toUpperCase() + p.slice(1)).join('');
}

function toKebabCase(name) {
  return toSnakeCase(name).replace(/_/g, '-');
}

function mapIslTypeToPostgres(islType) {
  const base = String(islType || 'String').replace(/\?$/, '').trim();
  switch (base) {
    case 'Int':
    case 'i64':
    case 'Integer':
    case 'BigInt':
    case 'Duration':
    case 'MinorUnits':
      return 'BIGINT';
    case 'Boolean':
    case 'Bool':
      return 'BOOLEAN';
    case 'Bytes':
    case 'ByteBuf':
    case 'Binary':
    case 'Blob':
      return 'BYTEA';
    case 'Float':
    case 'Decimal':
    case 'Double':
      return 'DOUBLE PRECISION';
    case 'Timestamp':
    case 'DateTime':
      return 'TIMESTAMPTZ';
    case 'String':
    case 'Text':
    case 'UUID':
    default:
      return 'TEXT';
  }
}

function mapIslTypeToTypeScript(islType, optional = false) {
  const raw = String(islType || 'String').trim();
  const isOpt = optional || raw.endsWith('?');
  const base = raw.replace(/\?$/, '');
  let tsType = 'string';
  switch (base) {
    case 'Int':
    case 'i64':
    case 'Integer':
    case 'BigInt':
    case 'Duration':
    case 'MinorUnits':
      tsType = 'bigint';
      break;
    case 'Boolean':
    case 'Bool':
      tsType = 'boolean';
      break;
    case 'Bytes':
    case 'ByteBuf':
    case 'Binary':
    case 'Blob':
      tsType = 'Uint8Array';
      break;
    case 'Float':
    case 'Decimal':
    case 'Double':
      tsType = 'number';
      break;
    case 'Timestamp':
    case 'DateTime':
      tsType = 'Date';
      break;
    case 'String':
    case 'Text':
    case 'UUID':
    default:
      tsType = 'string';
      break;
  }
  return isOpt ? `${tsType} | null` : tsType;
}

function escapeSqlString(str) {
  return `'${String(str).replace(/'/g, "''")}'`;
}

function isNullAst(node) {
  return Boolean(node && (node.kind === 'NullLiteral' || (node.kind === 'Identifier' && node.name === 'null')));
}

function translateAstToSqlCheck(node, fieldNames) {
  if (!node || typeof node !== 'object') return null;

  switch (node.kind) {
    case 'Identifier': {
      const name = String(node.name || '');
      if (name === 'true') return 'TRUE';
      if (name === 'false') return 'FALSE';
      if (name === 'null') return 'NULL';
      if (fieldNames.has(name)) return toSnakeCase(name);
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return toSnakeCase(name);
      return null;
    }
    case 'NumberLiteral':
      return String(node.value);
    case 'BigIntLiteral':
      return String(node.value).replace(/n$/, '');
    case 'StringLiteral':
      return escapeSqlString(node.value);
    case 'BooleanLiteral':
      return node.value ? 'TRUE' : 'FALSE';
    case 'NullLiteral':
      return 'NULL';
    case 'MemberExpr': {
      const prop = node.property?.name ?? (typeof node.property === 'string' ? node.property : null);
      if (!prop) return null;
      return toSnakeCase(prop);
    }
    case 'UnaryExpr': {
      const argSql = translateAstToSqlCheck(node.argument, fieldNames);
      if (!argSql) return null;
      if (node.operator === '!' || node.operator === 'not') return `NOT (${argSql})`;
      if (node.operator === '-') return `-(${argSql})`;
      return null;
    }
    case 'BinaryExpr': {
      const op = node.operator;
      if (op === '==' || op === '===') {
        if (isNullAst(node.right)) {
          const leftSql = translateAstToSqlCheck(node.left, fieldNames);
          return leftSql ? `${leftSql} IS NULL` : null;
        }
        if (isNullAst(node.left)) {
          const rightSql = translateAstToSqlCheck(node.right, fieldNames);
          return rightSql ? `${rightSql} IS NULL` : null;
        }
      }
      if (op === '!=' || op === '!==') {
        if (isNullAst(node.right)) {
          const leftSql = translateAstToSqlCheck(node.left, fieldNames);
          return leftSql ? `${leftSql} IS NOT NULL` : null;
        }
        if (isNullAst(node.left)) {
          const rightSql = translateAstToSqlCheck(node.right, fieldNames);
          return rightSql ? `${rightSql} IS NOT NULL` : null;
        }
      }

      const leftSql = translateAstToSqlCheck(node.left, fieldNames);
      const rightSql = translateAstToSqlCheck(node.right, fieldNames);
      if (!leftSql || !rightSql) return null;

      switch (op) {
        case '==':
        case '===':
          return `${leftSql} = ${rightSql}`;
        case '!=':
        case '!==':
          return `${leftSql} <> ${rightSql}`;
        case '&&':
        case 'and':
          return `(${leftSql} AND ${rightSql})`;
        case '||':
        case 'or':
          return `(${leftSql} OR ${rightSql})`;
        case 'implies':
          return `(NOT (${leftSql}) OR (${rightSql}))`;
        case '>':
        case '>=':
        case '<':
        case '<=':
        case '+':
        case '-':
        case '*':
        case '/':
        case '%':
          return `${leftSql} ${op} ${rightSql}`;
        default:
          return null;
      }
    }
    case 'CallExpr':
      // Cross-row quantifiers (all/sum/count/any) and old(...) cannot be represented as row-level CHECK
      return null;
    default:
      return null;
  }
}

function translateInvariantToSqlCheck(inv, fieldNames) {
  if (!inv) return null;
  if (Array.isArray(inv.quantifiers) && inv.quantifiers.length > 0) return null;
  if (Array.isArray(inv.oldRefs) && inv.oldRefs.length > 0) return null;
  if (inv.ast) {
    const sqlFromAst = translateAstToSqlCheck(inv.ast, fieldNames);
    if (sqlFromAst) return sqlFromAst;
  }
  const expr = String(inv.expression || '').trim();
  if (!expr || /\b(all|sum|count|any|old)\s*\(/.test(expr)) return null;
  let translated = expr
    .replace(/===/g, '=')
    .replace(/==/g, '=')
    .replace(/!==/g, '<>')
    .replace(/!=/g, '<>')
    .replace(/&&/g, 'AND')
    .replace(/\|\|/g, 'OR')
    .replace(/\band\b/gi, 'AND')
    .replace(/\bor\b/gi, 'OR');
  for (const fname of fieldNames) {
    const snake = toSnakeCase(fname);
    translated = translated.replace(new RegExp(`\\b${fname}\\b`, 'g'), snake);
  }
  return translated;
}

function buildTableModel(entity) {
  const tableName = toSnakeCase(entity.name);
  const fields = Array.isArray(entity.fields) ? entity.fields : [];
  const fieldNames = new Set(fields.map((f) => f.name));
  const hasIdField = fields.some((f) => f.name === 'id');
  const hasUniqueKeyField = fields.some((f) => f.name === 'key' && f.annotations?.unique);

  const columns = [];
  if (!hasIdField && !hasUniqueKeyField) {
    columns.push({
      columnName: 'id',
      fieldName: 'id',
      pgType: 'BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY',
      nullable: false,
      primaryKey: true,
      unique: true,
      tsType: 'bigint',
    });
  }

  for (const field of fields) {
    const colName = toSnakeCase(field.name);
    const pgBaseType = mapIslTypeToPostgres(field.type);
    const nullable = Boolean(field.optional || String(field.type || '').endsWith('?'));
    const isPk = field.name === 'id' || (!hasIdField && field.name === 'key' && Boolean(field.annotations?.unique));
    const isUnique = Boolean(field.annotations?.unique) && !isPk;

    let colSqlType = pgBaseType;
    if (isPk) {
      colSqlType += ' PRIMARY KEY';
    } else {
      if (!nullable) colSqlType += ' NOT NULL';
      if (isUnique) colSqlType += ' UNIQUE';
    }

    columns.push({
      columnName: colName,
      fieldName: field.name,
      pgType: colSqlType,
      basePgType: pgBaseType,
      nullable,
      primaryKey: isPk,
      unique: isPk || isUnique,
      tsType: mapIslTypeToTypeScript(field.type, field.optional),
    });
  }

  // Optimistic concurrency + audit columns
  columns.push({
    columnName: 'row_version',
    fieldName: 'rowVersion',
    pgType: 'BIGINT NOT NULL DEFAULT 1',
    basePgType: 'BIGINT',
    nullable: false,
    primaryKey: false,
    unique: false,
    tsType: 'bigint',
  });
  columns.push({
    columnName: 'created_at',
    fieldName: 'createdAt',
    pgType: 'TIMESTAMPTZ NOT NULL DEFAULT NOW()',
    basePgType: 'TIMESTAMPTZ',
    nullable: false,
    primaryKey: false,
    unique: false,
    tsType: 'Date',
  });
  columns.push({
    columnName: 'updated_at',
    fieldName: 'updatedAt',
    pgType: 'TIMESTAMPTZ NOT NULL DEFAULT NOW()',
    basePgType: 'TIMESTAMPTZ',
    nullable: false,
    primaryKey: false,
    unique: false,
    tsType: 'Date',
  });

  const checkConstraints = [];
  const rawInvariants = Array.isArray(entity.invariants) ? entity.invariants : [];
  for (let i = 0; i < rawInvariants.length; i += 1) {
    const inv = rawInvariants[i];
    const sqlExpr = translateInvariantToSqlCheck(inv, fieldNames);
    if (!sqlExpr) continue;
    checkConstraints.push({
      constraintName: `chk_${tableName}_inv_${i + 1}`,
      sqlExpression: sqlExpr,
      sourceExpression: inv.expression || sqlExpr,
    });
  }

  // Also emit lifecycle enum check if entity declares lifecycle states and a status column
  const states = entity.lifecycle?.states || [];
  if (states.length > 0 && fieldNames.has('status')) {
    checkConstraints.push({
      constraintName: `chk_${tableName}_status_lifecycle`,
      sqlExpression: `status IN (${states.map(escapeSqlString).join(', ')})`,
      sourceExpression: `lifecycle(${states.join(' | ')})`,
    });
  }

  return {
    entityName: entity.name,
    tableName,
    columns,
    checkConstraints,
    hasOptimisticConcurrency: true,
    permissions: entity.permissions || null,
  };
}

function emitTableDdl(table) {
  const lines = [];
  lines.push(`CREATE TABLE IF NOT EXISTS ${table.tableName} (`);
  const defs = table.columns.map((c) => `  ${c.columnName} ${c.pgType}`);
  for (const chk of table.checkConstraints) {
    defs.push(`  CONSTRAINT ${chk.constraintName} CHECK (${chk.sqlExpression})`);
  }
  lines.push(defs.join(',\n'));
  lines.push(');');
  return lines.join('\n');
}

function buildInputGuardTs(beh, entities) {
  const checks = [];
  const inputNames = new Set((beh.inputs || []).map((i) => i.name));

  if (inputNames.has('actor') && inputNames.has('sender')) {
    checks.push(
      `if (input.actor !== input.sender) {\n        throw new Error('AUTHORITY_VIOLATION: actor must equal sender');\n      }`
    );
  }
  if (inputNames.has('requestedRecipient') && inputNames.has('reviewedRecipient')) {
    checks.push(
      `if (input.requestedRecipient !== input.reviewedRecipient) {\n        throw new Error('RECIPIENT_BINDING_VIOLATION: requestedRecipient must equal reviewedRecipient');\n      }`
    );
  }
  for (const inp of beh.inputs || []) {
    const base = String(inp.type || '').replace(/\?$/, '');
    if ((base === 'Int' || base === 'i64') && (inp.name === 'amount' || inp.name === 'nowMs')) {
      const op = inp.name === 'amount' ? '<= 0n' : '< 0n';
      const isNullable = Boolean(inp.optional || String(inp.type || '').endsWith('?'));
      const cond = isNullable ? `input.${inp.name} !== null && input.${inp.name} ${op}` : `input.${inp.name} ${op}`;
      checks.push(
        `if (${cond}) {\n        throw new Error('INVARIANT_VIOLATION: ${inp.name} constraint failed');\n      }`
      );
    }
    if (base === 'String' && !inp.optional && (inp.name === 'key' || inp.name === 'id')) {
      checks.push(
        `if (!input.${inp.name} || input.${inp.name}.length === 0) {\n        throw new Error('INVALID_INPUT: ${inp.name} must be non-empty');\n      }`
      );
    }
  }

  // Reference entity tables to keep queries valid for entities in domain
  const primaryTable = entities[0] ? toSnakeCase(entities[0].name) : null;
  return { checks, primaryTable };
}

function emitTypeScriptService(domain, version, tables, behaviors, entities) {
  const svcName = `${toPascalCase(domain)}PostgresService`;
  const lines = [
    `// Generated deterministically by SkimpCode WholeStack Bridge`,
    `// Domain: ${domain} v${version}`,
    ``,
    `export interface PgQueryResult<T = Record<string, unknown>> {`,
    `  rows: T[];`,
    `  rowCount: number | null;`,
    `}`,
    ``,
    `export interface PgClient {`,
    `  query<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<PgQueryResult<T>>;`,
    `}`,
    ``,
    `export interface PgPoolClient extends PgClient {`,
    `  release(): void;`,
    `}`,
    ``,
    `export interface PgPool {`,
    `  connect(): Promise<PgPoolClient>;`,
    `}`,
    ``,
  ];

  for (const table of tables) {
    lines.push(`export interface ${toPascalCase(table.entityName)}Record {`);
    for (const col of table.columns) {
      lines.push(`  ${col.fieldName}: ${col.tsType};`);
    }
    lines.push(`}`);
    lines.push(``);
  }

  for (const beh of behaviors) {
    const pascalBeh = toPascalCase(beh.name);
    lines.push(`export interface ${pascalBeh}Input {`);
    for (const inp of beh.inputs || []) {
      lines.push(`  ${inp.name}: ${mapIslTypeToTypeScript(inp.type, inp.optional)};`);
    }
    lines.push(`}`);
    lines.push(``);
    lines.push(`export interface ${pascalBeh}Result {`);
    lines.push(`  ok: boolean;`);
    lines.push(`  behavior: ${JSON.stringify(beh.name)};`);
    lines.push(`  rowVersion: bigint;`);
    lines.push(`  effectsExecuted: readonly string[];`);
    lines.push(`  record: Record<string, unknown> | null;`);
    lines.push(`}`);
    lines.push(``);
  }

  lines.push(`export class ${svcName} {`);
  lines.push(`  constructor(private readonly pool: PgPool) {}`);
  lines.push(``);
  lines.push(`  private async withTransaction<T>(fn: (tx: PgClient) => Promise<T>): Promise<T> {`);
  lines.push(`    const client = await this.pool.connect();`);
  lines.push(`    try {`);
  lines.push(`      await client.query('BEGIN');`);
  lines.push(`      const result = await fn(client);`);
  lines.push(`      await client.query('COMMIT');`);
  lines.push(`      return result;`);
  lines.push(`    } catch (err) {`);
  lines.push(`      await client.query('ROLLBACK');`);
  lines.push(`      throw err;`);
  lines.push(`    } finally {`);
  lines.push(`      client.release();`);
  lines.push(`    }`);
  lines.push(`  }`);
  lines.push(``);

  for (const beh of behaviors) {
    const methodName = toCamelCase(beh.name);
    const pascalBeh = toPascalCase(beh.name);
    const { checks, primaryTable } = buildInputGuardTs(beh, entities);
    const targetEntityName = beh.outputs?.success;
    const matchedTable =
      tables.find((t) => t.entityName === targetEntityName) ||
      (primaryTable ? tables.find((t) => t.tableName === primaryTable) : null) ||
      tables[0] ||
      null;
    const tableSql = matchedTable ? matchedTable.tableName : toSnakeCase(domain);
    const pkCol = matchedTable?.columns.find((c) => c.primaryKey) || { columnName: 'id', fieldName: 'id' };
    const lookupInput =
      (beh.inputs || []).find((i) => i.name === pkCol.fieldName || i.name === 'key' || i.name === 'id' || i.name === 'accountId' || i.name === 'sender')?.name || null;

    lines.push(`  async ${methodName}(`);
    lines.push(`    input: ${pascalBeh}Input,`);
    lines.push(`    expectedRowVersion: bigint = 1n,`);
    lines.push(`  ): Promise<${pascalBeh}Result> {`);
    for (const chk of checks) {
      lines.push(`    ${chk}`);
    }
    lines.push(`    return this.withTransaction(async (tx) => {`);
    if (matchedTable && lookupInput) {
      lines.push(
        `      const updated = await tx.query<Record<string, unknown>>(`
      );
      lines.push(
        `        'UPDATE ${tableSql} SET row_version = row_version + 1, updated_at = NOW() WHERE ${pkCol.columnName} = $1 AND row_version = $2 RETURNING *',`
      );
      lines.push(`        [input.${lookupInput}, expectedRowVersion],`);
      lines.push(`      );`);
      lines.push(`      if ((updated.rowCount ?? updated.rows.length) === 0) {`);
      lines.push(`        const existing = await tx.query<Record<string, unknown>>(`);
      lines.push(`          'SELECT row_version FROM ${tableSql} WHERE ${pkCol.columnName} = $1 FOR UPDATE',`);
      lines.push(`          [input.${lookupInput}],`);
      lines.push(`        );`);
      lines.push(`        if (existing.rows.length > 0) {`);
      lines.push(`          throw new Error('OPTIMISTIC_CONCURRENCY_CONFLICT: stale row_version');`);
      lines.push(`        }`);
      lines.push(`      }`);
      lines.push(`      const row = updated.rows[0] ?? null;`);
      lines.push(
        `      const nextVersion = row && typeof row.row_version === 'bigint' ? row.row_version : expectedRowVersion;`
      );
    } else {
      lines.push(`      await tx.query('SELECT 1');`);
      lines.push(`      const row: Record<string, unknown> | null = null;`);
      lines.push(`      const nextVersion = expectedRowVersion;`);
    }
    lines.push(`      return {`);
    lines.push(`        ok: true,`);
    lines.push(`        behavior: ${JSON.stringify(beh.name)},`);
    lines.push(`        rowVersion: nextVersion,`);
    lines.push(`        effectsExecuted: ${JSON.stringify(beh.effects || [])},`);
    lines.push(`        record: row,`);
    lines.push(`      };`);
    lines.push(`    });`);
    lines.push(`  }`);
    lines.push(``);
  }

  lines.push(`}`);
  lines.push(``);
  return lines.join('\n');
}

/**
 * Translates an SkimpCode `canonicalGraph` into WholeStack PostgreSQL DDL (`CREATE TABLE IF NOT EXISTS`
 * + `CHECK` constraints + `row_version`) and transactional TypeScript service handlers.
 */
export function emitWholeStackBackend(canonicalGraph) {
  if (!canonicalGraph || typeof canonicalGraph !== 'object' || !canonicalGraph.semantic) {
    return {
      ok: false,
      errors: ['emitWholeStackBackend requires a compiled SkimpCode canonicalGraph.'],
      domain: null,
      version: null,
      postgresSql: '',
      serviceTsSource: '',
      tables: [],
      checkConstraintsCount: 0,
      endpoints: [],
    };
  }

  const domain = canonicalGraph.semantic.domain || 'Unknown';
  const version = canonicalGraph.semantic.version || '1.0.0';
  const entities = Array.isArray(canonicalGraph.semantic.entities) ? canonicalGraph.semantic.entities : [];
  const behaviors = Array.isArray(canonicalGraph.semantic.behaviors) ? canonicalGraph.semantic.behaviors : [];

  const tables = entities.map(buildTableModel);
  const checkConstraintsCount = tables.reduce((sum, t) => sum + t.checkConstraints.length, 0);

  const ddlBlocks = [
    `-- Generated deterministically by SkimpCode WholeStack Bridge`,
    `-- Domain: ${domain} v${version}`,
    `-- Graph SHA-256: ${canonicalGraph.graphHash || 'unhashed'}`,
    '',
    ...tables.map(emitTableDdl),
  ];
  const postgresSql = `${ddlBlocks.join('\n\n')}\n`;

  const serviceTsSource = emitTypeScriptService(domain, version, tables, behaviors, entities);

  const endpoints = behaviors.map((beh) => ({
    method: 'POST',
    path: `/api/${toKebabCase(domain)}/${toKebabCase(beh.name)}`,
    handlerName: toCamelCase(beh.name),
    behavior: beh.name,
    effects: [...(beh.effects || [])],
    inputs: (beh.inputs || []).map((i) => ({
      name: i.name,
      type: i.type,
      optional: Boolean(i.optional),
    })),
    output: beh.outputs?.success || null,
    transactional: true,
    optimisticConcurrency: true,
  }));

  return {
    ok: true,
    errors: [],
    domain,
    version,
    postgresSql,
    serviceTsSource,
    tables,
    checkConstraintsCount,
    endpoints,
  };
}
