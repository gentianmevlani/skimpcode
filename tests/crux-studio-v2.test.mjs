import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';

import { verifyCruxSignature } from '../packages/crux-engine/src/law-crystallizer.mjs';
import { startCruxStudioServer } from '../packages/crux-engine/src/studio-server.mjs';

function resolveChromiumExecutable() {
  // An explicit CI pin must never silently fall back to another browser version.
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const candidates = [
    (() => {
      try {
        return chromium.executablePath();
      } catch {
        return null;
      }
    })(),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);

  for (const bin of candidates) {
    if (existsSync(bin)) return bin;
  }
  return null;
}

test('Crux Studio v2 HTTP API: Single-Draft X-Ray, Spreadsheet Law Synthesis, Distributed Choreography DAG & k=∞ Induction', async () => {
  const studio = await startCruxStudioServer({ port: 0 });
  try {
    // 0. Backward-compatible /api/state check
    const stateRes = await fetch(`${studio.url}/api/state`);
    assert.equal(stateRes.status, 200);
    const stateJson = await stateRes.json();
    assert.equal(stateJson.isSampleRepo, true);
    assert.equal(stateJson.openDecisionsCount, 4);

    // 1. Tab 1 API: /api/xray-draft (default single-draft X-Ray + custom TypeScript paste + interactive option pin)
    const xrayRes = await fetch(`${studio.url}/api/xray-draft`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(xrayRes.status, 200);
    const xrayJson = await xrayRes.json();
    assert.equal(xrayJson.ok, true);
    assert.ok(xrayJson.synthesizedPerturbationCount >= 6);
    assert.ok(
      xrayJson.deadOrEquivalentSuppressedCount >= 1,
      'Expected unreachable/equivalent AST perturbations suppressed by Dual-SMT UNSAT',
    );
    assert.ok(
      xrayJson.prunedUnsafeVariantCount >= 1,
      'Expected unsafe suspended-account perturbation pruned by Dual-SMT safety gate',
    );
    assert.ok(xrayJson.liveDistinctPolicyCount >= 2);
    assert.ok(xrayJson.snapshot.cruxes.length >= 2);

    // Interactive Crux Card option pinning reduces surviving policy classes
    const topCrux = xrayJson.snapshot.cruxes[0];
    const chooseRes = await fetch(`${studio.url}/api/xray-draft`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'choose',
        xraySessionId: xrayJson.xraySessionId,
        cruxId: topCrux.cruxId,
        optionId: topCrux.options[0].optionId,
        approvedBy: 'staff-reviewer@company.dev',
      }),
    });
    assert.equal(chooseRes.status, 200);
    const chooseJson = await chooseRes.json();
    assert.equal(chooseJson.ok, true);
    assert.ok(chooseJson.liveDistinctPolicyCount < xrayJson.liveDistinctPolicyCount);

    // Arbitrary pasted scalar TypeScript function X-Ray
    const customXrayRes = await fetch(`${studio.url}/api/xray-draft`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        draftCode: `export function calcShippingFee(orderCents: number): number {
  if (orderCents >= 5000) {
    return 0;
  }
  return 799;
}`,
      }),
    });
    const customXray = await customXrayRes.json();
    assert.equal(customXray.ok, true);
    assert.equal(customXray.liveDistinctPolicyCount, 2);
    assert.equal(customXray.snapshot.topCrux.inputs.orderCents, 5000);

    // 2. Tab 2 API: /api/bidirectional-toggle (Zero Collateral Blast-Radius + v2.0.0 signature + v1.0.0 revocation + Wasm/TS/Rust/Python)
    const initLawRes = await fetch(`${studio.url}/api/bidirectional-toggle`);
    assert.equal(initLawRes.status, 200);
    const initLaw = await initLawRes.json();
    assert.equal(initLaw.newRequirementVersion, '1.0.0');
    assert.ok(initLaw.wasmBytesLength > 60);

    // Flip Goodwill Exception row (law-2: 0 -> 2500) -> Strategy B Zero-Blast-Radius Guarded Clause
    const flipGuardRes = await fetch(`${studio.url}/api/bidirectional-toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        toggleLawId: 'law-2',
        newExpectedOutput: 2500,
        approvedBy: 'principal-architect@company.dev',
      }),
    });
    assert.equal(flipGuardRes.status, 200);
    const flipGuard = await flipGuardRes.json();
    assert.equal(flipGuard.ok, true);
    assert.equal(flipGuard.synthesisStrategy, 'guarded-clause-zero-blast-radius-proven');
    assert.equal(flipGuard.zeroBlastRadiusStatus, 'PROVEN_DUAL_SMT');
    assert.match(flipGuard.zeroBlastRadiusProofSha256, /^[0-9a-f]{64}$/);
    assert.equal(flipGuard.newRequirementVersion, '2.0.0');
    assert.ok(flipGuard.wasmBytesLength > 80);
    assert.ok(flipGuard.rustPreview.includes('fn '));
    assert.ok(flipGuard.pythonPreview.includes('def '));
    assert.equal(
      verifyCruxSignature(flipGuard.newLockBundle.payload, flipGuard.newLockBundle.signature).valid,
      true,
    );
    assert.equal(flipGuard.revocationCertificate.payload.revokedRequirementVersion, '1.0.0');
    assert.equal(flipGuard.revocationCertificate.payload.supersededByRequirementVersion, '2.0.0');

    // Reset and flip Day-30 Boundary row (law-1: 0 -> 1000) -> Strategy A Idiomatic AST Switch (< 30 -> <= 30)
    await fetch(`${studio.url}/api/bidirectional-toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reset: true }),
    });
    const flipBoundaryRes = await fetch(`${studio.url}/api/bidirectional-toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        toggleLawId: 'law-1',
        newExpectedOutput: 1000,
        approvedBy: 'principal-architect@company.dev',
      }),
    });
    const flipBoundary = await flipBoundaryRes.json();
    assert.equal(flipBoundary.ok, true);
    assert.equal(flipBoundary.synthesisStrategy, 'idiomatic-ast-switch-1edit');
    assert.ok(flipBoundary.synthesizedCode.includes('<= 30'));
    assert.equal(flipBoundary.zeroBlastRadiusStatus, 'PROVEN_DUAL_SMT');
    assert.equal(flipBoundary.newRequirementVersion, '2.0.0');

    // 3. Tab 3A API: /api/choreography-demo (catches "partially_refunded" enum drift, then proves fixed DAG)
    const dagBuggyRes = await fetch(`${studio.url}/api/choreography-demo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'buggy' }),
    });
    const dagBuggy = await dagBuggyRes.json();
    assert.equal(dagBuggy.ok, false);
    assert.equal(dagBuggy.verdict, 'DISTRIBUTED_CHOREOGRAPHY_INVARIANT_VIOLATED');
    assert.equal(
      dagBuggy.firstViolation.distributedCounterexampleTrace.servicePayloads['checkout-svc'].status,
      'partially_refunded',
    );
    assert.equal(
      dagBuggy.firstViolation.distributedCounterexampleTrace.servicePayloads['ledger-svc'].bookedCents,
      0,
    );

    const dagFixedRes = await fetch(`${studio.url}/api/choreography-demo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'fixed' }),
    });
    const dagFixed = await dagFixedRes.json();
    assert.equal(dagFixed.ok, true);
    assert.equal(dagFixed.verdict, 'PROVEN_DISTRIBUTED_CHOREOGRAPHY_DUAL_SMT');

    // 4. Tab 3B API: /api/induction-demo (proves k = ∞ UNBOUNDED_ALL_STEPS_INFINITY + catches leaky step)
    const indValidRes = await fetch(`${studio.url}/api/induction-demo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'valid' }),
    });
    const indValid = await indValidRes.json();
    assert.equal(indValid.ok, true);
    assert.equal(indValid.verdict, 'PROVEN_UNBOUNDED_INDUCTION_DUAL_SMT');
    assert.equal(indValid.horizonGuarantee, 'UNBOUNDED_ALL_STEPS_INFINITY');
    assert.match(indValid.baseCaseSmt2Sha256, /^[0-9a-f]{64}$/);
    assert.match(indValid.inductiveStepSmt2Sha256, /^[0-9a-f]{64}$/);

    const indLeakyRes = await fetch(`${studio.url}/api/induction-demo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'leaky' }),
    });
    const indLeaky = await indLeakyRes.json();
    assert.equal(indLeaky.ok, false);
    assert.equal(indLeaky.verdict, 'INDUCTIVE_STEP_FALSIFIED');
    assert.ok(indLeaky.inductiveCounterexample);
  } finally {
    await studio.close();
  }
});

test('Crux Studio v2 Live Browser UI (1440x900 Playwright): renders all 3 paradigm-shift tabs cleanly and captures screenshots', async (t) => {
  const execPath = resolveChromiumExecutable();
  if (!execPath) {
    if (process.env.CI === 'true') assert.fail('CI requires Chromium or Chrome for the browser regression test');
    t.skip('No local Chromium/Chrome binary available for playwright-core');
    return;
  }

  const outputDir = process.env.CRUX_STUDIO_SCREENSHOT_DIR;
  const screenshotDir = outputDir || mkdtempSync(join(tmpdir(), 'islx-studio-screenshots-'));
  if (outputDir) mkdirSync(outputDir, { recursive: true });
  else t.after(() => rmSync(screenshotDir, { recursive: true, force: true }));
  const shotTab1 = join(screenshotDir, 'crux-studio-v2-tab1-xray.png');
  const shotTab2 = join(screenshotDir, 'crux-studio-v2-tab2-laws.png');
  const shotTab3 = join(screenshotDir, 'crux-studio-v2-tab3-dag-induction.png');

  const studio = await startCruxStudioServer({ port: 0 });
  t.after(() => studio.close());
  const browser = await chromium.launch({ executablePath: execPath, headless: true });

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();

    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto(studio.url, { waitUntil: 'networkidle' });

    // Wait for Tab 1 live Z3 + cvc5 Single-Draft X-Ray metrics & Crux Cards to populate
    await page.waitForFunction(
      () => {
        const el = document.getElementById('xmPerturbations');
        return el && el.textContent && el.textContent !== '-' && Number(el.textContent) > 0;
      },
      null,
      { timeout: 15000 },
    );

    const tab1Text = await page.locator('#pane-xray').innerText();
    assert.ok(tab1Text.includes('SYNTHESIZED PERTURBATIONS') || tab1Text.includes('Synthesized Perturbations'));
    assert.ok(tab1Text.includes('Scenario Crux Card'));
    await page.screenshot({ path: shotTab1, fullPage: false });

    // Switch to Tab 2: Spreadsheet Law Toggle -> flip Goodwill Exception row to synthesize v2.0.0 + Wasm + Revocation
    await page.click('#tabBtn-laws');
    await page.waitForFunction(
      () => document.querySelectorAll('#lawTableBody tr').length >= 2,
      null,
      { timeout: 10000 },
    );
    await page.locator('button.seg-opt', { hasText: '2500 (Approve Override)' }).click();
    await page.waitForFunction(
      () => document.getElementById('lawVersionBadge')?.textContent?.includes('v2.0.0'),
      null,
      { timeout: 10000 },
    );

    const tab2Text = await page.locator('#pane-laws').innerText();
    assert.ok(tab2Text.includes('Zero Collateral Blast-Radius (PROVEN_DUAL_SMT)'));
    assert.ok(tab2Text.includes('v2.0.0'));
    assert.ok(tab2Text.includes('v1.0.0 Lock REVOKED'));
    await page.screenshot({ path: shotTab2, fullPage: false });

    // Switch to Tab 3: Distributed Service DAG & k = ∞ Induction -> first verify drift caught, then click "Verify Fixed Choreography"
    await page.click('#tabBtn-dag');
    await page.waitForFunction(
      () =>
        document.getElementById('dagVerdictBadge')?.textContent ===
          'DISTRIBUTED_CHOREOGRAPHY_INVARIANT_VIOLATED' &&
        document.getElementById('inductionHorizonBadge')?.textContent ===
          'UNBOUNDED_ALL_STEPS_INFINITY',
      null,
      { timeout: 12000 },
    );
    await page.click('#toggleChoreographyBtn');
    await page.waitForFunction(
      () =>
        document.getElementById('dagVerdictBadge')?.textContent ===
        'PROVEN_DISTRIBUTED_CHOREOGRAPHY_DUAL_SMT',
      null,
      { timeout: 12000 },
    );

    const tab3Text = await page.locator('#pane-dag').innerText();
    assert.ok(tab3Text.includes('PROVEN_DISTRIBUTED_CHOREOGRAPHY_DUAL_SMT'));
    assert.ok(tab3Text.includes('UNBOUNDED_ALL_STEPS_INFINITY'));
    await page.screenshot({ path: shotTab3, fullPage: false });

    assert.deepEqual(pageErrors, [], `Expected zero browser runtime errors, got: ${pageErrors.join('; ')}`);

    for (const shot of [shotTab1, shotTab2, shotTab3]) {
      assert.ok(existsSync(shot), `Missing screenshot ${shot}`);
      assert.ok(statSync(shot).size > 20_000, `Screenshot ${shot} unexpectedly small`);
    }
  } finally {
    await browser.close();
  }
});
