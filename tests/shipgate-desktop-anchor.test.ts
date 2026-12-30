/**
 * Desktop App <-> ShipGate CI Cryptographic Anchor Test.
 *
 * Verifies the commercial flywheel:
 *   "Anyone on the team (or any cloud coding agent) can open PRs, and when a protected rule
 *    legitimately needs amending, a tech lead approves it via SkimpCode on macOS (dialog + Touch ID),
 *    writing a tiny signed .shipgate/approvals receipt into the commit that the GitHub Action
 *    verifies offline with the repo's public key."
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { allowChecks, chatChecks } from '../electron/agent-checks';
import { initShipGateRepo, runShipGateCiMergeGate } from '../packages/shipgate-verify/src/index.mjs';

const INITIAL_BILLING = `/**
 * @requires price >= 0 && price <= 1000000
 * @requires off >= 0 && off <= 100
 * @ensures result >= 0
 * @ensures result <= price
 */
export function discount(price, off) {
  return price > off ? price - off : 0;
}
`;

const AMENDED_BILLING = `/**
 * Promotional credit may take balance to -50 cents.
 * @requires price >= 0 && price <= 1000000
 * @requires off >= 0 && off <= 50
 * @ensures result >= -50
 * @ensures result <= price
 */
export function discount(price, off) {
  return price - off;
}
`;

describe('Desktop Touch ID -> .shipgate/approvals -> Offline GitHub CI Merge Gate', () => {
  let tmp: string;
  let repoRoot: string;
  let stateDir: string;

  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Lead', '-c', 'user.email=lead@shipgate.local', ...args], {
      cwd: repoRoot,
      encoding: 'utf8',
    }).trim();

  beforeEach(() => {
    tmp = realpathSync(mkdtempSync(join(tmpdir(), 'desktop-shipgate-anchor-')));
    repoRoot = join(tmp, 'repo');
    stateDir = join(tmp, 'state');
    mkdirSync(join(repoRoot, 'src'), { recursive: true });
    mkdirSync(stateDir, { recursive: true });

    writeFileSync(
      join(repoRoot, 'package.json'),
      JSON.stringify({ name: 'billing-app', type: 'module', scripts: { test: 'node -e "process.exit(0)"' } }),
    );
    writeFileSync(join(repoRoot, 'src/price.js'), INITIAL_BILLING);
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-qm', 'initial billing rule');
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it('mints a signed .shipgate/approvals.json receipt on macOS Touch ID approval and verifies offline in CI, while refusing when Touch ID is denied', async () => {
    const init = await initShipGateRepo(repoRoot, { privateKeyOutDir: stateDir });
    git('add', '.shipgate');
    git('commit', '-qm', 'enable ShipGate CI trust root and Wasm packs');

    await allowChecks(stateDir, repoRoot, true, async () => ({ response: 0 }));

    git('checkout', '-q', '-b', 'feat/promo-credit');
    writeFileSync(join(repoRoot, 'src/price.js'), AMENDED_BILLING);

    const prover = join(__dirname, '../packages/workspace-host/src/rule-prover.mjs');
    const signal = new AbortController().signal;

    // 1. When Touch ID is refused on macOS, NO signed .shipgate/approvals.json receipt is minted!
    const deniedChecks = chatChecks(
      stateDir,
      async () => ({ response: 0 }),
      {
        prover,
        touch: async () => false,
        ownerKeyPath: init.privateKeyPath,
      },
    );
    const deniedOut = await deniedChecks('chat-denied', repoRoot, undefined, signal, true);
    expect(deniedOut).toContain('did not agree');
    expect(existsSync(join(repoRoot, '.shipgate/approvals.json'))).toBe(false);

    // Commit the unapproved weakened code (simulating an outside cloud agent push) -> CI blocks it!
    git('commit', '-qam', 'cloud agent weakened rule without owner touch');
    const blockedCi = await runShipGateCiMergeGate({ repoRoot, baseRef: 'main', headRef: 'HEAD' });
    expect(blockedCi.ok).toBe(false);
    expect(blockedCi.unapprovedWeakenings).toHaveLength(1);

    // 2. Tech lead opens branch in SkimpCode on macOS, approves dialog AND taps Touch ID -> signed receipt written!
    const touchedReasons: string[] = [];
    const ownerChecks = chatChecks(
      stateDir,
      async () => ({ response: 0 }),
      {
        prover,
        touch: async (why) => {
          touchedReasons.push(why);
          return true;
        },
        ownerKeyPath: init.privateKeyPath,
      },
    );
    const approvedOut = await ownerChecks('chat-lead', repoRoot, 'main', signal, true);
    expect(approvedOut).toMatch(/rule: proven .*user agreed/);
    expect(touchedReasons).toEqual([expect.stringContaining('discount')]);

    const approvalsPath = join(repoRoot, '.shipgate/approvals.json');
    expect(existsSync(approvalsPath)).toBe(true);
    const approvalsDoc = JSON.parse(readFileSync(approvalsPath, 'utf8'));
    expect(approvalsDoc.receipts).toHaveLength(1);
    expect(approvalsDoc.receipts[0].payload.biometricVerified).toBe(true);

    // Commit the tiny signed receipt and run the zero-custody CI gate offline -> PASS!
    git('add', '.shipgate/approvals.json');
    git('commit', '-qm', 'approve promo credit amendment via SkimpCode Touch ID');

    const passedCi = await runShipGateCiMergeGate({ repoRoot, baseRef: 'main', headRef: 'HEAD' });
    expect(passedCi.ok).toBe(true);
    expect(passedCi.verdict).toBe('PASS');
    expect(passedCi.verifiedAmendments).toHaveLength(1);

    // 3. A fresh SkimpCode desktop session (or teammate pulling the branch) honors the committed
    //    Ed25519 receipt offline from `.shipgate/approvals.json` without re-asking or requiring Touch ID!
    const teammateChecks = chatChecks(
      stateDir,
      async () => {
        throw new Error('Should not prompt dialog when valid .shipgate/approvals.json receipt is committed');
      },
      {
        prover,
        touch: async () => {
          throw new Error('Should not prompt Touch ID when valid .shipgate/approvals.json receipt is committed');
        },
      },
    );
    const teammateOut = await teammateChecks('chat-teammate', repoRoot, 'main', signal, true);
    expect(teammateOut).toMatch(/rule: proven .*user agreed/);

    // 4. Torture checks on desktop host:
    //    (a) Merge conflict markers (`<<<<<<<`) in `.shipgate/approvals.json` invalidate cached approval
    //        cleanly without crashing and re-prompt the owner.
    const cleanApprovals = readFileSync(approvalsPath, 'utf8');
    writeFileSync(approvalsPath, `<<<<<<< HEAD\n${cleanApprovals}=======\n{"receipts":[]}\n>>>>>>> incoming\n`);
    let conflictPrompts = 0;
    const conflictHost = chatChecks(
      stateDir,
      async () => {
        conflictPrompts += 1;
        return { response: 1 };
      },
      { prover, ownerKeyPath: init.privateKeyPath },
    );
    const conflictReply = await conflictHost('chat-conflict', repoRoot, 'main', signal, true);
    expect(conflictPrompts).toBe(1);
    expect(conflictReply).toContain('did not agree');

    //    (b) Rapid `git checkout` while Touch ID prompt is open NEVER overwrites disk `.shipgate/approvals.json`
    //        on the newly checked-out branch with stale state from the old branch!
    writeFileSync(approvalsPath, cleanApprovals);
    git('checkout', '-q', 'main');
    git('checkout', '-q', '-b', 'feat/unapproved-branch');
    writeFileSync(repoRoot + '/src/price.js', AMENDED_BILLING);

    let finishPrompt!: (res: { response: number }) => void;
    let markOpened!: () => void;
    const promptOpened = new Promise<void>((r) => {
      markOpened = r;
    });
    const raceHost = chatChecks(
      stateDir,
      () =>
        new Promise((done) => {
          finishPrompt = done;
          markOpened();
        }),
      { prover, answerMs: 4000, touch: async () => true, ownerKeyPath: init.privateKeyPath },
    );
    const pendingCheck = raceHost('chat-race', repoRoot, 'main', signal, true);
    // Wait deterministically until prompt is open, then switch branches (`git checkout -f main`) BEFORE Touch ID resolves!
    await promptOpened;
    git('checkout', '-qf', 'main');
    expect(existsSync(approvalsPath)).toBe(false);
    finishPrompt({ response: 0 });
    await pendingCheck;
    // `main` must NOT have had `.shipgate/approvals.json` written onto it from the stale branch prompt!
    expect(existsSync(approvalsPath)).toBe(false);
  });
});
