// Exercise the Saved panel against the real host after a restart. Playwright
// replaces only the Electron transport. No desktop app or provider is needed.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { normalizeSigningKeyPair } from '../packages/sdk/src/receipt.mjs';

async function bundlePanel() {
  const bundle = await build({
    write: false, bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.png': 'dataurl' },
    stdin: {
      resolveDir: process.cwd(), loader: 'tsx',
      contents: `
        import { createRoot } from 'react-dom/client';
        import { SavedFunctions } from './src/workspace-product/v4/saved-functions.tsx';
        import { InspectionAnswer } from './src/workspace-product/v4/code-inspection.tsx';
        import { XrayPanel, XrayChip } from './src/workspace-product/v4/cost-xray.tsx';
        import { WorkspaceHostClient } from './src/workspace-product/workspaceClient.ts';
        window.islxWorkspace = { schema: 'islx.workspace-bridge/v1', invoke: window.invoke, onEvent: () => () => {} };
        const client = new WorkspaceHostClient();
        const root = createRoot(document.getElementById('root'));
        const render = () => root.render(<SavedFunctions ctx={{ client, snap: client.getSnapshot() }} />);
        window.ready = client.ensureInitialized().then(() => { client.subscribe(render); render(); });
        window.switchChat = () => client.createConversation('Other chat');
        window.inspectResults = async () => {
          await client.refreshFromBridge(true);
          const snap=client.getSnapshot();
          const thread=snap.conversations.find(c=>c.conversationId===snap.activeConversationId);
          const turn=thread.turns.at(-1);
          if (!turn.inspection) throw new Error('Missing signed inspection for ' + turn.prompt);
          root.render(<div className="v4">
            <div className="conversation">
              <div className="work-title"><strong>Checkout</strong><XrayChip thread={thread} open onToggle={()=>{}} /></div>
              <XrayPanel thread={thread} providerLabel={id=>id} />
              <div className="thread">
                <div className="message message-user"><div className="bubble user">{turn.prompt}</div></div>
                <div className="message message-assistant"><div className="bubble">
                  <InspectionAnswer inspection={turn.inspection} openFile={(path,line)=>{ window.opened={path,line}; }} />
                </div></div>
              </div>
            </div>
          </div>);
        };
      `,
    },
  });
  return bundle.outputFiles[0].text;
}

