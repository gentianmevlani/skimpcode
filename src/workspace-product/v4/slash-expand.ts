function splitArgs(input: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let hasToken = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if ((ch === '"' || ch === "'") && !cur && input.indexOf(ch, i + 1) !== -1) {
      quote = ch;
      hasToken = true;
    } else if (/\s/.test(ch)) {
      if (hasToken) {
        out.push(cur);
        cur = '';
        hasToken = false;
      }
    } else {
      cur += ch;
      hasToken = true;
    }
  }
  if (hasToken) out.push(cur);
  return out;
}

const TOKEN = /\$ARGUMENTS|\$([1-9])(?!\d)/g;

/** `/name rest` becomes the command's prompt: `$ARGUMENTS` takes the rest, `$1`…`$9` its words (respecting quotes); with neither, the rest goes at the end. */
export function expandSlashCommand(prompt: string, commands: readonly { readonly name: string; readonly body: string }[]): string | null {
  const m = prompt.trim().match(/^\/([a-z0-9][a-z0-9_.:-]*)(?:\s+([\s\S]*))?$/i);
  if (!m) return null;
  const name = m[1]!.toLowerCase();
  const cmd = commands.find((c) => c.name.toLowerCase() === name);
  if (!cmd) return null;
  const args = (m[2] ?? '').trim();
  const words = args ? splitArgs(args) : [];
  const usesArgs = /\$ARGUMENTS|\$[1-9](?!\d)/.test(cmd.body);
  const out = cmd.body.replace(TOKEN, (tok, n?: string) => (tok === '$ARGUMENTS' ? args : words[Number(n) - 1] ?? ''));
  return usesArgs || !args ? out : `${out}\n\n${args}`;
}
