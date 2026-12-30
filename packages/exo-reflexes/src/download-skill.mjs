import { createHash } from 'node:crypto';
import { extractSteps, parseFrontmatter } from './absorb-plugin.mjs';
import { defineExoSkill, EXO_SKILL_SCHEMA } from './exo-skills.mjs';

const LIMIT = 128 * 1024;

function publicFile(raw) {
  const url = new URL(raw);
  const parts = url.pathname.slice(1).split('/');
  if (url.origin === 'https://github.com' && parts[2] === 'blob') parts.splice(2, 1);
  else if (url.origin !== 'https://raw.githubusercontent.com') throw new Error('Use a public GitHub file link.');
  if (url.username || url.password || url.search || url.hash || parts.length < 4 ||
      parts.some(s => !/^[\w.-]+$/.test(s)) || !/^(?:SKILL\.md|[\w.-]+\.json)$/i.test(parts.at(-1))) {
    throw new Error('Choose an ExoSkill JSON file or SKILL.md on GitHub.');
  }
  return 'https://raw.githubusercontent.com/' + parts.join('/');
}

// Only the reviewed text is installed. No repository checkout, scripts, hooks, or tool grants.
export async function downloadSkill(raw, load = fetch) {
  const source = publicFile(raw);
  const response = await load(source, { redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(15000) });
  if (!response.ok || !response.body) throw new Error(`GitHub download failed (HTTP ${response.status}).`);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > LIMIT) throw new Error('Skill exceeds 128 KB.');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  let rawSkill;
  if (/\.md$/i.test(source)) {
    const { meta, body } = parseFrontmatter(text);
    rawSkill = { skillId: meta.name || source.split('/').at(-2), summary: meta.description,
      steps: extractSteps(body).map(intent => ({ intent })) };
  } else {
    rawSkill = JSON.parse(text);
    if (rawSkill?.schema !== EXO_SKILL_SCHEMA) throw new Error('Expected islx.exo-skill/v1 JSON.');
  }
  if (!Array.isArray(rawSkill.steps) || rawSkill.steps.length < 2 || rawSkill.steps.length > 32) {
    throw new Error('Choose a procedural skill with 2–32 steps. Markdown needs numbered steps or Step headings.');
  }
  const skill = defineExoSkill(rawSkill);
  if (skill.maxPermissionScope !== 'propose_only' || !/^[a-zA-Z0-9][\w.-]{0,79}$/.test(skill.skillId) ||
      skill.summary.length > 1000 || skill.steps.some(s => !s.intent?.trim() || s.intent.length > 2000)) {
    throw new Error('Expected a propose-only skill with a short ID, summary and text instructions for every step.');
  }
  const digest = createHash('sha256').update(source).update('\0').update(text).digest('hex');
  return { id: `download/${digest}/${skill.skillId}`, source, name: skill.skillId,
    summary: skill.summary, steps: skill.steps.map(s => s.intent), version: skill.version };
}
