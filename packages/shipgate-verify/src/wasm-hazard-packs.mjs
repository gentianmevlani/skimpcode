/**
 * Sub-3ms Ed25519-Signed `.shipgate/packs/*.wasm` Structural Stack Hazard Guards.
 *
 * Compiles pure 0-import W3C WebAssembly 1.0 rule packs via `packages/codegen-wasm` for:
 *   1. `stripe-webhook.wasm`         — Unverified Stripe webhook signatures & missing event.id idempotency
 *   2. `drizzle-tenant-auth.wasm`    — Unauthenticated Drizzle mutations & unscoped multi-tenant queries
 *   3. `nextjs-server-boundary.wasm` — Private server secrets in `'use client'` & unguarded `'use server'` actions
 *
 * Every `.wasm` pack is:
 *   - Validated with `WebAssembly.validate`
 *   - Checked for zero host imports (`WebAssembly.Module.imports(mod).length === 0` — zero ambient authority)
 *   - Cryptographically signed with Ed25519 (`.wasm.sig.json`) and verified offline against `.shipgate/trust-root.json`
 *   - Driven by TypeScript compiler AST structural extraction (immune to comment/string false positives)
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { compileIrToWasm } from '../../codegen-wasm/index.mjs';
import { sha256Hex, signDomainPayload, verifyDomainAttestation } from './crypto-utils.mjs';

const ts = createRequire(import.meta.url)('typescript');

export const WASM_PACK_SIG_SCHEMA = 'shipgate.wasm-pack-sig.v1';
const WASM_PACK_SIGN_DOMAIN = 'ShipGateWasmPack.v1\0';

const id = (name) => ({ kind: 'Identifier', name });
const lit = (value) => ({ kind: 'Literal', literalType: 'int', value });
const eq0 = (expr) => ({ kind: 'BinaryExpr', op: '===', left: expr, right: lit(0) });
const gt0 = (expr) => ({ kind: 'BinaryExpr', op: '>', left: expr, right: lit(0) });
const and = (left, right) => ({ kind: 'BinaryExpr', op: '&&', left, right });
const or = (left, right) => ({ kind: 'BinaryExpr', op: '|', left, right });

/**
 * Canonical `ProgramIR` definitions for the 3 built-in `.shipgate/packs/*.wasm` hazard guards.
 * Each compiles to a pure 0-import Wasm module exporting `evaluate_hazard(...) -> i64` bitmask.
 */
