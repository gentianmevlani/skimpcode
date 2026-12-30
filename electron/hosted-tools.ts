import type { IslxToolSession } from './workspace-host-ipc.js';

type Tool = IslxToolSession['tools'][number];
const lookup = 'islx_load_tools';
const core = new Set(['islx_resolve', 'islx_execute']);

// Only the hosted function-call loop can change its list between calls.
// CLI clients own their registry. Never change the MCP allowlist or infer permission here.
export function hostedTools(tools: readonly Tool[], request: string) {
  const available = new Set(tools.map((t) => t.function.name));
  const visible = new Set([...core].filter((name) => available.has(name)));
  const include = (...names: string[]) => names.forEach((name) => { if (available.has(name)) visible.add(name); });
  if (
    /\b(?:ui|ux|css|browser|screenshots?|web[ -]?pages?|landing page|layout|responsive|visual|dev server|frontend|front.end)\b/i.test(
      request,
    )
  )
    include('islx_browser', 'islx_app');
  if (/\bislx_test_app\b|\b(?:test|try|run) (?:the|this|my) app\b/i.test(request)) include('islx_test_app');
  if (/\b(?:images?|logos?|videos?|songs?|generate media|artwork|illustrations?)\b/i.test(request))
    include('islx_create');
  if (
    /\b(?:audit|vibecheck|security|review|architecture|routes?|assurance|exo|release|portfolio)\b/i.test(
      request,
    )
  )
    include('islx_vibecheck_audit', 'islx_exo_skill_run');
  if (/\b(?:simulat\w*|witness|spatial)\b/i.test(request)) include('islx_multimodal_witness');

  const optional = tools.filter((t) => !visible.has(t.function.name)).map((t) => t.function.name);
  const broad = /\b(?:end.to.end|full.stack|all tools|every tool|entire app|whole project)\b/i.test(request);
  // With only one tool left the lookup schema and a missed round can cost more.
  const defer = optional.length > 1 && !broad && !tools.some((t) => t.function.name === lookup);
  const loader: Tool = {
    type: 'function',
    function: {
      name: lookup,
      description: 'Add tools by name for the next call. Loads schemas only. Existing permissions apply.',
      parameters: {
        type: 'object',
        required: ['names'],
        properties: {
          names: { type: 'array', items: { type: 'string', enum: optional } },
        },
        additionalProperties: false,
      },
    },
  };
  return {
    list(lastToolRound: boolean): readonly Tool[] {
      if (!defer || lastToolRound || optional.every((name) => visible.has(name))) return tools;
      return [...tools.filter((t) => visible.has(t.function.name)), loader];
    },
    isLookup(name: string) {
      return defer && name === lookup;
    },
    validate(names: unknown) {
      return (
        Array.isArray(names) &&
        names.length > 0 &&
        names.length <= optional.length &&
        new Set(names).size === names.length &&
        names.every((name) => optional.includes(name)) &&
        names.some((name) => !visible.has(name))
      );
    },
    load(names: string[]) {
      include(...names);
      return { ok: true, text: 'Available next call: ' + names.join(', ') };
    },
  };
}