test('Saved reopens on the last verified function and runs a new input only on explicit request', async t => {
  const executablePath = process.env.CHROMIUM_PATH || chromium.executablePath();
  if (!existsSync(executablePath) && !process.env.CHROMIUM_PATH && process.env.CI !== 'true') {
    return t.skip('Install Playwright Chromium or set CHROMIUM_PATH to run the Saved browser test');
  }
  const dir = mkdtempSync(join(tmpdir(), 'skimp-recent-panel-'));
  const root = join(dir, 'project');
  let host, browser;
  t.after(async () => {
    await browser?.close();
    await host?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  Object.assign(process.env, {
    ISLX_ACCOUNTS_FILE: join(dir, 'no-accounts.json'), ISLX_TELEMETRY: '0', ISLX_ZERO_LIVE_SPEND: '1',
    VOLITION_HUB_DATA_DIR: join(dir, 'hub'), WHOLESTACK_DESKTOP_DEV: '1',
  });
  const forbid = t.mock.fn(() => { throw new Error('Unexpected provider or network call'); });
  t.mock.method(globalThis, 'fetch', forbid);
  const { createWorkspaceHost } = await import('../packages/workspace-host/src/index.mjs');
  const options = {
    workspaceRoot: root, stateDir: join(dir, 'state'), loadEcosystem: false,
    signingKeyPair: normalizeSigningKeyPair(), reverifySavedOnOpen: true,
    providerExecutor: forbid, providers: { 'claude-code': forbid, default: forbid },
  };
  async function open() {
    await host?.close();
    host = await createWorkspaceHost(options);
    assert.ok((await host.openProject(root, { waitForReflexes: false })).ok);
  }
  async function command(op, payload) {
    const result = await host.handleBridgeCommand({ type: 'workspace.' + op, payload }, { trustedInternalCaller: false });
    assert.ok(result.ok, result.reason || result.code);
    return result;
  }

  const functions = [
    ['price', 'double', 'Double cents', '* 2', 6, 18],
    ['fee', 'addFee', 'Add fee', '+ 5', 8, 14],
  ];
  mkdirSync(root);
  writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, types: [], skipLibCheck: true } }));
  for (const [name, fnName, , expression, first, second] of functions) {
    writeFileSync(join(root, name + '.ts'), 'export function ' + fnName + '(x: number): number { return x ' + expression + '; }');
    writeFileSync(join(root, name + '.islx.json'), JSON.stringify({
      fnName, params: ['x'],
      normativeContract: { preconditions: ['input.x >= 0', 'input.x <= 10000'], postconditions: ['result.value == input.x ' + expression] },
      independentTestVectors: [{ args: [3], expected: first }, { args: [9], expected: second }],
    }));
  }
  await open();
  const receipts = new Set();
  for (const [name, symbol, title] of functions) {
    const request = { title, path: name + '.ts' };
    const { review } = await command('reviewFunction', request);
    await command('saveFunction', { ...request, reviewHash: review.reviewHash });
    const call = await command('sendMessage', { prompt: '/local ' + symbol + '(315)' });
    assert.ok(call.receiptVerified);
    receipts.add(call.receipt.receiptId);
  }
  await open();

  browser = await chromium.launch({ headless: true, executablePath });
  const page = await browser.newPage();
  page.setDefaultTimeout(15_000);
  const errors = [];
  const executions = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', request => { errors.push('Unexpected request'); return request.abort(); });
  await page.exposeFunction('invoke', async envelope => {
    const result = await host.handleBridgeCommand(envelope, { trustedInternalCaller: false });
    if (envelope.type === 'workspace.sendMessage') executions.push(result);
    return JSON.parse(JSON.stringify(result, (_, v) => typeof v === 'bigint' ? String(v) : v));
  });
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: await bundlePanel() });
  await page.evaluate(() => window.ready);
  const selection = page.locator('.ab-detail h3');
  const field = page.locator('.ab-detail input[name=x]');
  await field.waitFor();
  assert.equal(await selection.textContent(), 'Add fee');
  assert.equal(await field.inputValue(), '');
  assert.match(await page.locator('.ab-detail summary').first().textContent(), /1 verified local run with 1 distinct/);
  assert.equal(executions.length, 0);

  await page.getByRole('button', { name: /Double cents/ }).click();
  await field.fill('37');
  await page.getByRole('button', { name: 'Test run' }).click();
  await page.getByText(/2 verified local runs with 2 distinct/).waitFor();
  assert.equal(await selection.textContent(), 'Double cents');
  assert.equal(JSON.parse(await page.locator('.ab-detail pre').textContent()).result, 74);
  assert.equal(executions.length, 1);
  const [fresh] = executions;
  assert.equal(fresh.receiptVerified, true);
  assert.ok(fresh.receipt.receiptId && !receipts.has(fresh.receipt.receiptId));
  assert.equal(fresh.metrics.modelInvoked, false);
  assert.equal(fresh.metrics.tokensUsed, 0);
  assert.equal(await page.locator('.ab-list button[aria-pressed] b').first().textContent(), 'Double cents');

  const destination = join(root, 'refund.ts');
  const original = 'export function refund(x: number): number { return x + 2; }';
  writeFileSync(destination, original);
  writeFileSync(join(root,'refund.islx.json'), readFileSync(join(root,'price.islx.json'),'utf8').replace('double','refund'));
  await page.getByText('Use in another file', {exact:true}).click();
  await page.getByLabel('Destination file').fill('refund.ts');
  await page.getByRole('button', {name:'Preview change'}).click();
  await page.getByText(/All 2 examples passed/).waitFor();
  assert.equal(readFileSync(destination,'utf8'),original);
  await page.getByRole('button', {name:'Apply change'}).click();
  await page.getByText(/Updated refund.ts locally/).waitFor();
  assert.equal(readFileSync(destination,'utf8'),original.replace('+ 2','* 2'));
  await page.evaluate(() => window.switchChat());
  await page.getByText(/verified local runs with/).waitFor({ state: 'detached' });
  await field.waitFor();
  assert.equal(await field.inputValue(), '');
  assert.equal(await page.locator('.ab-detail pre').count(), 0);
  assert.equal(await page.getByText(/recent run/).count(), 0);
  assert.equal(executions.length, 1);
  writeFileSync(join(root, 'checkout.ts'), "import { double as twice } from './price';\nexport const orderTotal = () => twice(5);");
  writeFileSync(join(root, 'pricing.test.ts'), "import { double } from './price';\nexport const checkPrice = () => double(4) === 8;");
  await command('sendMessage', {conversationId:host.activeConversationId,prompt:'Who references double?'});
  await page.evaluate(() => window.inspectResults());
  for (const file of ['v4.css','v4-live.css','conversation.css'])
    await page.addStyleTag({path:join(process.cwd(),'src/workspace-product/v4',file)});
  await page.addStyleTag({content:'body{margin:0} .v4{height:100vh}'});
  await page.getByText('1 code lookup completed locally · 0 model tokens').waitFor();
  assert.equal(await page.locator('.inspection-file').count(),3);
  const entry=page.getByRole('button',{name:/checkout.ts/});
  await entry.focus();
  await page.keyboard.press('Enter');
  assert.deepEqual(await page.evaluate(()=>window.opened),{path:'checkout.ts',line:2});
  await entry.blur();
  for (const width of [320,768,1024,1440]) {
    await page.setViewportSize({width,height:640});
    assert.equal(await page.locator('.inspection-answer').evaluate(el=>el.scrollWidth<=el.clientWidth), true);
    if (process.env.ISLX_RENDERER_EVIDENCE_DIR)
      await page.screenshot({path:join(process.env.ISLX_RENDERER_EVIDENCE_DIR,'inspection-'+width+'.png')});
  }
  assert.deepEqual(errors, []);
  assert.equal(forbid.mock.callCount(), 0);
});
