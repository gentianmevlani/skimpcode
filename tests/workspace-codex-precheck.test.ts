import { execFileSync, type SpawnOptions } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, it, vi } from 'vitest';

const isolated = vi.hoisted(() => ({ executable: '' }));
vi.mock('electron', () => ({ ipcMain: { handle: () => undefined }, safeStorage: {} }));
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn(file: string, args: string[], options: SpawnOptions) {
      if (!isolated.executable || file !== isolated.executable)
        throw new Error('Refusing to run outside the Codex test fixture.');
      return actual.spawn(file, args, options);
    },
  };
});

it.skipIf(process.platform === 'win32')(
  'routes Codex apply_patch through a veto-only PreToolUse hook without trusting or applying it',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'skimp-codex-hook-'));
    const root = join(dir, 'workspace');
    const home = join(dir, 'codex-home');
    const bin = join(dir, 'codex');
    const engine = fileURLToPath(new URL('../', import.meta.url));
    const src = join(engine, 'packages/workspace-host/src');
    const checks = await import(/* @vite-ignore */ pathToFileURL(join(src, 'edit-precheck.mjs')).href);
    const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
    const expected =
      'ELECTRON_RUN_AS_NODE=1 ' + quote(process.execPath) + ' ' + quote(join(src, 'edit-hook-client.mjs'));
    const files = {
      'api.ts': 'export const value = 1;\n',
      'consumer.ts': 'import { value } from "./api";\nexport const count: number = value;\n',
      'tsconfig.json': '{"compilerOptions":{"strict":true,"types":[],"skipLibCheck":true}}',
    };
    try {
      mkdirSync(root);
      mkdirSync(home);
      for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
      expect((await checks.warmWorkspace(root, ['api.ts'])).status).toBe('READY');
      // The temporary executable reads the router's CLI arguments and invokes the local relay on stdin.
      writeFileSync(
        bin,
        `#!${process.execPath}
const args = process.argv.slice(2);
if (args.at(-1).endsWith('without a hook')) {
 console.log('{"type":"item.completed","item":{"id":"missed","type":"file_change","status":"completed","changes":[{"path":"api.ts"}]}}');
 console.log('{"type":"item.completed","item":{"type":"agent_message","text":"done"}}');
 console.log('{"type":"turn.completed","usage":{"input_tokens":7,"output_tokens":2}}');
 process.exit(0);
}
const configs = args.filter((arg, i) => args[i-1] === '-c');
const hook = configs.find(x => x.startsWith('hooks.PreToolUse='));
const command = JSON.parse(hook.match(/command=(".+"),timeout=/)[1]);
if (command !== ${JSON.stringify(expected)}) throw Error('Unexpected hook command');
function check(patch) {
  const input = JSON.stringify({hook_event_name:'PreToolUse', tool_name:'apply_patch',
    cwd: process.cwd(), tool_input: { command: patch }});
  return JSON.parse(require('node:child_process').execFileSync('/bin/sh', ['-c', command], {input, encoding:'utf8'}));
}
const denied = check('*** Begin Patch\\n*** Update File: api.ts\\n@@\\n-export const value = 1;\\n+export const value = "one";\\n*** End Patch');
const neutral = check('*** Begin Patch\\n*** Add File: notes.txt\\n+ok\\n*** End Patch');
require('node:fs').writeFileSync(${JSON.stringify(join(dir, 'result.json'))}, JSON.stringify({args, hook, denied, neutral}));
console.log('{"type":"item.completed","item":{"type":"agent_message","text":"checked"}}');
console.log('{"type":"turn.completed","usage":{"input_tokens":0,"output_tokens":0}}');
`,
        { mode: 0o700 },
      );
      isolated.executable = bin;
      vi.stubEnv('ISLX_CODEX_BIN', bin);
      vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '1');
      vi.stubEnv('CODEX_HOME', home);
      vi.stubEnv('HOME', dir);
      vi.stubEnv('CLAUDE_CONFIG_DIR', undefined);
      const { createDesktopProviderRouter, islxToolsServer } = await import('../electron/workspace-host-ipc');
      const { codex } = createDesktopProviderRouter({
        getActiveRepoRoot: () => root,
        stateDir: dir,
        islxTools: (cwd) => islxToolsServer(engine, cwd, dir),
      });
      await expect(
        codex({ prompt: 'Check the export', session: { checkoutPath: root, providerId: 'codex', modelId: 'gpt-5.4' } }),
      ).rejects.toMatchObject({ editVerification: { ok: false, checks: 2, paths: ['api.ts', 'notes.txt'] } });
      const { args, hook, denied, neutral } = JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8'));
      expect(hook).toContain('matcher="^apply_patch$"');
      expect(args.slice(0, -1).join(' ')).not.toMatch(/trust|bypass-approvals|--yolo/i);
      expect(denied.hookSpecificOutput).toMatchObject({ hookEventName: 'PreToolUse', permissionDecision: 'deny' });
      expect(denied.hookSpecificOutput.permissionDecisionReason).toMatch(
        /consumer\.ts\(2,\d+\): TS2322|DIAGNOSTICS_PENDING/,
      );
      expect(neutral).toEqual({});
      await expect(
        codex({
          prompt: 'Edit without a hook',
          session: { checkoutPath: root, providerId: 'codex', modelId: 'gpt-5.4' },
        }),
      ).rejects.toMatchObject({
        code: 'NATIVE_EDIT_UNVERIFIED',
        tokensUsed: 9,
        editVerification: { ok: false, checks: 0, unconfirmed: true },
      });
      expect(readdirSync(home)).toEqual([]);
      expect(readdirSync(root).sort()).toEqual(Object.keys(files).sort());
      for (const [name, text] of Object.entries(files)) expect(readFileSync(join(root, name), 'utf8')).toBe(text);
    } finally {
      isolated.executable = '';
      vi.unstubAllEnvs();
      await checks.closeWorkspace(root);
      rmSync(dir, { recursive: true, force: true });
    }
  },
  15_000,
);