const BUILTIN_PACK_SPECS = Object.freeze([
  {
    id: 'stripe-webhook',
    version: '1.0.0',
    description: 'Blocks Stripe webhook handlers that mutate state without constructEvent verification or event.id idempotency.',
    params: ['isWebhookHandler', 'mutatesState', 'verifiesSignature', 'checksIdempotency'],
    rules: [
      {
        bit: 1,
        ruleId: 'SG_STRIPE_UNVERIFIED_WEBHOOK',
        severity: 'CRITICAL',
        message: 'Stripe webhook handler mutates state without `stripe.webhooks.constructEvent` signature verification.',
      },
      {
        bit: 2,
        ruleId: 'SG_STRIPE_NON_IDEMPOTENT_WEBHOOK',
        severity: 'HIGH',
        message: 'Stripe webhook handler mutates state without checking `event.id` replay idempotency.',
      },
    ],
    programIr: {
      kind: 'Program',
      functions: [
        {
          name: 'evaluate_hazard',
          exported: true,
          params: ['isWebhookHandler', 'mutatesState', 'verifiesSignature', 'checksIdempotency'],
          body: [
            { kind: 'LetStmt', name: 'mask', init: lit(0) },
            {
              kind: 'IfStmt',
              test: and(and(gt0(id('isWebhookHandler')), gt0(id('mutatesState'))), eq0(id('verifiesSignature'))),
              consequent: [{ kind: 'AssignStmt', target: id('mask'), value: or(id('mask'), lit(1)) }],
            },
            {
              kind: 'IfStmt',
              test: and(and(gt0(id('isWebhookHandler')), gt0(id('mutatesState'))), eq0(id('checksIdempotency'))),
              consequent: [{ kind: 'AssignStmt', target: id('mask'), value: or(id('mask'), lit(2)) }],
            },
            { kind: 'ReturnStmt', argument: id('mask') },
          ],
        },
      ],
    },
  },
  {
    id: 'drizzle-tenant-auth',
    version: '1.0.0',
    description: 'Blocks unauthenticated Drizzle mutations and unscoped queries over multi-tenant tables.',
    params: ['isEndpointModule', 'hasDrizzleMutation', 'hasTenantTableAccess', 'hasAuthGuard', 'hasWhereTenantScope'],
    rules: [
      {
        bit: 1,
        ruleId: 'SG_DRIZZLE_UNAUTHENTICATED_MUTATION',
        severity: 'CRITICAL',
        message: 'Endpoint executes a mutating Drizzle query (`insert`/`update`/`delete`) with no session or auth guard.',
      },
      {
        bit: 2,
        ruleId: 'SG_DRIZZLE_UNSCOPED_TENANT_QUERY',
        severity: 'CRITICAL',
        message: 'Drizzle query touches a multi-tenant table without a `.where(...)` tenant/account isolation predicate.',
      },
    ],
    programIr: {
      kind: 'Program',
      functions: [
        {
          name: 'evaluate_hazard',
          exported: true,
          params: ['isEndpointModule', 'hasDrizzleMutation', 'hasTenantTableAccess', 'hasAuthGuard', 'hasWhereTenantScope'],
          body: [
            { kind: 'LetStmt', name: 'mask', init: lit(0) },
            {
              kind: 'IfStmt',
              test: and(and(gt0(id('isEndpointModule')), gt0(id('hasDrizzleMutation'))), eq0(id('hasAuthGuard'))),
              consequent: [{ kind: 'AssignStmt', target: id('mask'), value: or(id('mask'), lit(1)) }],
            },
            {
              kind: 'IfStmt',
              test: and(gt0(id('hasTenantTableAccess')), eq0(id('hasWhereTenantScope'))),
              consequent: [{ kind: 'AssignStmt', target: id('mask'), value: or(id('mask'), lit(2)) }],
            },
            { kind: 'ReturnStmt', argument: id('mask') },
          ],
        },
      ],
    },
  },
  {
    id: 'nextjs-server-boundary',
    version: '1.0.0',
    description: 'Blocks Next.js client components leaking server secrets and unguarded `"use server"` mutations.',
    params: ['isUseClient', 'readsPrivateEnv', 'isUseServerMutation', 'hasAuthGuard'],
    rules: [
      {
        bit: 1,
        ruleId: 'SG_NEXTJS_CLIENT_SECRET_LEAK',
        severity: 'CRITICAL',
        message: 'Next.js `"use client"` component accesses a non-public `process.env.*` secret.',
      },
      {
        bit: 2,
        ruleId: 'SG_NEXTJS_UNGUARDED_SERVER_ACTION',
        severity: 'HIGH',
        message: 'Next.js `"use server"` action mutates database or payment state without an authentication check.',
      },
    ],
    programIr: {
      kind: 'Program',
      functions: [
        {
          name: 'evaluate_hazard',
          exported: true,
          params: ['isUseClient', 'readsPrivateEnv', 'isUseServerMutation', 'hasAuthGuard'],
          body: [
            { kind: 'LetStmt', name: 'mask', init: lit(0) },
            {
              kind: 'IfStmt',
              test: and(gt0(id('isUseClient')), gt0(id('readsPrivateEnv'))),
              consequent: [{ kind: 'AssignStmt', target: id('mask'), value: or(id('mask'), lit(1)) }],
            },
            {
              kind: 'IfStmt',
              test: and(gt0(id('isUseServerMutation')), eq0(id('hasAuthGuard'))),
              consequent: [{ kind: 'AssignStmt', target: id('mask'), value: or(id('mask'), lit(2)) }],
            },
            { kind: 'ReturnStmt', argument: id('mask') },
          ],
        },
      ],
    },
  },
]);

