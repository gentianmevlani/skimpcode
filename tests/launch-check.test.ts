import { expect, it } from 'vitest';
import { launchCheck } from '../electron/launch-check';

it('launch check: passes a ready page and names what is missing', async () => {
  const get = (html: string, picture = 200) => (async (_u: unknown, o?: RequestInit) => new Response(o?.method === 'HEAD' ? null : html, { status: o?.method === 'HEAD' ? picture : 200 })) as unknown as typeof fetch;
  const ready = `<html lang="en"><title>A</title><meta name="description" content="it's"><link rel="canonical" href="https://a.com"><meta property="og:title" content="A"><meta property="og:description" content="it's"><meta property="og:url" content="https://a.com"><meta property="og:image" content="https://a.com/p.png"><meta name="twitter:card" content="summary_large_image"><meta name="viewport" content="width=device-width">`;
  expect(await launchCheck('https://a.com', get(ready))).toEqual([]);
  expect(await launchCheck('https://a.com', get(ready, 404))).toEqual(['The share picture does not load.']);
  expect(await launchCheck('http://a.com', get('<html>'))).toHaveLength(6);
});
