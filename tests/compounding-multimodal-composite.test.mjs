import assert from 'node:assert/strict';
import test from 'node:test';
import { promoteVerifiedGraphToCapability } from '../packages/compounding-capital/src/computational-graph.mjs';
import {
  compileVerifiedMsToFlicksAdapter, createMultimodalSemanticTypes, executeMultimodalWorkflow,
} from '../packages/compounding-multimodal/src/index.mjs';

test('nested execution requires every child named by the signed topology and receipt', async () => {
  const types = createMultimodalSemanticTypes();
  const adapter = await compileVerifiedMsToFlicksAdapter({
    msType: types.mediaTimeMilliseconds, flicksType: types.mediaTimeFlicks,
  });
  assert.equal(adapter.ok, true, adapter.reason);
  function wrap(bundle, rootType = types.mediaTimeMilliseconds) {
    return {
      graphId: 'timeline-' + bundle.manifest.capId,
      rootInputs: [{ name: 'durationMs', semanticType: rootType }],
      nodes: [{ nodeId: 'convert', kind: 'VERIFIED_CAPABILITY', bundle, rootBindings: { durationMs: 'durationMs' } }],
      outputNodeId: 'convert',
    };
  }
  const inner = await promoteVerifiedGraphToCapability({ capId: 'timeline/inner', graphSpec: wrap(adapter) });
  assert.equal(inner.ok, true, inner.reason);
  const outer = await promoteVerifiedGraphToCapability({ capId: 'timeline/outer', graphSpec: wrap(inner) });
  assert.equal(outer.ok, true, outer.reason);
  const run = graph => executeMultimodalWorkflow({ symbolicGraphSpec: graph, staticRootInputValues: { durationMs: 1 } });
  assert.equal((await run(wrap(outer))).result, 705600);

  const missing = structuredClone(outer);
  delete missing.embeddedBundles.convert.embeddedBundles.convert;
  assert.equal((await run(wrap(missing))).code, 'INVALID_BUNDLE_SIGNATURE');
  const misplaced = structuredClone(outer);
  misplaced.embeddedBundles.convert = adapter;
  assert.equal((await run(wrap(misplaced))).code, 'INVALID_BUNDLE_SIGNATURE');

  const wrongUnits = await executeMultimodalWorkflow({
    symbolicGraphSpec: wrap(adapter, types.mediaTimeFlicks), staticRootInputValues: { durationMs: 1 },
    equivalenceCertificates: null,
  });
  assert.equal(wrongUnits.code, 'SEMANTIC_UNIT_MISMATCH');
});
