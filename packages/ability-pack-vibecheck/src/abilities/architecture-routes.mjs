/**
 * Ability 2: `vibecheck.architecture_routes` (`deterministic`, `read_only`)
 *
 * Extracts confirmed routes (Next.js App/Pages, Express/HTTP handlers, Electron IPC surfaces)
 * and Prisma/Drizzle/SQL data models with file+line evidence (`confirmed` vs `inferred` provenance).
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { sha256Hex } from '../pack-schema.mjs';
import { SOURCE_FILE_RE, walkRepositoryFiles } from '../repo-walk.mjs';

const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

function lineNumberAt(text, charIndex) {
  if (charIndex <= 0) return 1;
  let line = 1;
  for (let i = 0; i < charIndex && i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function nextSegmentToUrl(seg) {
  if (seg.startsWith('(') && seg.endsWith(')')) return '';
  if (seg.startsWith('@') || seg.startsWith('_')) return null;
  return seg;
}

function nextUrlFromDir(dir) {
  const parts = [];
  for (const seg of dir.split('/').filter(Boolean)) {
    const u = nextSegmentToUrl(seg);
    if (u === null) return null;
    if (u) parts.push(u);
  }
  return `/${parts.join('/')}`;
}

function extractNextRoutes(root, files) {
  const out = [];
  for (const rel of files) {
    const appMatch = /^(?:.+?\/)?(?:src\/)?app\/(?:(.*)\/)?(page|route|layout)\.(?:[cm]?[jt]sx?|mdx)$/.exec(rel);
    if (appMatch) {
      const url = nextUrlFromDir(appMatch[1] || '');
      if (url === null) continue;
      const rawKind = appMatch[2];
      const kind = rawKind === 'route' ? 'api' : rawKind;
      let methods = [];
      let line = 1;
      if (rawKind === 'route') {
        try {
          const text = readFileSync(join(root, rel), 'utf8');
          for (const m of HTTP_METHODS) {
            const re = new RegExp(`export\\s+(?:async\\s+)?(?:function\\s+${m}\\b|const\\s+${m}\\b)|export\\s*\\{[^}]*\\b${m}\\b`);
            const hit = re.exec(text);
            if (hit) {
              methods.push(m);
              if (line === 1) line = lineNumberAt(text, hit.index);
            }
          }
        } catch {
          methods = [];
        }
      }
      out.push({
        framework: 'nextjs',
        router: 'app',
        kind,
        path: url,
        methods,
        file: rel,
        line,
        status: 'confirmed',
        evidence: [{ file: rel, line }],
      });
      continue;
    }

    const pagesMatch = /^(?:.+?\/)?(?:src\/)?pages\/(.+)\.(?:[cm]?[jt]sx?|mdx)$/.exec(rel);
    if (pagesMatch) {
      const name = pagesMatch[1];
      if (/^_(?:app|document|error)$/.test(name) || /\.(?:test|spec)$/.test(name)) continue;
      const isApi = name === 'api' || name.startsWith('api/');
      const cleaned = `/${name.replace(/\/?index$/, '')}`;
      out.push({
        framework: 'nextjs',
        router: 'pages',
        kind: isApi ? 'api' : 'page',
        path: cleaned === '/' ? '/' : cleaned.replace(/\/$/, ''),
        methods: [],
        file: rel,
        line: 1,
        status: 'confirmed',
        evidence: [{ file: rel, line: 1 }],
      });
      continue;
    }

    if (/^(?:.+?\/)?(?:src\/)?middleware\.[cm]?[jt]s$/.test(rel)) {
      out.push({
        framework: 'nextjs',
        router: 'app',
        kind: 'middleware',
        path: '/*',
        methods: [],
        file: rel,
        line: 1,
        status: 'confirmed',
        evidence: [{ file: rel, line: 1 }],
      });
    }
  }
  return out;
}

function extractExpressAndHttpRoutes(root, files) {
  const out = [];
  const methodList = HTTP_METHODS.map((m) => m.toLowerCase()).join('|');
  const expressLiteralRe = new RegExp(
    `\\b([a-zA-Z_$][\\w$]*)\\.(${methodList}|all|use)\\(\\s*(['"\`])([^'"\`]+)\\3`,
    'g',
  );
  const fastifyRouteRe = /\bfastify\.route\(\s*\{[\s\S]{0,200}?method\s*:\s*['"`]([A-Z]+)['"`][\s\S]{0,200}?url\s*:\s*['"`]([^'"`]+)['"`]/g;
  const httpUrlCheckRe = /\breq\.url\s*===\s*(['"`])([^'"`]+)\1/g;

  for (const rel of files) {
    if (!SOURCE_FILE_RE.test(rel)) continue;
    let text;
    try {
      text = readFileSync(join(root, rel), 'utf8');
    } catch {
      continue;
    }

    for (const m of text.matchAll(expressLiteralRe)) {
      const receiver = m[1].toLowerCase();
      const verb = m[2].toUpperCase();
      const routePath = m[4];
      if (!routePath.startsWith('/')) continue;
      if (receiver === 'console' || receiver === 'math' || receiver === 'object' || receiver === 'array') continue;
      const line = lineNumberAt(text, m.index);
      const isLiteralStatic = !routePath.includes('${');
      out.push({
        framework: 'express/http',
        router: verb === 'USE' ? 'middleware' : 'router',
        kind: verb === 'USE' ? 'middleware' : 'api',
        path: routePath,
        methods: verb === 'USE' ? ['USE'] : [verb],
        file: rel,
        line,
        status: isLiteralStatic ? 'confirmed' : 'inferred',
        evidence: [{ file: rel, line }],
      });
    }

    for (const m of text.matchAll(fastifyRouteRe)) {
      const line = lineNumberAt(text, m.index);
      out.push({
        framework: 'fastify',
        router: 'router',
        kind: 'api',
        path: m[2],
        methods: [m[1].toUpperCase()],
        file: rel,
        line,
        status: 'confirmed',
        evidence: [{ file: rel, line }],
      });
    }

    if (/createServer\b/.test(text)) {
      for (const m of text.matchAll(httpUrlCheckRe)) {
        const line = lineNumberAt(text, m.index);
        out.push({
          framework: 'node-http',
          router: 'http',
          kind: 'api',
          path: m[2],
          methods: [],
          file: rel,
          line,
          status: 'inferred',
          evidence: [{ file: rel, line }],
        });
      }
    }
  }
  return out;
}

function extractElectronIpc(root, files) {
  const channels = [];
  const ipcRe = /\b(ipcMain|ipcRenderer)\.(handle|on|once|invoke|send|sendSync)\(\s*(['"`])([^'"`]+)\3/g;
  const bridgeRe = /\bcontextBridge\.exposeInMainWorld\(\s*(['"`])([^'"`]+)\1/g;

  for (const rel of files) {
    if (!SOURCE_FILE_RE.test(rel)) continue;
    let text;
    try {
      text = readFileSync(join(root, rel), 'utf8');
    } catch {
      continue;
    }

    for (const m of text.matchAll(ipcRe)) {
      const target = m[1];
      const op = m[2];
      const channel = m[4];
      const line = lineNumberAt(text, m.index);
      const isMain = target === 'ipcMain';
      channels.push({
        channel,
        role: isMain ? 'handler' : 'caller',
        direction: `${isMain ? 'main' : 'renderer'}_${op}`,
        file: rel,
        line,
        status: 'confirmed',
        evidence: [{ file: rel, line }],
      });
    }

    for (const m of text.matchAll(bridgeRe)) {
      const line = lineNumberAt(text, m.index);
      channels.push({
        channel: m[2],
        role: 'preload_bridge',
        direction: 'expose_in_main_world',
        file: rel,
        line,
        status: 'confirmed',
        evidence: [{ file: rel, line }],
      });
    }
  }

  return channels.sort((a, b) => a.channel.localeCompare(b.channel) || a.file.localeCompare(b.file) || a.line - b.line);
}

function extractPrismaModels(root, files) {
  const models = [];
  for (const rel of files) {
    if (!/(?:^|\/)schema\.prisma$/.test(rel)) continue;
    let text;
    try {
      text = readFileSync(join(root, rel), 'utf8');
    } catch {
      continue;
    }
    const modelNames = new Set([...text.matchAll(/^model\s+(\w+)\s*\{/gm)].map((m) => m[1]));
    for (const m of text.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
      const fields = [];
      const relations = [];
      for (const rawLine of m[2].split('\n')) {
        const trimmed = rawLine.trim();
        if (!trimmed || trimmed.startsWith('@@') || trimmed.startsWith('//')) continue;
        const fm = /^(\w+)\s+(\w+)(\[\])?(\?)?/.exec(trimmed);
        if (!fm) continue;
        fields.push(fm[1]);
        if (modelNames.has(fm[2])) {
          relations.push({ field: fm[1], to: fm[2] });
        }
      }
      const line = lineNumberAt(text, m.index);
      models.push({
        orm: 'prisma',
        name: m[1],
        fields,
        relations,
        file: rel,
        line,
        status: 'confirmed',
        evidence: [{ file: rel, line }],
      });
    }
  }
  return models;
}

function extractDrizzleModels(root, files) {
  const models = [];
  const tableRe = /(?:export\s+)?const\s+(\w+)\s*=\s*(pgTable|mysqlTable|sqliteTable)\(\s*(['"`])([\w.-]+)\3\s*,\s*\{([\s\S]*?)\n\}\s*\)/g;
  for (const rel of files) {
    if (!SOURCE_FILE_RE.test(rel)) continue;
    let text;
    try {
      text = readFileSync(join(root, rel), 'utf8');
    } catch {
      continue;
    }
    if (!/drizzle-orm\/(?:pg|mysql|sqlite)-core/.test(text) && !/\b(?:pgTable|mysqlTable|sqliteTable)\(/.test(text)) {
      continue;
    }
    for (const m of text.matchAll(tableRe)) {
      const body = m[5];
      const fields = [...body.matchAll(/^\s*(\w+)\s*:/gm)].map((x) => x[1]);
      const relations = [...body.matchAll(/^\s*(\w+)\s*:[^\n]*?\.references\(\s*\(\)\s*=>\s*(\w+)\./gm)].map((x) => ({
        field: x[1],
        to: x[2],
      }));
      const line = lineNumberAt(text, m.index);
      models.push({
        orm: 'drizzle',
        name: m[4],
        symbol: m[1],
        fields,
        relations,
        file: rel,
        line,
        status: 'confirmed',
        evidence: [{ file: rel, line }],
      });
    }
  }
  return models;
}

function extractSqlModels(root, files) {
  const models = [];
  const createTableRe = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:["`[\w.]+\.)?["`[]?([A-Za-z_][\w]*)["`\]]?\s*\(([\s\S]*?)\)\s*;/gi;
  for (const rel of files) {
    if (!/\.sql$/i.test(rel)) continue;
    let text;
    try {
      text = readFileSync(join(root, rel), 'utf8');
    } catch {
      continue;
    }
    for (const m of text.matchAll(createTableRe)) {
      const tableName = m[1];
      const body = m[2];
      const fields = [];
      const relations = [];
      for (const lineRaw of body.split('\n')) {
        const clean = lineRaw.trim().replace(/,$/, '');
        if (!clean || clean.startsWith('--')) continue;
        if (/^(?:PRIMARY|FOREIGN|UNIQUE|CHECK|CONSTRAINT)\b/i.test(clean)) {
          const fk = /FOREIGN\s+KEY\s*\(\s*["`[]?(\w+)["`\]]?\s*\)\s*REFERENCES\s+["`[]?(\w+)["`\]]?/i.exec(clean);
          if (fk) relations.push({ field: fk[1], to: fk[2] });
          continue;
        }
        const col = /^["`[]?([A-Za-z_][\w]*)["`\]]?\s+[A-Z]/i.exec(clean);
        if (col) {
          fields.push(col[1]);
          const inlineRef = /REFERENCES\s+["`[]?(\w+)["`\]]?/i.exec(clean);
          if (inlineRef) relations.push({ field: col[1], to: inlineRef[1] });
        }
      }
      const line = lineNumberAt(text, m.index);
      models.push({
        orm: 'sql',
        name: tableName,
        fields,
        relations,
        file: rel,
        line,
        status: 'confirmed',
        evidence: [{ file: rel, line }],
      });
    }
  }
  return models;
}

function resolveLocalImportTarget(root, fromRel, spec) {
  if (!spec.startsWith('./') && !spec.startsWith('../')) return true;
  const base = posix.normalize(posix.join(posix.dirname(fromRel), spec));
  const candidates = [
    base,
    `${base}.js`,
    `${base}.mjs`,
    `${base}.cjs`,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.jsx`,
    `${base}/index.js`,
    `${base}/index.mjs`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
  ];
  return candidates.some((rel) => existsSync(join(root, rel)));
}

function detectBrokenRoutes(root, routes, ipcChannels, codeGraph) {
  const broken = [];
  const routeFiles = new Set([
    ...routes.map((r) => r.file),
    ...ipcChannels.map((c) => c.file),
  ]);

  if (codeGraph?.unresolvedImports?.length) {
    for (const u of codeGraph.unresolvedImports) {
      if (routeFiles.has(u.from)) {
        broken.push({
          kind: 'broken_route_import',
          file: u.from,
          line: u.line,
          specifier: u.specifier,
          message: `Route/IPC file "${u.from}" imports missing local target "${u.specifier}"`,
        });
      }
    }
  } else {
    const importRe = /(?:import\s+(?:[\s\S]*?\s+from\s+)?|require\()\s*(['"])(\.\.?\/[^'"]+)\1/g;
    for (const file of routeFiles) {
      let text;
      try {
        text = readFileSync(join(root, file), 'utf8');
      } catch {
        continue;
      }
      for (const m of text.matchAll(importRe)) {
        const spec = m[2];
        if (!resolveLocalImportTarget(root, file, spec)) {
          broken.push({
            kind: 'broken_route_import',
            file,
            line: lineNumberAt(text, m.index),
            specifier: spec,
            message: `Route/IPC file "${file}" imports missing local target "${spec}"`,
          });
        }
      }
    }
  }

  // Flag renderer IPC invocations that have no matching ipcMain handler
  const handledIpc = new Set(ipcChannels.filter((c) => c.role === 'handler').map((c) => c.channel));
  for (const ch of ipcChannels) {
    if (ch.role === 'caller' && !handledIpc.has(ch.channel)) {
      broken.push({
        kind: 'unhandled_ipc_channel',
        file: ch.file,
        line: ch.line,
        specifier: ch.channel,
        message: `Renderer invokes IPC channel "${ch.channel}" with no confirmed ipcMain handler`,
      });
    }
  }

  return broken.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.kind.localeCompare(b.kind));
}

export async function runVibecheckArchitectureRoutes(input = {}) {
  const { repoRoot, ignoreDirs = [] } = input;
  const codeGraph = input.codeGraph || input.code_graphResult || input.upstreamOutputs?.['vibecheck.code_graph'] || null;
  const walked = walkRepositoryFiles(repoRoot, { ignoreDirs });

  const routes = [
    ...extractNextRoutes(walked.root, walked.files),
    ...extractExpressAndHttpRoutes(walked.root, walked.files),
  ].sort((a, b) => a.path.localeCompare(b.path) || a.file.localeCompare(b.file) || a.line - b.line);

  const ipcChannels = extractElectronIpc(walked.root, walked.files);

  const models = [
    ...extractPrismaModels(walked.root, walked.files),
    ...extractDrizzleModels(walked.root, walked.files),
    ...extractSqlModels(walked.root, walked.files),
  ].sort((a, b) => a.name.localeCompare(b.name) || a.file.localeCompare(b.file) || a.line - b.line);

  // Inferred route-to-model links (strictly marked `inferred`)
  const inferredBindings = [];
  for (const r of routes) {
    const segs = r.path.toLowerCase().split('/').filter(Boolean);
    for (const model of models) {
      const mLower = model.name.toLowerCase();
      if (segs.some((s) => s === mLower || s === `${mLower}s` || s === `${mLower}es`)) {
        inferredBindings.push({
          route: r.path,
          model: model.name,
          status: 'inferred',
          evidence: [...r.evidence, ...model.evidence],
        });
      }
    }
  }

  const brokenRoutes = detectBrokenRoutes(walked.root, routes, ipcChannels, codeGraph);

  const confirmedCount =
    routes.filter((r) => r.status === 'confirmed').length +
    ipcChannels.filter((c) => c.status === 'confirmed').length +
    models.filter((m) => m.status === 'confirmed').length;
  const inferredCount =
    routes.filter((r) => r.status === 'inferred').length +
    ipcChannels.filter((c) => c.status === 'inferred').length +
    models.filter((m) => m.status === 'inferred').length +
    inferredBindings.length;

  const evidence = [
    ...routes.flatMap((r) => r.evidence),
    ...ipcChannels.flatMap((c) => c.evidence),
    ...models.flatMap((m) => m.evidence),
  ];

  const coreOutput = {
    repoRoot: walked.root,
    routes,
    ipcChannels,
    models,
    inferredBindings,
    brokenRoutes,
    provenanceSummary: {
      confirmed: confirmedCount,
      inferred: inferredCount,
    },
    evidence,
    tokensUsed: 0,
    inferenceCalls: 0,
  };

  return {
    ...coreOutput,
    evidenceHash: sha256Hex(coreOutput),
  };
}
