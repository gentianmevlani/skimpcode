/**
 * Scan › Fix, Heal and Roast: VibeCheck's three ways of doing something about
 * a finding, ported from the VS Code extension.
 *
 *   - Fix: a deterministic rewrite for the few rules that have one (the
 *     extension's FixSuggestionEngine). Preview first, always: the owner sees
 *     the exact diff, and Apply writes exactly that diff or nothing.
 *   - Heal: everything else. Where it goes depends on the repo (healRoute):
 *       - an ISL project goes to the native agent (Morf) as one normal turn,
 *         so the change runs through Volition and ShipGate and waits for the
 *         owner's Apply in Chat like any agent edit;
 *       - a hand-written repo goes to the code-editing agent Repo Studio uses
 *         (Morf over the source), after a "Before heal" checkpoint, with every
 *         write checked by the repo's Volition rules; the finding's files are
 *         then re-checked so the owner sees what is gone;
 *       - with no agent that can do either, Heal explains the fix and says why
 *         it cannot apply it. It never promises a change it cannot make.
 *   - Roast: the VibeCheck CLI's `roast --json`, read defensively and grouped
 *     by area. The verdict and every line are computed from real findings.
 *
 * Types, channel names and the fixable-rule list only; main
 * (electron/vibecheck-heal.ts) and the renderer share them.
 */
import type { VibecheckResult, VibecheckSeverity } from './hub-api.js';

export const VIBECHECK_HEAL_CHANNELS = {
  vibecheckFixPreview: 'hub:vibecheck-fix-preview',
  vibecheckFixApply: 'hub:vibecheck-fix-apply',
  vibecheckHeal: 'hub:vibecheck-heal',
  vibecheckHealRoute: 'hub:vibecheck-heal-route',
  vibecheckRoast: 'hub:vibecheck-roast',
} as const;

/**
 * Rules with a deterministic fix, and what it does. A rule listed here can
 * still decline a particular line (a pattern the rewrite does not cover);
 * the preview says so and offers Heal instead.
 */
export const FIXABLE_RULES: Readonly<Record<string, string>> = Object.freeze({
  IMPL012: 'Remove the debugger statement',
  ERR002: 'Log the caught error and rethrow it instead of dropping it',
  FAKE004: 'Log the dropped error (and rethrow it from a try/catch)',
  ERR010: 'Type the caught error as unknown',
  PERF018: 'Remove the console call from the loop',
  CRED002: 'Read the secret from an environment variable',
});

export function isFixableRule(ruleId: string | null | undefined): boolean {
  return typeof ruleId === 'string' && Object.prototype.hasOwnProperty.call(FIXABLE_RULES, ruleId);
}

/** One finding's identity for these calls: its fingerprint plus its line (two identical snippets share a fingerprint). */
export function findingKey(f: { readonly fingerprint: string; readonly line: number }): string {
  return `${f.fingerprint}@${f.line}`;
}

/** Findings one Heal sends to the agent; the rest wait for the next one. */
export const HEAL_MAX_FINDINGS = 15;
/** Findings one Fix preview may cover. */
export const FIX_MAX_FINDINGS = 200;

export interface VibecheckFixItem {
  readonly key: string;
  readonly file: string;
  readonly line: number;
  readonly ruleId: string;
  readonly description: string;
  /** This fix alone, against the file as it was read for the preview. */
  readonly diff: string;
}

export interface VibecheckFixFile {
  readonly file: string;
  /** Every fix in this file together: exactly what Apply writes. */
  readonly diff: string;
  readonly added: number;
  readonly removed: number;
  readonly keys: readonly string[];
}

export interface VibecheckFixSkipped {
  readonly key: string;
  readonly file: string;
  readonly line: number;
  readonly ruleId: string | null;
  readonly reason: string;
}

export interface VibecheckFixPreview {
  /** Null when nothing could be fixed: there is nothing to apply. */
  readonly previewId: string | null;
  readonly root: string;
  readonly createdAt: string;
  readonly fixes: readonly VibecheckFixItem[];
  readonly files: readonly VibecheckFixFile[];
  readonly skipped: readonly VibecheckFixSkipped[];
  /** Set by the browser preview, which never reads or writes a repo. */
  readonly note?: string;
}