/**
 * Compile all 3 built-in `.shipgate/packs/*.wasm` binaries and sign them with Ed25519.
 */
export async function compileAndSignBuiltinWasmPacks({ packsDir, privateKeyPem, publicKeyPem, packVersionOverride = null }) {
  mkdirSync(resolve(packsDir), { recursive: true });
  const compiledPacks = [];

  for (const spec of BUILTIN_PACK_SPECS) {
    const effectiveVersion = packVersionOverride || spec.version;
    const wasmPath = join(resolve(packsDir), `${spec.id}.wasm`);
    const sigPath = join(resolve(packsDir), `${spec.id}.wasm.sig.json`);
    const out = await compileIrToWasm(spec.programIr, { outFile: wasmPath });
    if (!out.ok || !out.wasmBytes) {
      throw new Error(`Failed to compile ${spec.id}.wasm: ${JSON.stringify(out.errors)}`);
    }
    const wasmSha256 = sha256Hex(out.wasmBytes);
    const payload = {
      packId: spec.id,
      version: effectiveVersion,
      wasmSha256,
      byteLength: out.wasmBytes.byteLength,
      entrypoint: 'evaluate_hazard',
      params: spec.params,
      rules: spec.rules,
    };
    const attestation = signDomainPayload(WASM_PACK_SIGN_DOMAIN, payload, privateKeyPem, publicKeyPem);
    writeFileSync(
      sigPath,
      `${JSON.stringify({ schema: WASM_PACK_SIG_SCHEMA, payload, attestation }, null, 2)}\n`,
      'utf8',
    );
    compiledPacks.push({
      id: spec.id,
      version: effectiveVersion,
      wasmPath,
      sigPath,
      wasmSha256,
      byteLength: out.wasmBytes.byteLength,
    });
  }

  return compiledPacks;
}

const SAFE_PUBLIC_ENV_NAMES = new Set(['NODE_ENV', 'TZ']);
const HTTP_VERB = /^(?:GET|POST|PUT|PATCH|DELETE)$/;
const ROUTER_VERB = /^(?:get|post|put|patch|delete|all)$/;
const DB_RECEIVER = /(?:^|\.)(?:db|tx|trx|database|\w+Db)$|\bgetD(?:b|atabase)\([^()]*\)\)?$/;
const TENANT_TABLE_WORD = /^(?:tenant|account|org|organi[sz]ation|workspace|invoice|customer|ledger|subscription|balance)s?$/;
// Columns that tie a row to its owner, and columns whose value is itself the permission (an emailed token, a public slug).
const OWNER_KEY = /(?:tenant|account|org|organi[sz]ation|workspace|team|store|shop|company|project|user|owner|member|customer|buyer|author|creator)_?Id\b|created_?By\b/i;
const LOOKUP_KEY = /\.(?:\w*token|\w*hash|slug|email)\b/i;
const LOGIC_OP = /^(?:and|or|not)$/;
const COMPARE_OP = /^(?:eq|ne|lt|lte|gt|gte|inArray|notInArray|isNull|isNotNull|between|like|ilike)$/;

