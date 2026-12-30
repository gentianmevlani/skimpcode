/** `/name rest` becomes the command's prompt: `$ARGUMENTS` takes the rest, `$1`…`$9` its words; with neither, the rest goes at the end. */
export function expandSlashCommand(prompt: string, commands: readonly { readonly name: string; readonly body: string }[]): string | null {
  const m = prompt.trim().match(/^\/([a-z0-9][a-z0-9_.:-]*)(?:\s+([\s\S]*))?$/i);
  if (!m) return null;
  const cmd = commands.find(c => c.name === m[1]!.toLowerCase());
  if (!cmd) return null;
  const args = (m[2] ?? '').trim();
  const words = args ? args.split(/\s+/) : [];
  const usesArgs = /\$ARGUMENTS|\$[1-9]/.test(cmd.body);
  const out = cmd.body.replace(/\$ARGUMENTS/g, args).replace(/\$([1-9])/g, (_, n: string) => words[Number(n) - 1] ?? '');
  return usesArgs || !args ? out : `${out}\n\n${args}`;
}
