/**
 * Marketplace service for the desktop app: browse installed Claude Code marketplaces, draft SkimpCode versions on demand,
 * keep verification records, and install items per project. The catalog is browsed, never routed: only what a
 * project installs (<project>/.islx/marketplace.json) reaches a model call.
 *
 * Local catalog plus explicit GitHub skill downloads. State under `stateDir`:
 *   marketplace/decisions.json      model classifications by content hash (fileDecisionStore)
 *   marketplace/verifications.json  results imported from absorb-verify.mjs --json, by listing id
 */
import { downloadSkill } from './download-skill.mjs';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, sep } from 'node:path';
import { absorbTree, knownCapabilityIds } from './absorb-plugin.mjs';
import { claudeCliModel, draftPrompt, draftSchema, fileDecisionStore, modelConvert, requestKey, SYSTEM } from './absorb-model.mjs';
import { CASES } from './absorb-verify.mjs';
import { HARD_CASES } from './absorb-verify-hard.mjs';

export const DEFAULT_MARKETPLACES_DIR = join(homedir(), '.claude', 'plugins', 'marketplaces');
const MARKDOWN = new Set(['skill', 'command', 'agent']);
const PROVEN = new Set(['ties', 'beats']);

const readJson = (p, fallback = null) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return fallback; } };
const writeJson = (p, value) => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(`${p}.tmp`, JSON.stringify(value, null, 2)); renameSync(`${p}.tmp`, p); };
const sha = (text) => createHash('sha256').update(text).digest('hex');
const real = (p) => { try { return realpathSync(p); } catch { return null; } };
const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };
const authorName = (a) => (typeof a === 'string' ? a : typeof a?.name === 'string' ? a.name : undefined);
const message = (err) => (err instanceof Error ? err.message : String(err));

/** The plugin folder an absorbed item came from (`source` is relative to the marketplace root). */
export function pluginDirOf(source) {
  return source.replace(/(?:^|\/)(?:skills\/[^/]+\/SKILL\.md|(?:commands|agents)\/[^/]+\.md|hooks\/hooks\.json|\.mcp\.json)$/, '');
}

export const listingId = (marketplace, item) => `${marketplace}/${item.pluginId}/${item.from}/${item.name}`;

const installsFile = (projectPath) => join(projectPath, '.islx', 'marketplace.json');

function checkProject(projectPath) {
  if (typeof projectPath !== 'string' || !isAbsolute(projectPath) || !isDir(projectPath)) throw new Error('Open a project folder first.');
  return projectPath;
}

/** What a project installed; [] when nothing is or the file is unreadable. */
export function readInstalls(projectPath) {
  const installs = readJson(installsFile(projectPath))?.installs;
  return Array.isArray(installs) ? installs : [];
}

/**
 * `--plugin-dir` flags for the original plugins a project installed, each folder once. marketplace.json lives in the
 * repo and can arrive with a clone, so a stored folder counts only if it really sits inside the installed marketplaces.
 */
export function pluginDirArgs(projectPath, marketplacesDir = DEFAULT_MARKETPLACES_DIR) {
  const base = real(marketplacesDir);
  if (!projectPath || !base) return [];
  const dirs = new Set();
  for (const i of readInstalls(projectPath)) {
    if (i.variant !== 'original' || typeof i.pluginDir !== 'string') continue;
    const dir = real(i.pluginDir);
    if (dir && dir.startsWith(base + sep) && isDir(dir)) dirs.add(dir);
  }
  return [...dirs].flatMap((d) => ['--plugin-dir', d]);
}

/**
 * The request names this item: `/name` anywhere, or the name as a phrase where each word may take a suffix
 * ("code-reviewer" matches "code review", "commit" matches "committed" but not "community").
 */
export function namesItem(request, name) {
  const text = String(request || '').toLowerCase();
  const n = String(name || '').toLowerCase();
  if (!n) return false;
  if (new RegExp(`(?:^|\\s)/${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s|$)`).test(text)) return true;
  const words = n.split(/[^a-z0-9]+/).filter(Boolean);
  if (!words.length) return false;
  // reviewer → review, hunters → hunt, simplifier → simplif(y); the root itself must stay 3+ letters.
  const stem = (w) => { const r = w.replace(/(?:ier|ers|er|ing|ed|s)$/, (m) => (m === 'ier' ? 'i' : '')); return r.length >= 3 ? r.replace(/i$/, '') : w; };
  return new RegExp(`\\b${words.map((w) => `${stem(w)}\\w*`).join('[\\s_-]+')}\\b`).test(text);
}

