import assert from 'node:assert/strict';
import test from 'node:test';
import { MediaArena } from '../packages/compounding-multimodal/src/media-arena-and-types.mjs';
import { stageVisualWitness } from '../packages/compounding-multimodal/src/visual-witness.mjs';

// Vertical black/white split keeps the dHash unchanged when white becomes light grey.
function captureFrame(sequence, { shade = 255, outside = 0, widthPx = 32, dprMilli = 1000 } = {}) {
  const mediaArena = new MediaArena();
  const rgbaBytes = new Uint8Array(widthPx * 32 * 4);
  for (let i = 0; i < rgbaBytes.length; i += 4) {
    const x = (i / 4) % widthPx;
    const color = x < 12 ? 0 : x < 24 ? shade : outside;
    rgbaBytes.set([color, color, color, 255], i);
  }
  const { mediaSha256 } = mediaArena.putRasterRgba8({ rgbaBytes, widthPx, heightPx: 32, dprMilli });
  return {
    snapshotId: 'snapshot-1', captureSequence: sequence, pageUrl: 'https://example.com/board',
    mediaArena, mediaSha256,
    domControlSnapshot: {
      mediaSha256, selector: '#details', role: 'link', label: 'Details', id: 1,
      tag: 'a', destination: '/details', visible: true, exposed: true,
      cssBox: { xCssPx: 0, yCssPx: 0, widthCssPx: 24, heightCssPx: 24 },
    },
  };
}

test('B7 rechecks a live capture, allows unrelated pixel changes, and consumes before awaiting capture', async () => {
  let captures = 0;
  const staged = await stageVisualWitness(() => captureFrame(++captures, { outside: captures }));
  assert.equal(staged.ok, true);
  const [first, replay] = await Promise.all([staged.verify(), staged.verify()]);
  assert.match(first.targetDigest, /^[0-9a-f]{64}$/);
  assert.equal(first.ok, true);
  assert.equal(replay.reason, 'WITNESS_CONSUMED');
  assert.equal(captures, 2);
});

test('B7 refuses capture replay and independently recomputed pixel or binding drift', async () => {
  const cases = [
    [frame => { frame.captureSequence = 1; }, 'STALE_CAPTURE'],
    [frame => { frame.snapshotId = 'snapshot-2'; }, 'TARGET_CHANGED'],
    [frame => { frame.pageUrl += '?revision=2'; }, 'TARGET_CHANGED'],
    [frame => { frame.domControlSnapshot.destination = '/other'; }, 'TARGET_CHANGED'],
    [frame => { frame.domControlSnapshot.id = 2; }, 'TARGET_CHANGED'],
    [frame => { frame.domControlSnapshot.selector = '.other'; }, 'TARGET_CHANGED'],
    [frame => { frame.domControlSnapshot.role = 'button'; }, 'TARGET_CHANGED'],
    [frame => { frame.domControlSnapshot.label = 'Other details'; }, 'TARGET_CHANGED'],
    [frame => { frame.domControlSnapshot.cssBox.widthCssPx++; }, 'TARGET_CHANGED'],
    [frame => { Object.assign(frame, captureFrame(2, { widthPx: 33 })); }, 'TARGET_CHANGED'],
    [frame => { Object.assign(frame, captureFrame(2, { dprMilli: 1250 })); }, 'TARGET_CHANGED'],
    [frame => { Object.assign(frame, captureFrame(2, { shade: 250 })); }, 'TARGET_CHANGED'],
    [frame => { Object.assign(frame, captureFrame(2, { shade: 0 })); }, 'RASTER_REGION_VISUALLY_BLANK'],
    [frame => { frame.domControlSnapshot.exposed = false; }, 'DOM_ELEMENT_HIDDEN_OR_OCCLUDED'],
  ];
  for (const [change, reason] of cases) {
    let calls = 0;
    const staged = await stageVisualWitness(() => {
      const current = captureFrame(++calls);
      if (calls === 2) change(current);
      return current;
    });
    assert.deepEqual(await staged.verify(), { ok: false, code: 'VISUAL_WITNESS_DRIFT_REFUSED', reason });
    assert.equal((await staged.verify()).reason, 'WITNESS_CONSUMED');
  }
  const refused = await stageVisualWitness(() => captureFrame(1, { shade: 0 }));
  assert.equal(refused.ok, false);
  assert.equal(refused.verify, undefined);
});

test('B7 consumes the witness on capture failure and rejects missing DOM/frame correlation', async () => {
  const capture = captureFrame(1);
  let fresh = false;
  const staged = await stageVisualWitness(() => {
    if (fresh) throw new Error('capture disconnected');
    fresh = true;
    return capture;
  });
  assert.equal((await staged.verify()).reason, 'CAPTURE_FAILED');
  assert.equal((await staged.verify()).reason, 'WITNESS_CONSUMED');

  delete capture.domControlSnapshot.mediaSha256;
  assert.equal((await stageVisualWitness(() => capture)).ok, false);
});