const GUARD_NAME = new RegExp(
  '^(?:' +
    [
      'auth',
      'currentUser',
      'getAuth',
      'get\\w*Session',
      'get(?:Current|Auth|Authed|Authenticated|SignedIn|LoggedIn|Session)(?:User|Member|Buyer|Account|Admin|Viewer)',
      'getSignedIn\\w+',
      'get(?:Owner|User|Viewer|Actor|Session)Id',
      'require(?!Env|Param|Field|Body|Json)[A-Z]\\w*',
      '(?:authenticate|authorize|protect)\\w*',
      'verify\\w*(?:Session|Token|Jwt|JWT|Request|ApiKey|Auth|Signature|Webhook|Access)\\w*',
      '(?:assert|check|ensure)\\w*(?:Auth|Access|Permission|SignedIn|LoggedIn|Owner|Admin)\\w*',
      'constructEvent(?:Async)?',
      'timingSafeEqual',
    ].join('|') +
    ')$',
);
// `getUser()` reads who is asking; `getUser(id)` only looks somebody up.
const BARE_USER_READ = /^get(?:User|Member|Buyer|Account|Viewer|Actor)$/;
const REQUEST_ARG = /^(?:req|request|ctx|context|headers|cookies|token|jwt)\b/;
const GUARD_WRAPPER = /(?<!un)auth(?!or(?!iz))|with(?:User|Session|Team|Org|Admin|Member|Owner)|protected/i;
const STARTS_SESSION = /^(?:set|create|start|issue|open)(?:User|Auth|Login|Buyer|Member)?Session(?:Cookie|Token)?$/;
const PRIVILEGED_GUARD = /admin|staff|superuser|constructEvent|webhook/i;

const isFunction = (node) =>
  Boolean(node) && (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node));
const hasDirective = (statements, text) => {
  for (const stmt of statements || []) {
    if (!ts.isExpressionStatement(stmt) || !ts.isStringLiteral(stmt.expression)) return false;
    if (stmt.expression.text === text) return true;
  }
  return false;
};
const calleeName = (call) =>
  ts.isPropertyAccessExpression(call.expression)
    ? call.expression.name.text
    : ts.isIdentifier(call.expression)
      ? call.expression.text
      : '';
const boundNames = (name) =>
  ts.isIdentifier(name) ? [name.text] : name.elements.flatMap((el) => (el.name ? boundNames(el.name) : []));
const contains = (node, predicate) =>
  Boolean(node) && (predicate(node) || Boolean(ts.forEachChild(node, (child) => contains(child, predicate) || undefined)));

/**
 * AST-level hazard signals for one file, judged per entry point (a route handler, a server action, a router callback)
 * together with the helpers it uses from the same file. Data-access modules are not entry points: their callers hold
 * the auth check. Anything that cannot be read from the file is left alone rather than reported.
 *
 * ponytail: one file at a time, so a check that lives only in middleware or behind an oddly named import is not seen.
 * Follow imports if that turns out to matter.
 */