/**
 * The installed SkimpCode version this turn should follow, if the request names one. Only `islx` installs of this project
 * take part (the catalog never routes), first named wins, and the definition must still be a valid propose-only
 * ExoSkill. Returns the guidance to add to the prompt.
 */
export function routeInstalled(request, projectPath) {
  if (!projectPath) return null;
  for (const i of readInstalls(projectPath)) {
    const d = i.variant === 'islx' ? i.definition : null;
    if (!d || d.maxPermissionScope !== 'propose_only' || !Array.isArray(d.steps) || d.steps.length < 2) continue;
    const name = String(i.id).split('/').at(-1);
    // Downloaded guidance requires explicit invocation, never a fuzzy match on conversation text.
    const invoked = i.source ? String(request).trim().split(/\s+/, 1)[0].toLowerCase() === '/' + name.toLowerCase() : namesItem(request, name);
    if (!invoked) continue;
    const steps = d.steps.map((s, n) => `${n + 1}. ${s.intent}${s.capabilityId ? ` (SkimpCode capability: ${s.capabilityId})` : ''}`).join('\n');
    return {
      name: `marketplace:${i.id}`,
      label: `SkimpCode version: ${name}`,
      guidance: `\n\n## SkimpCode version: ${name}\nThis project installed the SkimpCode version of "${name}" (${d.summary || d.title}). Follow these steps in order where they serve the request above, and after each one say in one line what you did and what you found, so the run leaves a receipt. Stop and report if a step fails. It grants no permissions.\n\n${steps}`,
    };
  }
  return null;
}

/** What installing the original brings in: plugin-wide hooks and MCP servers, plus this item's scripts. */
function touchesOf(pluginDir, item) {
  const hooks = Object.keys(readJson(join(pluginDir, 'hooks', 'hooks.json'))?.hooks ?? {});
  const mcp = readJson(join(pluginDir, '.mcp.json')) ?? {};
  const servers = mcp.mcpServers ?? mcp;
  const mcpServers = Object.keys(servers);
  const remote = Object.values(servers).some((s) => s && (typeof s.url === 'string' || s.type === 'http' || s.type === 'sse'));
  return {
    scripts: Boolean(item.hasScripts) || existsSync(join(pluginDir, 'scripts')),
    hooks,
    mcpServers,
    ...(remote ? { network: true } : {}),
  };
}

const VERIFY_CASES = [...CASES, ...HARD_CASES];

/**
 * @param {{ stateDir: string, marketplacesDir?: string, model?: Function, capabilityIds?: string[] }} opts
 * `model` is only called by convert(); it defaults to the local claude CLI.
 */
