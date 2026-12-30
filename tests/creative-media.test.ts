import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { serveRecording } from '../electron/creative-media';

it('supports seeking, bounded reads and metadata probes for local media', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'recording-'));
  const file = join(dir, 'clip.webm');
  const read = (range?: string, method = 'GET') => serveRecording(file, new Request('islx-media://file/clip.webm', {
    method, headers: range ? { Range: range } : {},
  }));
  try {
    writeFileSync(file, '0123456789');
    const head = await read(undefined, 'HEAD');
    expect(head.body).toBeNull();
    expect(head.headers.get('Content-Length')).toBe('10');
    expect(head.headers.get('Content-Type')).toBe('video/webm');
    expect(await (await read()).text()).toBe('0123456789');
    for (const [range, bytes] of [['1-3', '123'], ['8-', '89'], ['-3', '789'], ['6-20', '6789']]) {
      const res = await read('bytes=' + range);
      expect(res.status).toBe(206);
      expect(res.headers.get('Content-Range')).toBe(`bytes ${bytes[0]}-${bytes.at(-1)}/10`);
      expect(res.headers.get('Content-Length')).toBe(String(bytes.length));
      expect(await res.text()).toBe(bytes);
    }
    for (const invalid of ['bytes=10-', 'bytes=3-2', 'bytes=-', 'bytes=1-3,4-5']) {
      expect((await read(invalid)).status).toBe(416);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