export function extractAstHazardSignals(filePath, sourceText) {
  const normPath = String(filePath || '').replace(/\\/g, '/');
  const scriptKind = /\.tsx$/i.test(normPath)
    ? ts.ScriptKind.TSX
    : /\.jsx$/i.test(normPath)
      ? ts.ScriptKind.JSX
      : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(normPath, String(sourceText || ''), ts.ScriptTarget.Latest, true, scriptKind);
  const lineOf = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const text = (node) => (node ? node.getText(sf) : '');
  // One record per question put to a pack. An endpoint with nothing to ask about still gets a record, with no args,
  // so a pass can say how much of the change was judged.
  const signals = [];
  let subject = 'client';
  const signal = (packId, node, args) =>
    signals.push({ subject, line: lineOf(node), argsByPack: { [packId]: args.map((flag) => (flag ? 1n : 0n)) } });

  const isUseServerFile = hasDirective(sf.statements, 'use server');
  const isWebhookPath = /webhook.*stripe|stripe.*webhook/i.test(normPath);
  const isPagesApi = /(?:^|\/)pages\/api\//.test(normPath);

  if (hasDirective(sf.statements, 'use client')) {
    const secret = [];
    contains(sf, (node) => {
      if (
        ts.isPropertyAccessExpression(node) &&
        text(node.expression) === 'process.env' &&
        !node.name.text.startsWith('NEXT_PUBLIC_') &&
        !SAFE_PUBLIC_ENV_NAMES.has(node.name.text)
      ) {
        secret.push(node);
      }
      return secret.length > 0;
    });
    signal('nextjs-server-boundary', secret[0] || sf, [true, Boolean(secret[0]), false, false]);
  }

  // Top-level declarations by name, which of them are exported, and every name bound inside a function.
  const topLevel = new Map();
  const exported = new Set();
  const localNames = new Set();
  let defaultExport = null;
  for (const stmt of sf.statements) {
    const modifiers = ts.canHaveModifiers(stmt) ? ts.getModifiers(stmt) || [] : [];
    const isExported = modifiers.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (ts.isFunctionDeclaration(stmt)) {
      if (stmt.name) topLevel.set(stmt.name.text, stmt);
      if (modifiers.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) defaultExport = stmt;
      else if (isExported && stmt.name) exported.add(stmt.name.text);
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
        if (!contains(decl.initializer, isFunction)) continue;
        topLevel.set(decl.name.text, decl.initializer);
        if (isExported) exported.add(decl.name.text);
      }
    } else if (ts.isExportDeclaration(stmt) && !stmt.moduleSpecifier && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      for (const el of stmt.exportClause.elements) exported.add((el.propertyName || el.name).text);
    } else if (ts.isExportAssignment(stmt)) {
      defaultExport = ts.isIdentifier(stmt.expression) ? stmt.expression.text : stmt.expression;
    }
  }
  if (typeof defaultExport === 'string') defaultExport = topLevel.get(defaultExport) || null;

  const entries = [];
  const addEntry = (node, kind) => {
    if (node && !entries.some((entry) => entry.node === node)) entries.push({ node, kind });
  };
  for (const name of exported) {
    if (isUseServerFile) addEntry(topLevel.get(name), 'action');
    else if (HTTP_VERB.test(name)) addEntry(topLevel.get(name), 'route');
  }
  if (isUseServerFile) addEntry(defaultExport, 'action');
  else if (isPagesApi) addEntry(defaultExport, 'route');
  (function collect(node, insideFunction) {
    if ((ts.isVariableDeclaration(node) && insideFunction) || ts.isParameter(node)) {
      for (const name of boundNames(node.name)) localNames.add(name);
    }
    if (isFunction(node) && node.body && ts.isBlock(node.body) && hasDirective(node.body.statements, 'use server')) {
      addEntry(node, 'action');
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ROUTER_VERB.test(node.expression.name.text) &&
      node.arguments.length > 1 &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      addEntry(node, 'router');
    }
    ts.forEachChild(node, (child) => collect(child, insideFunction || isFunction(node)));
  })(sf, false);

  const isDbReceiver = (node) => DB_RECEIVER.test(text(node).replace(/\s+/g, ''));
  const isDrizzleCall = (node, methods) =>
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    methods.test(node.expression.name.text) &&
    isDbReceiver(node.expression.expression);
  const isGuardCall = (node) => {
    if (!ts.isCallExpression(node)) return false;
    const name = calleeName(node);
    if (GUARD_NAME.test(name)) return true;
    const arg = node.arguments[0];
    return BARE_USER_READ.test(name) && (!arg || ts.isObjectLiteralExpression(arg) || REQUEST_ARG.test(text(arg)));
  };
  const isTenantTable = (node) => {
    if (!node || !(ts.isIdentifier(node) || ts.isPropertyAccessExpression(node))) return false;
    if (ts.isIdentifier(node) && localNames.has(node.text)) return false; // a subquery held in a variable
    const name = ts.isIdentifier(node) ? node.text : node.name.text;
    return name
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      .toLowerCase()
      .split('_')
      .some((word) => TENANT_TABLE_WORD.test(word));
  };
  const isReadable = (cond) =>
    ts.isCallExpression(cond) &&
    ts.isIdentifier(cond.expression) &&
    !cond.arguments.some(ts.isSpreadElement) &&
    (COMPARE_OP.test(cond.expression.text) ||
      (LOGIC_OP.test(cond.expression.text) && cond.arguments.every(isReadable)));

  for (const { node: entry, kind } of entries) {
    subject = `endpoint:${entry.pos}`;
    const before = signals.length;
    const seen = new Set([...topLevel].filter(([, node]) => node === entry).map(([name]) => name));
    const mutations = [];
    const queries = [];
    const knownNames = new Set(); // bound from an auth check or from a row this entry already loaded
    let guarded = false;
    let privileged = false; // a scheduled job, a verified webhook, an admin, or signing in: no tenant to scope to
    let verifiesSignature = false;
    let checksIdempotency = false;
    let checksOwner = false;

    // `at` is where the entry point itself reaches the code, so findings in a helper point at the call.
    (function walk(node, at) {
      if (ts.isIdentifier(node) && topLevel.has(node.text) && !seen.has(node.text)) {
        const isMemberName = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node;
        if (!isMemberName) {
          seen.add(node.text);
          walk(topLevel.get(node.text), at || node);
        }
      }
      if (ts.isVariableDeclaration(node) && node.initializer) {
        const isKnown = (n) => isGuardCall(n) || isDrizzleCall(n, /^(?:select|selectDistinct|insert|update|delete)$/);
        if (contains(node.initializer, isKnown)) for (const name of boundNames(node.name)) knownNames.add(name);
      }
      if (ts.isPropertyAccessExpression(node) && node.name.text === 'id' && /\b(?:event|evt)$/i.test(text(node.expression))) {
        checksIdempotency = true;
      }
      if (
        ts.isBinaryExpression(node) &&
        /^[!=]==?$/.test(text(node.operatorToken))
      ) {
        const compared = text(node);
        if (/\benv\.\w*(?:SECRET|TOKEN|KEY|PASSWORD)/.test(compared)) guarded = privileged = true;
        if (OWNER_KEY.test(compared)) checksOwner = true;
      }
      if (ts.isCallExpression(node)) {
        const name = calleeName(node);
        if (isGuardCall(node)) {
          guarded = true;
          if (PRIVILEGED_GUARD.test(name)) privileged = true;
        }
        if (node.arguments.some((arg) => isFunction(arg)) && GUARD_WRAPPER.test(text(node.expression))) guarded = true;
        if (STARTS_SESSION.test(name)) guarded = privileged = true;
        if (/^constructEvent(?:Async)?$|^verify\w*(?:Signature|Webhook|Stripe)/.test(name)) verifiesSignature = true;
        if (/^(?:hasProcessed|isProcessed|alreadyProcessed|seenEvent|processedEvents|\w*idempoten)/i.test(name)) {
          checksIdempotency = true;
        }
        if (isDrizzleCall(node, /^(?:insert|update|delete)$/)) mutations.push({ node: at || node, drizzle: true });
        if (/\bstripe\.(?:payouts|transfers|refunds|charges|paymentIntents)\.(?:create|capture|confirm)$/.test(text(node.expression).replace(/\s+/g, ''))) {
          mutations.push({ node: at || node, drizzle: false });
        }

        const isWrite = isDrizzleCall(node, /^(?:update|delete)$/);
        const isRead = name === 'from' && contains(node.expression, (n) => isDrizzleCall(n, /^select/));
        if ((isWrite || isRead) && isTenantTable(node.arguments[0])) {
          const chain = new Map();
          let top = node;
          while (ts.isPropertyAccessExpression(top.parent) && ts.isCallExpression(top.parent.parent)) {
            top = top.parent.parent;
            chain.set(calleeName(top), [...(chain.get(calleeName(top)) || []), ...top.arguments]);
          }
          queries.push({ node: at || node, isWrite, chain });
        }
      }
      ts.forEachChild(node, (child) => walk(child, at));
    })(entry, null);

    const isScoped = ({ isWrite, chain }) => {
      if (chain.has('as') || chain.has('$dynamic')) return true; // filtered where it is used
      const where = chain.get('where')?.[0];
      if (!where) return !isWrite && (privileged || checksOwner);
      if (privileged || checksOwner || !isReadable(where)) return true;
      const conditions = [...chain].filter(([method]) => method === 'where' || /Join$/.test(method)).flatMap(([, args]) => args);
      return conditions.some(
        (cond) =>
          OWNER_KEY.test(text(cond)) ||
          LOOKUP_KEY.test(text(cond)) ||
          contains(cond, (n) => ts.isIdentifier(n) && (knownNames.has(n.text) || /^(?:session|user|viewer|actor)$/.test(n.text))),
      );
    };

    const isWebhook = isWebhookPath || verifiesSignature;
    if (isWebhook && mutations[0]) {
      signal('stripe-webhook', mutations[0].node, [true, true, verifiesSignature, checksIdempotency]);
    }
    // Router callbacks are usually guarded by `app.use(...)` elsewhere, so only their webhooks are judged.
    if (kind === 'router') continue;
    const drizzleWrite = mutations.find((m) => m.drizzle);
    if (drizzleWrite && !isWebhook) signal('drizzle-tenant-auth', drizzleWrite.node, [true, true, false, guarded, false]);
    for (const query of queries) {
      signal('drizzle-tenant-auth', query.node, [true, false, true, guarded, isScoped(query)]);
    }
    if (kind === 'action' && mutations[0]) signal('nextjs-server-boundary', mutations[0].node, [false, false, true, guarded]);
    if (signals.length === before) signals.push({ subject, line: lineOf(entry), argsByPack: {} });
  }

  return signals;
}

