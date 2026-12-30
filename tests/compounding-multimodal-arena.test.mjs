import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { MediaArena } from '../packages/compounding-multimodal/src/media-arena-and-types.mjs';

test('arena binds capture metadata and measures exactly the pixels in a half-open crop', () => {
  const arena = new MediaArena();
  const rgbaBytes = Uint8Array.from([
    0, 0, 0, 255, 255, 255, 255, 255,
    255, 255, 255, 255, 0, 0, 0, 255,
  ]);
  const capture = { rgbaBytes, widthPx: 2, heightPx: 2, proceduralFixtureSeed: 'test' };
  const ref = arena.putRasterRgba8(capture);
  assert.equal(arena.putRasterRgba8(capture), ref);
  assert.equal(arena.size, 1);
  const retina = arena.putRasterRgba8({ ...capture, dprMilli: 2000 });
  assert.equal(retina.payloadSha256, ref.payloadSha256);
  assert.notEqual(retina.mediaSha256, ref.mediaSha256);
  assert.equal(ref.publicationScope, 'WORKSPACE_LOCAL');
  assert.equal(ref.publicationCleared, false);
  assert.throws(() => ref.metadataMarkers.push('fake'), TypeError);
  rgbaBytes.fill(0);
  const crop = arena.computeRegionStats(ref.mediaSha256, { xPx: 1, widthPx: 1 });
  const expected = Buffer.from([255, 255, 255, 255, 0, 0, 0, 255]);
  assert.equal(crop.patchSha256, createHash('sha256').update(expected).digest('hex'));
  assert.equal(crop.meanLumaU1e6, 500_000);
  assert.equal(crop.peakContrastMilli, 21_000);
  for (const region of [{ xPx: -1 }, { widthPx: 0 }, { yPx: NaN }, { xPx: 0.1 }, { heightPx: 3 }]) {
    assert.equal(arena.computeRegionStats(ref.mediaSha256, region).code, 'MEDIA_REGION_OUT_OF_BOUNDS');
  }
  const transparent = arena.putRasterRgba8(capture);
  assert.equal(arena.computeRegionStats(transparent.mediaSha256).code, 'MEDIA_REGION_UNCOMPOSITED');
  assert.throws(() => arena.putRasterRgba8({ ...capture, colorSpace: 'display-p3' }), /sRGB/);
});

test('PCM statistics use exact sample frames and little-endian bytes even at odd offsets', () => {
  const arena = new MediaArena();
  const raw = Uint8Array.of(9, 0, 0, 0, 128, 0, 0).subarray(1);
  const ref = arena.putAudioPcm16({ pcm16Samples: raw });
  assert.equal(arena.putAudioPcm16({ pcm16Samples: Int16Array.of(0, -32768, 0) }), ref);
  raw.fill(0);
  const stats = arena.computeAudioStats(ref.mediaSha256);
  assert.equal(stats.peakAmplitude, 32_768);
  assert.equal(stats.leadingSilenceFlicks, 14_700);
  assert.equal(stats.trailingSilenceFlicks, 14_700);
  assert.equal(stats.durationFlicks, 44_100);
  assert.equal(stats.rmsAmplitude, 18_918);
  assert.equal('integratedMilliLufs' in stats, false);
  assert.equal('truePeakMilliDbtp' in stats, false);
  assert.throws(() => arena.putAudioPcm16({ pcm16Samples: raw.subarray(1) }), /complete/);
});
