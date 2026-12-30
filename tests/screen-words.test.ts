import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { screenRule, watchScreenWords } from '../electron/screen-words';

describe('schedules that wait for words on screen', () => {
  it('fires once when the words appear, and again only after they went away', () => {
    let now = 0;
    const look = screenRule({ id: 'words', pattern: 'build failed', mode: 'appeared' }, () => now);
    expect(look('Build passed')).toBeNull();
    expect(look('x Build failed y')).toBe('Build failed');
    now += 5000;
    expect(look('Build failed')).toBeNull();
    expect(look('')).toBeNull();
    expect(look('BUILD FAILED')).toBe('BUILD FAILED');
  });

  it('can wait for words to go away', () => {
    const look = screenRule({ id: 'words', pattern: 'Uploading', mode: 'disappeared' });
    expect(look('')).toBeNull();
    expect(look('Uploading')).toBeNull();
    expect(look('Done')).toBe('');
  });

  it('reports why it cannot read the screen, once, and is quiet after being stopped', async () => {
    const child = () => Object.assign(new EventEmitter(), { stdout: new PassThrough(), kill: vi.fn() });
    const blocked = vi.fn();
    const onTrigger = vi.fn();
    const first = child();
    const watch = { rule: { id: 'words', pattern: 'hi' }, onTrigger, onBlocked: blocked };
    await watchScreenWords('helper', watch, (() => first) as never);
    first.stdout.write('{"text":"hi there"}\n{"blocked":"No permission."}\n');
    await vi.waitFor(() => expect(blocked).toHaveBeenCalledWith('No permission.'));
    expect(onTrigger).toHaveBeenCalledWith('hi');
    first.emit('exit');
    expect(blocked).toHaveBeenCalledTimes(1);
    const second = child();
    const handle = await watchScreenWords('helper', watch, (() => second) as never);
    await handle.stop();
    second.emit('exit');
    expect(second.kill).toHaveBeenCalled();
    expect(blocked).toHaveBeenCalledTimes(1);
  });
});