/**
 * Verify Ed25519 signatures + 0-import Wasm isolation on all `.shipgate/packs/*.wasm` packs and execute them
 * across `files` (`[{ path, content }]`) in sub-3ms per pack.
 */
export async function runSignedWasmHazardPacks({ repoRoot, files = [], trustRoot = null }) {
  const root = resolve(repoRoot);
  const packsDir = join(root, '.shipgate', 'packs');
  const resolvedTrustRoot =
    trustRoot ||
    (existsSync(join(root, '.shipgate', 'trust-root.json'))
      ? JSON.parse(readFileSync(join(root, '.shipgate', 'trust-root.json'), 'utf8'))
      : null);

  const jsTsFiles = files.filter((f) => /\.[cm]?[jt]sx?$/i.test(f.path) && typeof f.content === 'string');
  const extracted = jsTsFiles.flatMap((f) =>
    extractAstHazardSignals(f.path, f.content).map((entry) => ({ path: f.path, ...entry })),
  );
  const coverageFor = (packs) => {
    const count = (wanted, signals) =>
      new Set(signals.filter((s) => s.subject.startsWith(wanted)).map((s) => `${s.path}#${s.subject}`)).size;
    const judged = extracted.filter((s) => packs.some((pack) => s.argsByPack[pack.id]));
    return {
      codeFiles: jsTsFiles.length,
      endpoints: count('endpoint', extracted),
      endpointsJudged: count('endpoint', judged),
      clientFiles: count('client', judged),
    };
  };

  if (!existsSync(packsDir)) {
    return {
      ok: true,
      packsLoaded: 0,
      perPackMaxMs: 0,
      totalExecMs: 0,
      coverage: coverageFor([]),
      findings: [],
      tamperErrors: [],
    };
  }

  const tamperErrors = [];
  const loadedPacks = [];

  for (const spec of BUILTIN_PACK_SPECS) {
    const wasmPath = join(packsDir, `${spec.id}.wasm`);
    const sigPath = join(packsDir, `${spec.id}.wasm.sig.json`);
    if (!existsSync(wasmPath) && !existsSync(sigPath)) continue;
    if (!existsSync(wasmPath) || !existsSync(sigPath)) {
      tamperErrors.push(`WASM_PACK_INCOMPLETE [${spec.id}]: missing .wasm or .wasm.sig.json`);
      continue;
    }

    let sigEnvelope;
    try {
      sigEnvelope = JSON.parse(readFileSync(sigPath, 'utf8'));
    } catch (err) {
      tamperErrors.push(`WASM_PACK_SIG_CORRUPT [${spec.id}]: ${err?.message || err}`);
      continue;
    }

    if (sigEnvelope?.schema !== WASM_PACK_SIG_SCHEMA || !sigEnvelope.payload || !sigEnvelope.attestation) {
      tamperErrors.push(`WASM_PACK_SIG_SCHEMA_INVALID [${spec.id}]`);
      continue;
    }

    const sigCheck = verifyDomainAttestation(
      WASM_PACK_SIGN_DOMAIN,
      sigEnvelope.payload,
      sigEnvelope.attestation,
      resolvedTrustRoot,
    );
    if (!sigCheck.valid) {
      tamperErrors.push(`WASM_PACK_SIGNATURE_INVALID [${spec.id}]: ${sigCheck.reasons.join('; ')}`);
      continue;
    }

    const wasmBytes = readFileSync(wasmPath);
    const actualSha = sha256Hex(wasmBytes);
    if (actualSha !== sigEnvelope.payload.wasmSha256) {
      tamperErrors.push(
        `WASM_PACK_TAMPERED [${spec.id}]: expected SHA-256 ${sigEnvelope.payload.wasmSha256}, computed ${actualSha}`,
      );
      continue;
    }
    if (!WebAssembly.validate(wasmBytes)) {
      tamperErrors.push(`WASM_PACK_INVALID_BYTECODE [${spec.id}]`);
      continue;
    }

    const mod = new WebAssembly.Module(wasmBytes);
    const imports = WebAssembly.Module.imports(mod);
    if (imports.length > 0) {
      tamperErrors.push(`WASM_PACK_AMBIENT_IMPORT_FORBIDDEN [${spec.id}]: found ${imports.length} host import(s)`);
      continue;
    }

    const instance = new WebAssembly.Instance(mod, {});
    const fn = instance.exports[sigEnvelope.payload.entrypoint || 'evaluate_hazard'];
    if (typeof fn !== 'function') {
      tamperErrors.push(`WASM_PACK_MISSING_EXPORT [${spec.id}]: evaluate_hazard not exported`);
      continue;
    }

    loadedPacks.push({
      id: spec.id,
      wasmSha256: actualSha,
      rules: sigEnvelope.payload.rules || spec.rules,
      evaluate: fn,
    });
  }

  if (tamperErrors.length > 0) {
    return {
      ok: false,
      packsLoaded: loadedPacks.length,
      perPackMaxMs: 0,
      totalExecMs: 0,
      coverage: coverageFor([]),
      findings: [],
      tamperErrors,
    };
  }

  const findings = [];
  let perPackMaxMs = 0;
  let totalExecMs = 0;

  for (const pack of loadedPacks) {
    const t0 = performance.now();
    for (const file of extracted) {
      const args = file.argsByPack[pack.id];
      if (!args) continue;
      const mask = Number(pack.evaluate(...args));
      if (mask !== 0) {
        for (const rule of pack.rules) {
          if ((mask & rule.bit) !== 0) {
            findings.push({
              packId: pack.id,
              wasmSha256: pack.wasmSha256,
              ruleId: rule.ruleId,
              severity: rule.severity,
              path: file.path,
              line: file.line,
              message: rule.message,
            });
          }
        }
      }
    }
    const elapsed = Math.round((performance.now() - t0) * 1000) / 1000;
    totalExecMs = Math.round((totalExecMs + elapsed) * 1000) / 1000;
    if (elapsed > perPackMaxMs) perPackMaxMs = elapsed;
  }

  return {
    ok: findings.length === 0 && tamperErrors.length === 0,
    packsLoaded: loadedPacks.length,
    perPackMaxMs,
    totalExecMs,
    coverage: coverageFor(loadedPacks),
    findings,
    tamperErrors,
  };
}
