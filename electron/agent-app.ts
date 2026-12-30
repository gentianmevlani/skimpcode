// What an agent's "start a SkimpCode session" asks for when it is about an app: one of the ready-made apps by name,
// or a new full-stack one. Anything else is an ordinary coding thread.
export interface AgentApp {
  /** What to build, or what to say in the thread when `starter` already exists. */
  readonly prompt: string;
  /** The ready-made app's slug. */
  readonly starter?: string;
}

const SHOW = String.raw`(?:scroll(?:ing)?\b|(?:walk|page|click|go|run)\s+(?:me\s+|us\s+|them\s+)?through\b|show(?:ing)?\s+(?:(?:it|that|this|them|everything)\s+off|off|(?:me|us|everyone|people)\s+around|around)\b|(?:give\s+(?:me|us|them)\s+a\s+)?tour\b)`;
/** "…then scroll through it and show it off": the agent walks through the running app itself. */
export const wantsShowOff = (request: string): boolean => new RegExp(String.raw`\b${SHOW}`, 'i').test(request);

const BUILD = String.raw`\b(?:build|make|create|generate|spin\s+up)(?:ing)?\b`;
const FULL_STACK = /\bfull[\s-]?stack\b|\bISL\b/i;
export const wantsFullStack = (request: string): boolean => FULL_STACK.test(request) && new RegExp(BUILD, 'i').test(request);

/** Spoken names come back split ("plumb line", "slab works"). */
const spoken = (name: string) => name.replace(/[^a-z0-9]/gi, '').split('').join(String.raw`[\s-]?`);
const OPEN = String.raw`\b(?:open|run|launch|start|load|show|demo|(?:bring|pull|fire|boot)\s+up)(?:\s+up)?\s+(?:the\s+|our\s+|my\s+)?`;

/** "build me Plumbline", "create the Plumbline app", "make an app like Plumbline": the whole request is the name. "a plumbline tracker" is something else. */
const COPY = String.raw`^\s*(?:please\s+)?${BUILD}\s+(?:(?:me|us)\s+)?(?:an?\s+(?:app\s+like|copy\s+of)\s+)?(?:the\s+|our\s+)?`;
const WHOLE = String.raw`(?:\s+app)?\s*(?:$|[.,;!]|\b(?:and|then)\b)`;

export function agentApp(request: string, starters: readonly { readonly slug: string; readonly name: string }[]): AgentApp | null {
  const ready = starters.find(({ name }) => new RegExp(String.raw`${OPEN}${spoken(name)}\b|${COPY}${spoken(name)}${WHOLE}`, 'i').test(request));
  if (ready) return { prompt: `Open ${ready.name}.`, starter: ready.slug };
  if (!wantsFullStack(request)) return null;
  const prompt = request
    .slice(request.search(new RegExp(BUILD, 'i')))
    .replace(new RegExp(String.raw`[\s,.;]*(?:\b(?:and|then|after\s+that)\b[\s,]*)*\b${SHOW}[\s\S]*$`, 'i'), '')
    .replace(/\s*\b(?:with|using)\s+(?:the\s+|our\s+|your\s+)?ISL(?:\s+(?:feature|contracts?|compiler|builder))?\b/gi, '')
    .replace(/\s*\b(?:in|inside|with)\s+skimp\s*code\b/gi, '')
    .trim();
  return { prompt };
}