export function createMarketplace({ stateDir, marketplacesDir = DEFAULT_MARKETPLACES_DIR, model, capabilityIds = knownCapabilityIds() }) {
  const dir = join(stateDir, 'marketplace');
  const decisionsPath = join(dir, 'decisions.json');
  const verificationsPath = join(dir, 'verifications.json');
  mkdirSync(dir, { recursive: true });
  const store = fileDecisionStore(decisionsPath);
  const inflight = new Map();
  const previews = new Map();
  let scan = null;

  // ponytail: one heuristic scan cached in memory; rescan only when asked (marketplaces change on plugin updates).
  function rescan() {
    const marketplaces = [];
    const entries = new Map();
    for (const name of isDir(marketplacesDir) ? readdirSync(marketplacesDir).filter((n) => !n.startsWith('.')).sort() : []) {
      const root = join(marketplacesDir, name);
      if (!isDir(root)) continue;
      let report;
      try { report = absorbTree(root); } catch (err) { marketplaces.push({ name, root, plugins: 0, remotePluginsSkipped: 0, error: message(err) }); continue; }
      marketplaces.push({ name, root, plugins: report.plugins, remotePluginsSkipped: report.remotePluginsSkipped });
      const listed = new Map((readJson(join(root, '.claude-plugin', 'marketplace.json'))?.plugins ?? []).map((p) => [p.name, p]));
      const manifests = new Map();
      for (const item of report.items) {
        const pluginDir = join(root, pluginDirOf(item.source));
        if (!manifests.has(pluginDir)) manifests.set(pluginDir, readJson(join(pluginDir, '.claude-plugin', 'plugin.json')) ?? {});
        const manifest = manifests.get(pluginDir);
        const entry = listed.get(item.pluginId) ?? {};
        const id = listingId(name, item);
        if (entries.has(id)) continue;
        entries.set(id, {
          id, marketplace: name, root, item, pluginDir,
          author: authorName(manifest.author) ?? authorName(entry.author),
          licence: manifest.license ?? entry.license,
          homepage: manifest.homepage ?? entry.homepage,
        });
      }
    }
    scan = { marketplaces, entries, scannedAt: new Date().toISOString() };
    return scan;
  }

  const current = () => scan ?? rescan();
  const request = (item, text) => ({ system: SYSTEM, prompt: draftPrompt({ name: item.name, from: item.from, text, capabilityIds }), schema: draftSchema(capabilityIds) });
  const readSource = (e) => { try { return readFileSync(join(e.root, e.item.source), 'utf8'); } catch { return null; } };
  const refuse = async () => { throw new Error('not converted yet'); };

  /** The item with its stored model decision applied, if one exists for the file as it is now. */
  async function decided(e) {
    if (!MARKDOWN.has(e.item.from)) return e.item;
    const text = readSource(e);
    if (text === null || !store.get(requestKey(request(e.item, text)))) return e.item;
    return modelConvert(e.item, text, { model: refuse, capabilityIds, store });
  }

  const records = () => readJson(verificationsPath, {})?.records ?? {};

  async function toListing(e, recs) {
    const item = await decided(e);
    // A skill, command or agent has an SkimpCode version only once the model classified it; hooks convert mechanically.
    const ready = !MARKDOWN.has(item.from) || Boolean(item.docClass);
    const kind = ready && item.status === 'converted' && (item.target === 'exoskill' || item.target === 'reflex') ? item.target : 'none';
    // A record counts only for the exact file it was made against; an edited file needs a new run.
    const text = readSource(e);
    const mine = (recs[e.id] ?? []).filter((r) => !r.sha || (text !== null && r.sha === sha(text)));
    const proven = mine.filter((r) => PROVEN.has(r.verdict)).at(-1);
    const verified = kind === 'exoskill' && Boolean(proven);
    const latest = verified ? proven : mine.at(-1);
    return {
      id: e.id,
      marketplace: e.marketplace,
      pluginId: item.pluginId,
      name: item.name,
      from: item.from,
      summary: item.summary ?? '',
      source: item.source,
      ...(e.author ? { author: e.author } : {}),
      ...(e.licence ? { licence: e.licence } : {}),
      ...(e.homepage ? { homepage: e.homepage } : {}),
      touches: touchesOf(e.pluginDir, item),
      original: { available: true },
      islx: {
        kind,
        status: ready ? item.status : 'not-converted',
        steps: kind === 'exoskill' ? item.definition.steps.map((s) => ({ stepId: s.stepId, intent: s.intent, ...(s.capabilityId ? { capabilityId: s.capabilityId } : {}) })) : [],
        assurance: verified ? 'VERIFIED_EQUIVALENT' : 'UNVERIFIED',
        ...(latest ? { verification: { original: latest.original, islx: latest.islx, verdict: latest.verdict, model: latest.model, at: latest.at } } : {}),
        classCached: Boolean(item.classCached),
        ...(item.docClass ? { docClass: item.docClass } : {}),
        ...(item.classVotes ? { classVotes: item.classVotes } : {}),
        ...(ready && item.reason ? { reason: item.reason } : {}),
      },
    };
  }

  async function find(id) {
    const e = current().entries.get(id);
    if (!e) throw new Error(`No marketplace item ${JSON.stringify(id)}.`);
    return e;
  }

  return {
    async previewDownload(url) {
      try {
        const skill = await downloadSkill(url);
        if (previews.size >= 20) previews.delete(previews.keys().next().value);
        previews.set(skill.id, skill);
        return { ok: true, skill };
      } catch (err) {
        return { ok: false, error: message(err) };
      }
    },

    async listCatalog({ rescan: again = false } = {}) {
      const s = again ? rescan() : current();
      const recs = records();
      const listings = [];
      for (const e of s.entries.values()) listings.push(await toListing(e, recs));
      return { marketplaces: s.marketplaces, listings, scannedAt: s.scannedAt };
    },

    /** Draft the SkimpCode version with the model (majority of 3, cached by content hash). One run per id at a time. */
    convert(id) {
      if (inflight.has(id)) return inflight.get(id);
      const run = (async () => {
        try {
          const e = await find(id);
          if (!MARKDOWN.has(e.item.from)) return { ok: false, error: 'Only skills, commands and agents are converted with the model.' };
          const text = readSource(e);
          if (text === null) return { ok: false, error: `Cannot read ${e.item.source}.` };
          await modelConvert(e.item, text, { model: model ?? (model = claudeCliModel()), capabilityIds, store });
          return { ok: true, listing: await toListing(e, records()) };
        } catch (err) {
          return { ok: false, error: message(err) };
        } finally {
          inflight.delete(id);
        }
      })();
      inflight.set(id, run);
      return run;
    },

    /**
     * Takes what `absorb-verify.mjs --json` prints and files each case under its listing (same plugin and source
     * file as the verify case). Cases without scores (e.g. "no SkimpCode version") and unknown cases are not recorded.
     */
    importVerification(results, { model: runModel, marketplace = 'claude-plugins-official' } = {}) {
      const list = Array.isArray(results) ? results : Array.isArray(results?.results) ? results.results : null;
      if (!list) return { ok: false, error: 'Expected the JSON absorb-verify.mjs --json prints.' };
      const all = records();
      const entries = [...current().entries.values()];
      const imported = [];
      const skipped = [];
      const at = new Date().toISOString();
      for (const r of list) {
        const c = VERIFY_CASES.find((x) => x.name === r?.name);
        if (!c || typeof r.original !== 'string' || typeof r.islx !== 'string' || typeof r.verdict !== 'string') { skipped.push(String(r?.name)); continue; }
        const plugin = basename(c.plugin);
        // The verify cases ran against one marketplace; a copy of the plugin elsewhere is not the same thing.
        const hits = entries.filter((e) => e.marketplace === marketplace && e.item.pluginId === plugin && e.item.source === c.source);
        if (!hits.length) { skipped.push(r.name); continue; }
        for (const e of hits) {
          const text = readSource(e);
          (all[e.id] ??= []).push({ case: r.name, original: r.original, islx: r.islx, verdict: r.verdict, model: runModel ?? results?.model ?? 'unknown', at, ...(text !== null ? { sha: sha(text) } : {}) });
          imported.push({ id: e.id, case: r.name, verdict: r.verdict });
        }
      }
      writeJson(verificationsPath, { records: all });
      return { ok: true, imported, skipped };
    },

    async install(projectPath, id, variant) {
      try {
        checkProject(projectPath);
        if (variant !== 'original' && variant !== 'islx') throw new Error('Variant must be "original" or "islx".');
        const preview = previews.get(id);
        const entry = { id, variant, installedAt: new Date().toISOString() };
        if (preview) {
          if (variant !== 'islx') throw new Error('Downloaded skills support guidance only.');
          entry.source = preview.source;
          entry.definition = {
            skillId: preview.name, summary: preview.summary, version: preview.version, maxPermissionScope: 'propose_only',
            steps: preview.steps.map((intent, n) => ({ stepId: 's' + (n + 1), intent })),
          };
        } else {
          const e = await find(id);
          if (variant === 'islx') {
            const item = await decided(e);
            const listing = await toListing(e, records());
            if (listing.islx.kind === 'none') throw new Error('This item has no SkimpCode version yet.');
            entry.definition = item.definition;
          } else {
            entry.pluginDir = e.pluginDir;
          }
        }
        if (preview && readInstalls(projectPath).some(i => i.id !== id && i.id.split('/').at(-1)?.toLowerCase() === preview.name.toLowerCase())) {
          throw new Error('That command is already installed. Remove it before installing another version.');
        }
        const installs = [...readInstalls(projectPath).filter((i) => i.id !== id), entry];
        writeJson(installsFile(projectPath), { installs });
        return { ok: true, installs };
      } catch (err) {
        return { ok: false, error: message(err) };
      }
    },

    uninstall(projectPath, id) {
      try {
        checkProject(projectPath);
        const installs = readInstalls(projectPath).filter((i) => i.id !== id);
        writeJson(installsFile(projectPath), { installs });
        return { ok: true, installs };
      } catch (err) {
        return { ok: false, error: message(err) };
      }
    },

    listInstalled(projectPath) {
      try {
        return { ok: true, installs: readInstalls(checkProject(projectPath)) };
      } catch (err) {
        return { ok: false, error: message(err) };
      }
    },
  };
}
