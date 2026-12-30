import { sha256Hex } from '../../../islx-agent-runtime/src/crypto-canon.mjs';
import { createUiDualSensorExtractor } from './epistemic-multimodal-graph.mjs';

const extractor = createUiDualSensorExtractor({ extractorId: 'islx/b7-target-patch' });

function refused(reason) {
  return { ok: false, code: 'VISUAL_WITNESS_DRIFT_REFUSED', reason };
}

async function observe(capture) {
  try {
    const { snapshotId, pageUrl, captureSequence, domControlSnapshot: target, mediaArena, mediaSha256 } = await capture();
    if (![snapshotId, pageUrl, target?.role, target?.selector].every(
      value => typeof value === 'string' && value.trim().length > 0,
    ) || !URL.canParse(pageUrl) || !Number.isSafeInteger(captureSequence) || captureSequence < 0) {
      return refused('INVALID_TARGET_BINDING');
    }
    const { id, tag, hint, label, destination, href, role, selector } = target;
    if ((id != null && typeof id !== 'string' && !Number.isSafeInteger(id)) ||
        [tag, hint, label, destination, href].some(value => value != null && typeof value !== 'string')) {
      return refused('INVALID_TARGET_BINDING');
    }
    const measured = extractor.extract({ mediaArena, mediaSha256, domControlSnapshot: target });
    if (!measured.ok) return refused(measured.subcode ?? measured.code);
    const { patchSha256, patchDHash64Hex } = measured.observation;
    if (!/^[0-9a-f]{64}$/.test(patchSha256) || !/^[0-9a-f]{16}$/.test(patchDHash64Hex)) {
      return refused('MISSING_PATCH_DIGEST');
    }
    const { widthPx, heightPx, dprMilli, colorSpace } = mediaArena.getRef(mediaSha256);
    const { xCssPx, yCssPx, widthCssPx, heightCssPx } = target.cssBox;
    const targetDigest = sha256Hex({
      snapshotId, pageUrl, role, selector, id, tag, hint, label, destination, href,
      widthPx, heightPx, dprMilli, colorSpace, xCssPx, yCssPx, widthCssPx, heightCssPx,
      patchSha256, patchDHash64Hex,
    });
    return { ok: true, targetDigest, captureSequence };
  } catch {
    return refused('CAPTURE_FAILED');
  }
}

/**
 * Stage read-only B7 evidence. The trusted host callback must capture the live DOM
 * and framebuffer together and assign each capture an increasing sequence number.
 * Return { snapshotId, captureSequence, pageUrl, domControlSnapshot, mediaArena,
 * mediaSha256 }; use the full URL, selector, role, and available control fields.
 * The DOM snapshot must carry the mediaSha256 of its paired RGBA capture.
 * Recheck always calls the same host again. Only changes outside the target patch
 * can pass. A successful comparison conveys no authority to act.
 */
export async function stageVisualWitness(capture) {
  const staged = await observe(capture);
  if (!staged.ok) return staged;
  let consumed = false;
  return Object.freeze({
    ok: true,
    async verify() {
      if (consumed) return refused('WITNESS_CONSUMED');
      consumed = true;
      const fresh = await observe(capture);
      if (!fresh.ok) return fresh;
      if (fresh.captureSequence <= staged.captureSequence) return refused('STALE_CAPTURE');
      if (fresh.targetDigest !== staged.targetDigest) return refused('TARGET_CHANGED');
      return { ok: true, targetDigest: fresh.targetDigest };
    },
  });
}
