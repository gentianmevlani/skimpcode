// Run from the repository root with Node 22, Chrome, Z3 and cvc5:
// node --experimental-strip-types packages/compounding-multimodal/examples/browser-qa.mjs
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { observePageScript } from '../../../electron/workspace-browser-evidence.ts';
import { generateEd25519ActorKeys } from '../../../islx-agent-runtime/src/crypto-canon.mjs';
import {
  compileVerifiedRetinaDprAdapter, createMultimodalSemanticTypes, createUiDualSensorExtractor,
  executeMultimodalWorkflow, MediaArena, MULTIMODAL_ASSURANCE_TIERS, stageVisualWitness,
  verifyMultimodalExecutionReceipt,
} from '../src/index.mjs';

const fixtureUrl = 'https://fixture.invalid/qa';
const fixture = `<!doctype html>
<style>
  body { margin: 0; background: white; }
  button {
    position: absolute; left: 16px; top: 16px; width: 60px; height: 36px;
    font: 16px monospace; border: 0; padding: 0; color: white; background: black;
  }
</style>
<button id="details">Details</button>`;

const executablePath = process.env.ISLX_CHROMIUM_EXECUTABLE;
const browser = await chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' });
try {
  const context = await browser.newContext({
    viewport: { width: 128, height: 96 }, deviceScaleFactor: 2, offline: true,
  });
  await context.route('**/*', route => route.request().url() === fixtureUrl
    ? route.fulfill({ contentType: 'text/html', body: fixture })
    : route.abort());
  const page = await context.newPage();
  await page.goto(fixtureUrl);
  const button = page.locator('#details');
  // Decode captured bytes in a separate offline browser context containing only about:blank.
  const decoder = await browser.newPage({ offline: true });
  let captureSequence = 0;

  async function capture() {
    const evidence = await page.evaluate(observePageScript(null));
    const control = evidence.controls.find(item => item.kind === 'button' && item.label === 'Details');
    const target = await button.evaluate(element => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return {
        selector: '#' + element.id,
        tag: element.localName,
        role: 'button',
        label: element.textContent,
        visible: element.checkVisibility(),
        dprMilli: devicePixelRatio * 1000,
        cssBox: { xCssPx: x, yCssPx: y, widthCssPx: width, heightCssPx: height },
      };
    });
    const screenshot = await page.screenshot({ type: 'png', scale: 'device' });
    const raster = await decoder.evaluate(async base64 => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + base64;
      await image.decode();
      const canvas = new OffscreenCanvas(image.width, image.height);
      const graphics = canvas.getContext('2d');
      graphics.drawImage(image, 0, 0);
      const { data } = graphics.getImageData(0, 0, image.width, image.height);
      return { widthPx: image.width, heightPx: image.height, pixels: Array.from(data) };
    }, screenshot.toString('base64'));
    assert.deepEqual([raster.widthPx, raster.heightPx], [256, 192]);
    const mediaArena = new MediaArena();
    const { mediaSha256 } = mediaArena.putRasterRgba8({
      rgbaBytes: Uint8Array.from(raster.pixels),
      widthPx: raster.widthPx,
      heightPx: raster.heightPx,
      dprMilli: target.dprMilli,
    });
    return {
      pageUrl: page.url(),
      snapshotId: 'fixture-control',
      captureSequence: ++captureSequence,
      mediaArena,
      mediaSha256,
      domControlSnapshot: { ...target, exposed: Boolean(control), id: control?.id, mediaSha256 },
    };
  }

  const extractor = createUiDualSensorExtractor({ extractorId: 'offline-chrome-fixture' });
  const types = createMultimodalSemanticTypes();
  const adapter = await compileVerifiedRetinaDprAdapter({
    cssPxType: types.cssPxMilli, dprType: types.dprMilli, devicePxType: types.physicalDevicePxMilli,
  });
  assert.equal(adapter.ok, true, adapter.reason);
  const graph = {
    graphId: 'rendered-button-width',
    rootInputs: [
      { name: 'width', semanticType: types.cssPxMilli },
      { name: 'scale', semanticType: types.dprMilli },
    ],
    nodes: [{
      nodeId: 'retina', kind: 'VERIFIED_CAPABILITY', bundle: adapter,
      rootBindings: { cssPxMilli: 'width', dprMilli: 'scale' },
    }],
    edges: [], outputNodeId: 'retina',
  };
  const keys = generateEd25519ActorKeys('offline-chrome-fixture');
  for (const [cssWidth, expectedMilli] of [[60, 120_000], [48, 96_000]]) {
    await button.evaluate((element, width) => { element.style.width = width + 'px'; }, cssWidth);
    const input = await capture();
    const measured = extractor.extract(input);
    assert.equal(measured.ok, true, measured.reason);
    assert.equal(measured.observation.peakContrastMilli, 21_000);
    const result = await executeMultimodalWorkflow({
      symbolicGraphSpec: graph,
      perceptualBindings: [{
        id: 'details-button', stage: extractor, input, rootBindings: { width: 'cssWidthMilli', scale: 'dprMilli' },
      }],
      receiptSignerKeys: keys,
    });
    assert.equal(result.ok, true, result.reason ?? result.code);
    assert.equal(result.result, expectedMilli);
    assert.equal(result.assuranceTier, MULTIMODAL_ASSURANCE_TIERS.VERIFIED_DUAL_SENSOR_PERCEPTUAL);
    assert.equal(result.totalVlmTokensUsed, 0);
    assert.equal(result.receipt.payload.perceptualDigests[0].sourceSha256, input.mediaSha256);
    assert.equal(verifyMultimodalExecutionReceipt(result.receipt, keys.publicKeyPem).ok, true);
    console.log(`${cssWidth} CSS pixels → ${result.result} milli-device-pixels. Tier 2, signed receipt, 0 VLM tokens.`);
  }
  await button.evaluate(element => { element.style.removeProperty('width'); });

  async function stage() {
    const witness = await stageVisualWitness(capture);
    assert.equal(witness.ok, true, JSON.stringify(witness));
    return witness;
  }

  const stable = await stage();
  assert.equal((await stable.verify()).ok, true);

  const drift = await stage();
  await button.evaluate(element => { element.style.color = '#ddd'; });
  assert.equal((await drift.verify()).reason, 'TARGET_CHANGED');

  const blank = await stage();
  await button.evaluate(element => { element.style.color = 'black'; });
  assert.equal((await blank.verify()).reason, 'RASTER_REGION_VISUALLY_BLANK');

  await button.evaluate(element => { element.style.color = 'white'; });
  const occluded = await stage();
  await page.evaluate(() => {
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:absolute; inset:0; background:white';
    document.body.append(overlay);
  });
  assert.equal((await occluded.verify()).reason, 'DOM_ELEMENT_HIDDEN_OR_OCCLUDED');
  console.log(`Chrome ${browser.version()} passed at 2× DPR and 21:1 peak contrast. Appearance drift, blank pixels, and occlusion refused.`);
} finally {
  await browser.close();
}
