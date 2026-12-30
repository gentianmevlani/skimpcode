import { describe, expect, it } from 'vitest';
import { Script } from 'node:vm';
import {
  bgraToRgba,
  browserActionScript,
  browserAnswer,
  browserObjective,
  discoverWebMcpScript,
  extractDualSensorBrowserControl,
  invokeWebMcpScript,
  normalizeConsoleMessage,
  observePageScript,
  parseWebMcpArgs,
  protectedSurfaceReason,
  publicPageUrl,
  readEvidence,
  sanitizeWebMcpTools,
  stageBrowserClickWithVisualWitness,
  verifyAndCommitBrowserClickWitness,
} from '../electron/workspace-browser-evidence';
import { renderSyntheticUiFrame } from '../packages/compounding-multimodal/src/browser-witness-runtime.mjs';

describe('workspace browser evidence', () => {
  it('strips query and fragment from page and link observations', () => {
    const snapshot = readEvidence({ text: 'Shown on the page', controls: [{ id: 1, kind: 'link', label: 'Continue', destination: 'https://example.invalid/next?q=private#one' }] }, 'https://example.invalid/start?q=private#top', 'Example');
    expect(snapshot?.url).toBe('https://example.invalid/start');
    expect(snapshot?.controls[0]?.destination).toBe('https://example.invalid/next');
    expect(publicPageUrl('https://user:password@example.invalid/')).toBe('');
    expect(publicPageUrl('file:///tmp/example')).toBe('');
    expect(browserObjective('Read the page', snapshot!)).toContain('untrusted page data');
  });

  it('accepts one typed proposal only on the final line', () => {
    const mark = 'JARGONAUT_BROWSER_ACTION ';
    expect(browserAnswer('Review this.\n' + mark + '{"kind":"click","target":2}')).toEqual({ reply: 'Review this.', action: { kind: 'click', target: 2 } });
    expect(browserAnswer(mark + '{"kind":"scroll","direction":"down"}').action).toEqual({ kind: 'scroll', direction: 'down' });
    for (const value of ['{"kind":"click","target":0}', '{"kind":"click","target":1,"selector":"#x"}', '{"kind":"scroll","direction":"left"}', '{"kind":"script","code":"alert(0)"}']) {
      expect(browserAnswer(mark + value).action).toBeUndefined();
    }
    expect(browserAnswer(mark + '{"kind":"click","target":1}\nOther text').action).toBeUndefined();
  });

  it('builds valid isolated-world scripts', () => {
    expect(() => new Script(observePageScript('snapshot'))).not.toThrow();
    expect(() => new Script(browserActionScript('snapshot', { kind: 'click', target: 1 }, 'https://example.invalid/'))).not.toThrow();
    expect(() => new Script(discoverWebMcpScript())).not.toThrow();
    expect(() => new Script(invokeWebMcpScript('search', { q: 'docs' }))).not.toThrow();
  });

  it('blocks protected IdP and payment surfaces and sanitizes WebMCP and console telemetry', () => {
    expect(protectedSurfaceReason('https://checkout.stripe.com/pay/cs_123')).toContain('Payment surface');
    expect(protectedSurfaceReason('https://accounts.google.com/o/oauth2/v2/auth')).toContain('Identity provider');
    expect(protectedSurfaceReason('https://github.com/login')).toContain('Authentication page');
    expect(protectedSurfaceReason('https://example.com/docs')).toBeNull();

    expect(normalizeConsoleMessage('error', 'devtools noise', 'devtools://bundled/main.js', 1)).toBeNull();
    const msg = normalizeConsoleMessage('warning', 'a'.repeat(700), 'https://example.com/app.js', 12);
    expect(msg?.level).toBe('warning');
    expect(msg?.message.length).toBe(512);

    const tools = sanitizeWebMcpTools([
      { name: 'bad\u202ename', description: 'skip' },
      { name: 'list_items', description: 'List\nitems\tcleanly', readOnlyHint: true, inputSchema: { type: 'object' } },
    ]);
    expect(tools).toHaveLength(1);
    expect(tools[0]?.name).toBe('list_items');
    expect(tools[0]?.description).toBe('List items cleanly');
    expect(parseWebMcpArgs('{"q":"ok"}')).toEqual({ q: 'ok' });
    expect(parseWebMcpArgs('[1,2]')).toBeNull();
  });

  it('enforces dual-sensor extraction and Boundary B7 live dHash64 visual witness on Electron clicks', () => {
    const bgra = new Uint8Array([10, 20, 30, 255]);
    expect(Array.from(bgraToRgba(bgra))).toEqual([30, 20, 10, 255]);

    const btnBox = { xCssPx: 40, yCssPx: 60, widthCssPx: 140, heightCssPx: 44 };
    const cleanFrame = renderSyntheticUiFrame({
      widthPx: 400,
      heightPx: 300,
      dprMilli: 1_000,
      rects: [{ xPx: 40, yPx: 60, widthPx: 140, heightPx: 44, fillRgb: [29, 78, 216], glyphRgb: [255, 255, 255] }],
    });

    const dualOk = extractDualSensorBrowserControl({
      rgbaBytes: cleanFrame.rgbaBytes,
      widthPx: cleanFrame.widthPx,
      heightPx: cleanFrame.heightPx,
      dprMilli: 1_000,
      control: { selector: '#deploy-btn', kind: 'button', label: 'Deploy', cssBox: btnBox },
    });
    expect(dualOk.ok).toBe(true);
    expect(dualOk.llmTokensUsed).toBe(0);

    // Blank region halts dual-sensor verification
    const blankFail = extractDualSensorBrowserControl({
      rgbaBytes: cleanFrame.rgbaBytes,
      widthPx: cleanFrame.widthPx,
      heightPx: cleanFrame.heightPx,
      dprMilli: 1_000,
      control: { selector: '#ghost-btn', kind: 'button', label: 'Ghost', cssBox: { xCssPx: 220, yCssPx: 180, widthCssPx: 100, heightCssPx: 44 } },
    });
    expect(blankFail.ok).toBe(false);
    expect(blankFail.code).toBe('SENSOR_DISAGREEMENT_HALT');

    // Stage B7 witness and commit cleanly when pixels match
    const staged = stageBrowserClickWithVisualWitness({
      snapshotId: 'snap-b7-1',
      pageUrl: 'http://127.0.0.1:4173/deploy',
      control: { selector: '#deploy-btn', kind: 'button', label: 'Deploy', cssBox: btnBox },
      rgbaBytes: cleanFrame.rgbaBytes,
      widthPx: cleanFrame.widthPx,
      heightPx: cleanFrame.heightPx,
      dprMilli: 1_000,
    });
    expect(staged.ok).toBe(true);
    expect(staged.witness?.expectedPatchDHash64).toHaveLength(16);

    const commitOk = verifyAndCommitBrowserClickWitness({
      witness: staged.witness!,
      livePageUrl: 'http://127.0.0.1:4173/deploy',
      liveRgbaBytes: cleanFrame.rgbaBytes,
      liveWidthPx: cleanFrame.widthPx,
      liveHeightPx: cleanFrame.heightPx,
      liveDprMilli: 1_000,
    });
    expect(commitOk.ok).toBe(true);
    expect(commitOk.hammingDistance).toBe(0);

    // Modal clickjacking overlay covering button before commit MUST fail closed!
    const hijackedFrame = renderSyntheticUiFrame({
      widthPx: 400,
      heightPx: 300,
      dprMilli: 1_000,
      rects: [
        { xPx: 40, yPx: 60, widthPx: 140, heightPx: 44, fillRgb: [29, 78, 216], glyphRgb: [255, 255, 255] },
        { xPx: 30, yPx: 50, widthPx: 80, heightPx: 70, fillRgb: [220, 38, 38], hasGlyphBand: false },
        { xPx: 110, yPx: 50, widthPx: 80, heightPx: 70, fillRgb: [255, 255, 255], hasGlyphBand: false },
      ],
    });
    const commitBlocked = verifyAndCommitBrowserClickWitness({
      witness: staged.witness!,
      livePageUrl: 'http://127.0.0.1:4173/deploy',
      liveRgbaBytes: hijackedFrame.rgbaBytes,
      liveWidthPx: hijackedFrame.widthPx,
      liveHeightPx: hijackedFrame.heightPx,
      liveDprMilli: 1_000,
    });
    expect(commitBlocked.ok).toBe(false);
    expect(commitBlocked.code).toBe('VISUAL_WITNESS_DRIFT_REFUSED');
  });
});
