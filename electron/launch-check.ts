/** Opens your page as a stranger would and lists what to fix before you share it. */
export async function launchCheck(address: string, get: typeof fetch = fetch): Promise<string[]> {
  const url = new URL(address);
  const problems: string[] = [];
  const need = (ok: unknown, problem: string) => { if (!ok) problems.push(problem); };
  need(url.protocol === 'https:', 'The address is not https.');
  const response = await get(url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) return [...problems, `The page answers ${response.status}.`];
  const html = await response.text();
  const meta = (name: string) => {
    const tag = (html.match(/<meta\b[^>]*>/gi) ?? []).find((t) => new RegExp(`(?:name|property)=["']?${name}["'\\s>]`, 'i').test(t));
    return /content=(?:"([^"]*)"|'([^']*)')/i.exec(tag ?? '')?.slice(1).find(Boolean) ?? '';
  };
  const title = /<title[^>]*>([^<]*)/i.exec(html)?.[1]?.trim() ?? '';
  need(title && title.length <= 65, title ? 'The title is over 65 characters, so search results cut it.' : 'There is no title.');
  need(meta('description'), 'There is no description for search results.');
  need(meta('viewport'), 'There is no viewport tag, so phones show a shrunken page.');
  need(/<html[^>]*\blang=/i.test(html), 'The page does not say its language.');
  need(!/noindex/i.test(meta('robots')), 'The page asks search engines to stay away.');
  const image = meta('og:image');
  if (!image) problems.push('There is no share picture (og:image).');
  else need((await get(new URL(image, url), { method: 'HEAD', signal: AbortSignal.timeout(10_000) }).catch(() => null))?.ok, 'The share picture does not load.');
  return problems;
}