export interface VibecheckFixApplyResult {
  readonly ok: boolean;
  /** Plain words: what happened, or why nothing was written. */
  readonly message: string;
  readonly written: readonly string[];
  /** Files that changed on disk after the preview; when any did, nothing was written. */
  readonly stale: readonly string[];
  /** Previewed findings gone after the re-check. */
  readonly resolved: number;
  /** Previewed findings the re-check still reports. */
  readonly remaining: number;
  /** Findings in the written files the re-check reports that were not there before. */
  readonly introduced: readonly { readonly file: string; readonly line: number; readonly ruleId: string | null; readonly message: string }[];
  /** The re-check's result, to replace the one on screen. */
  readonly result: VibecheckResult | null;
}

/**
 * Where a Heal on this repo goes, decided before the owner clicks so the button says what it will do.
 *   zeta:   an ISL project; the native agent edits the ISL (held for Apply in Chat).
 *   agent:  a hand-written repo; the code-editing agent changes the source after a checkpoint.
 *   advice: nothing here can apply a fix; Heal explains it. `reason` says why.
 */
export type VibecheckHealMode = 'zeta' | 'agent' | 'advice';

export interface VibecheckHealRoute {
  readonly mode: VibecheckHealMode;
  /** Whether the repo has ISL (the route an available agent would take). */
  readonly isl: boolean;
  /** Who does the work: 'Morf' for both agent routes; null for advice. */
  readonly agentName: string | null;
  /** Plain words for the button's title / the strip: what happens, or why only advice. */
  readonly reason: string;
}

/** The words when no coding agent is set up. Kept here so main, the mock and the UI say the same thing. */
export const NO_CODE_AGENT_REASON = 'No coding agent is set up; Heal can explain the fix but not apply it.';

/** One finding explained: what the advice-only Heal shows, and what the agent was asked. */
export interface VibecheckHealAdvice {
  readonly key: string;
  readonly file: string;
  readonly line: number;
  readonly ruleId: string | null;
  readonly severity: VibecheckSeverity;
  readonly message: string;
  readonly title: string;
  readonly why: string;
  readonly fix: string;
  readonly verify: string;
  readonly suggestion: string | null;
}

/** After a code-agent heal: whether the re-check still reports this finding. */
export interface VibecheckHealOutcome {
  readonly key: string;
  readonly file: string;
  readonly line: number;
  readonly ruleId: string | null;
  readonly gone: boolean;
}

export type VibecheckHealResult =
  | {
      readonly status: 'sent';
      readonly route?: 'zeta';
      readonly agentId: string;
      readonly agentName: string;
      /** The heal message's seq in the agent's thread; the conversation starts there. */
      readonly seq: number;
      readonly findings: number;
      readonly files: number;
      /** Asked for but over the cap; send another Heal for them. */
      readonly leftOver: number;
      readonly prompt: string;
      readonly note?: string;
    }
  | {
      /**
       * The code agent's turn over a hand-written repo finished (route 'agent').
       * `ok` false: it ran but changed nothing that stuck (failed, refused, or undone by Volition).
       */
      readonly status: 'edited';
      readonly route: 'agent';
      readonly ok: boolean;
      readonly agentName: string;
      /** Repo Studio's turn id: the same change is listed (and undoable) in Studio's history. */
      readonly turnId: string;
      /** The checkpoint saved before the edit; restore it from Repository › Changes. */
      readonly checkpoint: { readonly id: string; readonly label: string };
      /** Plain words: what happened. */
      readonly message: string;
      /** The agent's own one-line reply. */
      readonly reply: string;
      /** Files the edit wrote and kept. */
      readonly changed: readonly string[];
      /** Sensitive writes Volition held for the owner's approval (not applied). */
      readonly held: readonly string[];
      /** Files Volition's rules kept out of this heal (locked or needing approval), with why. */
      readonly guarded: readonly { readonly file: string; readonly reason: string }[];
      /** True when a write broke the repo's Volition rules and the whole edit was put back. */
      readonly undone: boolean;
      readonly outcomes: readonly VibecheckHealOutcome[];
      readonly resolved: number;
      readonly remaining: number;
      /** Findings in the re-checked files that were not there before. */
      readonly introduced: readonly { readonly file: string; readonly line: number; readonly ruleId: string | null; readonly message: string }[];
      /** The re-check's result, to replace the one on screen (null when the re-check failed). */
      readonly result: VibecheckResult | null;
      readonly findings: number;
      readonly files: number;
      readonly leftOver: number;
      readonly prompt: string;
      readonly advice: readonly VibecheckHealAdvice[];
      readonly note?: string;
    }
  | {
      /**
       * unavailable: nothing here can apply the fix (remote runtime, no coding agent, no checkpoint
       *   possible, every file guarded); `route` 'advice' when that was known before the click.
       * busy: the agent is mid-turn on this repo.
       */
      readonly status: 'unavailable' | 'busy';
      readonly route?: VibecheckHealMode;
      readonly message: string;
      readonly findings: number;
      readonly files: number;
      readonly leftOver: number;
      /** The same request, to copy and paste anywhere. */
      readonly prompt: string;
      /** Each finding explained (why, how to fix, how to verify). */
      readonly advice?: readonly VibecheckHealAdvice[];
      readonly guarded?: readonly { readonly file: string; readonly reason: string }[];
    };

