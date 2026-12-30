/** The colour and the short name an agent gets on the browser page it is working in. */

const WORKFLOW_MAX_LABEL = 32;

const WORKFLOW_PALETTE: readonly string[] = [
  '#0a84ff',
  '#ff375f',
  '#30d158',
  '#ff9f0a',
  '#bf5af2',
  '#40c8e0',
  '#ffd60a',
  '#ac8e68',
];

/** 32-bit FNV-1a over UTF-16 code units, matching Antigravity's overlayHash. */
function workflowHash(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function workflowColorHex(actorId: string, explicitIndex?: number): string {
  const n = WORKFLOW_PALETTE.length;
  const idx =
    explicitIndex !== undefined && Number.isInteger(explicitIndex)
      ? ((explicitIndex % n) + n) % n
      : workflowHash(actorId) % n;
  return WORKFLOW_PALETTE[idx] ?? '#0a84ff';
}

const DROP_FORMAT_RE = /[\p{Cf}\p{Co}\p{Cn}\p{Cs}]/gu;
const COLLAPSE_SPACE_RE = /[\p{Cc}\p{White_Space}]+/gu;

/** Display-safe single-line label capped at 32 code points. */
export function sanitizeWorkflowLabel(raw: string): string {
  const cleaned = raw.replace(DROP_FORMAT_RE, '').replace(COLLAPSE_SPACE_RE, ' ').trim();
  if (!cleaned) return 'agent';
  const points = [...cleaned];
  if (points.length <= WORKFLOW_MAX_LABEL) return cleaned;
  return points.slice(0, WORKFLOW_MAX_LABEL - 1).join('').trimEnd() + '…';
}