it.skipIf(process.platform === 'win32')(
  'stops repeated TypeScript failures, then routes a fresh identical request using signed evidence',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'skimp-routing-'));
    const root = join(dir, 'repo');
    const bin = join(dir, 'codex');
    const log = join(dir, 'attempts.jsonl');
    const engine = fileURLToPath(new URL('../', import.meta.url));
    const src = join(engine, 'packages/workspace-host/src');
    const checks = await import(/* @vite-ignore */ pathToFileURL(join(src, 'edit-precheck.mjs')).href);
    const hooks = await import(/* @vite-ignore */ pathToFileURL(join(src, 'edit-hook.mjs')).href);
    const { createWorkspaceHost } = await import(/* @vite-ignore */ pathToFileURL(join(src, 'index.mjs')).href);
    const { normalizeSigningKeyPair } = await import('../packages/sdk/src/receipt.mjs');
    const { createDesktopProviderRouter, islxToolsServer } = await import('../electron/workspace-host-ipc');
    const { pickModel } = await import('../electron/model-tiers');
    const prompt = 'Fix the exported value in api.ts';
    const initial = pickModel('codex', prompt)!;
    const next = pickModel('codex', prompt, {
      verification: { code: 'REPAIR_LIMIT', previousModel: initial.model, rejected: 3 },
    })!;
    const attempts = () =>
      readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((s) => JSON.parse(s));
    let host: Awaited<ReturnType<typeof createWorkspaceHost>> | undefined;
    try {
      mkdirSync(root);
      vi.stubEnv('ISLX_ACCOUNTS_FILE', join(dir, 'no-accounts'));
      vi.stubEnv('CODEX_HOME', join(dir, 'empty-home'));
      vi.stubEnv('HOME', dir);
      vi.stubEnv('ISLX_CODEX_BIN', bin);
      vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '1');
      vi.stubEnv('ISLX_TELEMETRY', '0');
      vi.stubGlobal(
        'fetch',
        vi.fn(() => {
          throw new Error('Unexpected network request');
        }),
      );
      isolated.executable = bin;
      execFileSync('git', ['-c', 'core.hooksPath=/dev/null', 'init', '-q'], { cwd: root });
      writeFileSync(join(root, 'api.ts'), 'export const n = 1;\n');
      writeFileSync(join(root, 'consumer.ts'), 'import { n } from "./api"; export const result: number = n;\n');
      writeFileSync(join(root, 'tsconfig.json'), '{"compilerOptions":{"strict":true,"skipLibCheck":true,"types":[]}}');
      writeFileSync(
        bin,
        `#!${process.execPath}
const {readFileSync,appendFileSync,writeFileSync,existsSync} = require('node:fs');
const args = process.argv.slice(2);
const mode = ${JSON.stringify(join(dir, 'repair'))};
const command = JSON.parse(args.find(s=>s.startsWith('hooks.PreToolUse=')).match(/command=(".+"),timeout=/)[1]);
appendFileSync(${JSON.stringify(log)}, JSON.stringify({model:args[args.indexOf('-m')+1],high:args.includes('model_reasoning_effort="high"'),hint:/consumer[.]ts[(]1,\\d+[)] TS2322/.test(args.at(-1))})+'\\n');
function patch(value) {
 const commandText='*** Begin Patch\\n*** Update File: api.ts\\n@@\\n-export const n = 1;\\n+export const n = '+value+';\\n*** End Patch';
 const input=JSON.stringify({hook_event_name:'PreToolUse',tool_name:'apply_patch',cwd:process.cwd(),tool_input:{command:commandText}});
 const out=JSON.parse(require('node:child_process').execFileSync('/bin/sh',['-c',command],{input, encoding:'utf8'}));
 return out.hookSpecificOutput?.permissionDecisionReason;
}
let i=0;
while(i<3) {
 const reason=patch('"bad'+i+'"');
 if (!reason) throw Error('Invalid edit permitted');
 if (reason.includes('DIAGNOSTICS_PENDING')) continue;
 i++;
 if (existsSync(mode)) break;
}
if (existsSync(mode)) {
 const reason=patch('2');
 if (reason) throw Error(reason);
 writeFileSync('api.ts','export const n = 2;\\n');
 console.log(JSON.stringify({type:'item.completed',item:{id:'edited',type:'file_change',status:'completed',changes:[{path:process.cwd()+'/api.ts'}]}}));
}
console.log('{"type":"item.completed","item":{"type":"agent_message","text":"done"}}');
console.log('{"type":"turn.completed","usage":{"input_tokens":9,"output_tokens":3}}');
`,
        { mode: 0o700 },
      );
      const router = createDesktopProviderRouter({
        getActiveRepoRoot: () => root,
        stateDir: dir,
        islxTools: (cwd) => islxToolsServer(engine, cwd, join(dir, 'mcp')),
      });
      const options = {
        workspaceRoot: root,
        stateDir: join(dir, 'state'),
        signingKeyPair: normalizeSigningKeyPair(),
        loadEcosystem: false,
        providers: { codex: router.codex },
      };
      const open = async () => {
        await host?.close();
        host = await createWorkspaceHost(options);
        await host.openProject(root, { waitForReflexes: false });
        expect((await checks.warmWorkspace(root, ['api.ts'])).status).toBe('READY');
      };
      await open();
      const created = await host!.handleBridgeCommand({
        type: 'workspace.createConversation',
        payload: { providerId: 'codex', modelId: 'auto' },
      });
      const conversationId = created.conversation.conversationId;
      const send = (extra = {}) =>
        host!.handleBridgeCommand({ type: 'workspace.sendMessage', payload: { conversationId, prompt, ...extra } });
      const history = async () => {
        const { snapshot } = await host!.handleBridgeCommand({ type: 'workspace.getSnapshot', payload: {} });
        const data = snapshot.economics.editHistory;
        expect(data).toMatchObject({ schema: 'islx.native-edit-history/v1', status: 'ready', limited: false });
        // History goes to the renderer and may be exported. Never include the
        // request, source, repository paths or raw diagnostic details.
        const serialized = JSON.stringify(data);
        for (const marker of [prompt, root, 'api.ts', 'consumer.ts', 'export const', 'bad0', 'TS2322']) {
          expect(serialized).not.toContain(marker);
        }
        return data.runs as Array<{ at: string; modelId: string; outcome: string }>;
      };
      expect(
        await send({ previousVerification: { code: 'REPAIR_LIMIT', rejected: 3, previousModel: initial.model } }),
      ).toMatchObject({ ok: false, code: 'UNTRUSTED_REPAIR_EVIDENCE' });
      const failed = await send();
      expect(failed, failed.reason).toMatchObject({
        ok: false,
        status: 'UNVERIFIED',
        code: 'REPAIR_LIMIT',
        receiptVerified: false,
        turn: {
          executedModelId: initial.model,
          verification: { nativeEdits: { rejected: 3, changed: false, unconfirmed: false } },
        },
      });
      expect(failed.turn.receipt).toBeUndefined();
      const stopped = await history();
      expect(stopped).toEqual([{
        at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),
        providerId: 'codex', modelId: initial.model, protocol: 'apply_patch', outcome: 'stopped',
        checks: failed.turn.verification.nativeEdits.checks, rejected: 3, typeRejections: 3, contractRejections: 0,
        tokensUsed: failed.turn.tokensUsed || null, inferenceUsd: null,
      }]);
      expect(attempts()).toEqual([{ model: initial.model, high: false, hint: false }]);
      expect(readFileSync(join(root, 'api.ts'), 'utf8')).toBe('export const n = 1;\n');
      expect(host!.runtime.state.verifyLedger().valid).toBe(true);
      // A changed checkout invalidates evidence even with the same prompt.
      writeFileSync(join(root, 'new.txt'), 'owner edit');
      const changed = await send();
      expect(changed.code, changed.reason).toBe('REPAIR_LIMIT');
      expect(attempts()[1]).toEqual({ model: initial.model, high: false, hint: false });
      expect(changed.turn.repairBinding).toBeTruthy();
      // Queueing a duplicate is not a deliberate retry of a failed turn.
      const queued = await host!.handleBridgeCommand({
        type: 'workspace.steerSession',
        payload: { mode: 'queue', conversationId, prompt },
      });
      expect(queued.execution.code).toBe('REPAIR_LIMIT');
      expect(attempts()[2]).toEqual({ model: initial.model, high: false, hint: false });
      // A stale conversation snapshot could still point to a genuine older
      // failure. Only the latest signed turn may authorize a higher tier.
      const conversation = host!.conversations.get(conversationId);
      expect(conversation.turns.pop().turnId).toBe(queued.execution.turn.turnId);
      expect(conversation.turns.at(-1).turnId).toBe(changed.turn.turnId);
      const stale = await send();
      expect(stale.code).toBe('REPAIR_LIMIT');
      expect(attempts()[3]).toEqual({ model: initial.model, high: false, hint: false });
      // Restore the host and signer. The next deliberate request gets one tier
      // increase and repairs a rejected proposal with a checked native write.
      await open();
      writeFileSync(join(dir, 'repair'), 'yes');
      const good = await send();
      expect(good, good.reason).toMatchObject({
        ok: true,
        receiptVerified: true,
        turn: {
          executedModelId: next.model,
          tokensUsed: 12,
          verification: { nativeEdits: { ok: true, rejected: 1, repaired: 1, changed: true, paths: ['api.ts'] } },
        },
      });
      expect(next.model).not.toEqual(initial.model);
      expect(attempts()).toHaveLength(5);
      expect(attempts()[4]).toEqual({ model: next.model, high: true, hint: true });
      expect(good.receipt.core.nativeEditsSha256).toBe(host!._sha256(good.turn.verification.nativeEdits));
      expect(readFileSync(join(root, 'api.ts'), 'utf8')).toBe('export const n = 2;\n');
      expect(good.turn.verification.nativeEdits.targets).toEqual([
        {
          path: 'api.ts',
          beforeSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
          afterSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
      ]);
      const repaired = await history();
      expect(repaired[0]).toEqual({
        at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),
        providerId: 'codex', modelId: next.model, protocol: 'apply_patch', outcome: 'repaired',
        checks: good.turn.verification.nativeEdits.checks, rejected: 1, typeRejections: 1, contractRejections: 0,
        tokensUsed: 12, inferenceUsd: null,
      });
      expect(repaired.at(-1)).toEqual(stopped[0]);
      for (const previous of repaired.slice(1)) {
        expect(previous).toMatchObject({ modelId: initial.model, outcome: 'stopped' });
      }
      await open();
      expect(await history()).toEqual(repaired);
      // Disk drift between CLI exit and signing cancels verification. Keep
      // the other writer's work and the provider's cost record.
      writeFileSync(join(root, 'api.ts'), 'export const n = 1;\n');
      host!.eventStream.subscribe(({ type }: { type: string }) => {
        if (type === 'verification_result') writeFileSync(join(root, 'api.ts'), 'export const n = 5;\n');
      });
      const raced = await send();
      expect(raced, raced.reason).toMatchObject({
        ok: false,
        code: 'NATIVE_EDIT_UNVERIFIED',
        status: 'UNVERIFIED',
        receiptVerified: false,
        turn: { tokensUsed: 12 },
      });
      expect(raced.turn.receipt).toBeUndefined();
      const afterRace = await history();
      expect(afterRace.filter(run => run.outcome === 'published' || run.outcome === 'repaired')).toEqual([repaired[0]]);
      expect(attempts()).toHaveLength(6);
      expect(readFileSync(join(root, 'api.ts'), 'utf8')).toBe('export const n = 5;\n');
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      await host?.close();
      (await hooks.acquireEditHook(root, 0)).release();
      await checks.closeWorkspace(root);
      isolated.executable = '';
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      rmSync(dir, { recursive: true, force: true });
    }
  },
  30000,
);