export interface VibecheckRoastRef {
  readonly file: string;
  readonly line: number;
  readonly severity: VibecheckSeverity;
  readonly ruleId: string | null;
  readonly message: string;
}

export interface VibecheckRoastArea {
  readonly key: string;
  readonly label: string;
  readonly count: number;
  readonly files: number;
  readonly worst: VibecheckSeverity;
  /** One plain, slightly cheeky line built from this area's count and spread. */
  readonly line: string;
  /** The most severe few, with file and line. */
  readonly refs: readonly VibecheckRoastRef[];
}

export interface VibecheckRoastReport {
  readonly ok: boolean;
  readonly root: string;
  /** cli: `vibecheck roast --json`. scan: this app's last check (the CLI found nothing, or the owner asked). */
  readonly source: 'cli' | 'scan';
  readonly ranAt: string;
  /** VibeCheck's trust score over these findings (CLI) or the code-health score (scan). Not a ship decision. */
  readonly score: number | null;
  readonly grade: string | null;
  readonly verdict: string;
  readonly total: number;
  readonly critical: number;
  readonly areas: readonly VibecheckRoastArea[];
  /** Why the source is what it is, when that needs saying. */
  readonly note?: string;
  /** The CLI's own message when the roast did not run. */
  readonly error?: string;
}

export interface VibecheckRoastOptions {
  /** 'scan' skips the CLI and roasts this app's last check. Default 'cli'. */
  readonly source?: 'cli' | 'scan';
}

export interface VibecheckHealBridge {
  /** Proposes the deterministic fixes for these findings (keys from findingKey). Reads only; writes nothing. */
  vibecheckFixPreview(root: string, keys: readonly string[]): Promise<VibecheckFixPreview>;
  /** Writes exactly a preview's diffs, refusing if any file changed since; then re-checks those files. */
  vibecheckFixApply(root: string, previewId: string): Promise<VibecheckFixApplyResult>;
  /** Where a Heal on this repo would go (ISL → Morf, hand-written → code agent, else advice). Reads only. */
  vibecheckHealRoute(root: string): Promise<VibecheckHealRoute>;
  /**
   * Heals these findings (capped at HEAL_MAX_FINDINGS) along vibecheckHealRoute: an ISL repo's turn is
   * sent to Morf and returns at once ('sent'); a hand-written repo's code edit runs to the end and returns
   * the re-check ('edited'); otherwise the advice ('unavailable').
   */
  vibecheckHeal(root: string, keys: readonly string[]): Promise<VibecheckHealResult>;
  /** Runs the VibeCheck CLI's roast over the repo (streams as tool `vibecheck-roast`). */
  vibecheckRoast(root: string, options?: VibecheckRoastOptions): Promise<VibecheckRoastReport>;
}
