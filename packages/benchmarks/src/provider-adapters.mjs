/**
 * Multi-Provider Adapters, Host Compute Pricing, and Fail-Closed Spend Circuit Breaker
 * (`@islx/benchmarks`).
 *
 * Truthfulness & Spend Guarantees:
 *   - `fabricatedTokens: false` ALWAYS across both simulated and live modes.
 *   - Default mode is `CALIBRATED_SIMULATION_WITH_REAL_RESOLVER_AND_EXECUTION` with `$0.00` live spend.
 *   - Live LLM API calls are gated behind BOTH `ISLX_BENCH_LIVE_APPROVED=1` AND explicit
 *     `authorizeLiveUsd > 0` (CLI `--authorize-live-usd`), enforced by a fail-closed budget circuit breaker.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const EXECUTION_MODE_SIMULATED = 'CALIBRATED_SIMULATION_WITH_REAL_RESOLVER_AND_EXECUTION';
export const EXECUTION_MODE_LIVE = 'LIVE_LLM_PROVIDER_WITH_REAL_RESOLVER_AND_EXECUTION';

/**
 * Benchmark rate assumptions per million tokens. These cannot establish a billed amount.
 */
export const PROVIDER_RATES_PER_1M_USD = Object.freeze({
  'openai:gpt-5.4': Object.freeze({
    provider: 'openai',
    model: 'gpt-5.4',
    tier: 'frontier',
    input: 2.5,
    cachedInput: 0.25,
    output: 15.0,
    ttftMs: 420,
    tokPerSec: 95,
  }),
  'anthropic:claude-sonnet-4-5': Object.freeze({
    provider: 'anthropic',
    model: 'claude-sonnet-4-5',
    tier: 'frontier',
    input: 3.0,
    cachedInput: 0.3,
    output: 15.0,
    ttftMs: 480,
    tokPerSec: 85,
  }),
  'google:gemini-3.5-flash': Object.freeze({
    provider: 'google',
    model: 'gemini-3.5-flash',
    tier: 'fast',
    input: 0.3,
    cachedInput: 0.075,
    output: 2.5,
    ttftMs: 210,
    tokPerSec: 260,
  }),
  'cerebras:gpt-oss-120b': Object.freeze({
    provider: 'cerebras',
    model: 'gpt-oss-120b',
    tier: 'fast',
    input: 0.35,
    cachedInput: 0.35,
    output: 0.75,
    ttftMs: 65,
    tokPerSec: 2400,
  }),
  'local:qwen3-32b': Object.freeze({
    provider: 'local',
    model: 'qwen3-32b',
    tier: 'local',
    input: 0.0,
    cachedInput: 0.0,
    output: 0.0,
    ttftMs: 140,
    tokPerSec: 110,
  }),
  'openrouter:stealth/tinsel-alpha': Object.freeze({
    provider: 'openrouter',
    model: 'stealth/tinsel-alpha',
    tier: 'frontier',
    input: 2.5,
    cachedInput: 0.25,
    output: 15.0,
    requestZeroPrice: true,
    ttftMs: 420,
    tokPerSec: 95,
  }),
  'ollama:qwen2.5-coder:3b': Object.freeze({
    provider: 'ollama',
    model: 'qwen2.5-coder:3b',
    tier: 'local',
    input: 0.06,
    cachedInput: 0.06,
    output: 0.12,
    requestZeroPrice: true,
    ttftMs: 120,
    tokPerSec: 62,
  }),
});

export const PROVIDER_ENDPOINTS = Object.freeze({
  openai: 'https://api.openai.com/v1/chat/completions',
  anthropic: 'https://api.anthropic.com/v1/messages',
  google: 'https://generativelanguage.googleapis.com/v1beta/models',
  cerebras: 'https://api.cerebras.ai/v1/chat/completions',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
  ollama: 'http://127.0.0.1:11434/v1/chat/completions',
  local: 'http://127.0.0.1:8000/v1/chat/completions',
});

function resolveEnvApiKeyForProvider(provider) {
  if (provider === 'openai') return process.env.OPENAI_API_KEY || null;
  if (provider === 'anthropic') return process.env.ANTHROPIC_API_KEY || null;
  if (provider === 'google') return process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || null;
  if (provider === 'cerebras') return process.env.CEREBRAS_API_KEY || null;
  if (provider === 'openrouter') {
    if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY.trim();
    const cfg = path.join(os.homedir(), '.config', 'islx', 'openrouter.env');
    if (fs.existsSync(cfg)) {
      for (const line of fs.readFileSync(cfg, 'utf8').split('\n')) {
        const t = line.trim();
        if (!t || t.startsWith('#')) continue;
        if (t.startsWith('sk-or-')) return t;
        const eq = t.indexOf('=');
        if (eq !== -1 && t.slice(0, eq).trim() === 'OPENROUTER_API_KEY') {
          return t.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
        }
      }
    }
  }
  return null;
}

export const HOST_COMPUTE_PRICING = Object.freeze({
  vcpuUsdPerSecond: 0.000048,
  wallUsdPerSecond: 0.0001,
});

/**
 * Computes explicit USD cost for host CPU + wall execution (SMT/resolver/Wasm/node).
 */
export function computeHostComputeUsd(cpuMs = 0, wallMs = 0) {
  const cpu = Math.max(0, Number(cpuMs) || 0);
  const wall = Math.max(0, Number(wallMs) || 0);
  const cpuCost = (cpu / 1000) * HOST_COMPUTE_PRICING.vcpuUsdPerSecond;
  const wallCost = (wall / 1000) * HOST_COMPUTE_PRICING.wallUsdPerSecond;
  return Number((cpuCost + wallCost).toFixed(8));
}

/**
 * Deterministic token estimate (~4 chars/token + framing overhead) over actual prompt/output strings.
 * Used exclusively in calibrated simulation (`liveProviderVerified: false`, `fabricatedTokens: false`).
 */
export function countDeterministicTokens(text) {
  const s = String(text || '');
  if (!s) return 0;
  const pieces = s.split(/(\s+|[^A-Za-z0-9_]+)/).filter((tok) => tok && !/^\s+$/.test(tok));
  let tokens = 4;
  for (const p of pieces) {
    tokens += Math.max(1, Math.ceil(p.length / 4));
  }
  return tokens;
}

export function resolveRateSpec(provider, model) {
  const key = `${provider}:${model}`;
  if (PROVIDER_RATES_PER_1M_USD[key]) return PROVIDER_RATES_PER_1M_USD[key];
  const fallback = Object.values(PROVIDER_RATES_PER_1M_USD).find((r) => r.provider === provider);
  return fallback || PROVIDER_RATES_PER_1M_USD['openai:gpt-5.4'];
}

export function computeInferenceUsd(rateSpec, { promptTokens = 0, cachedPromptTokens = 0, completionTokens = 0 } = {}) {
  const uncachedIn = Math.max(0, Number(promptTokens) - Math.max(0, Number(cachedPromptTokens)));
  const cachedIn = Math.max(0, Number(cachedPromptTokens));
  const out = Math.max(0, Number(completionTokens));
  const usd =
    (uncachedIn / 1_000_000) * Number(rateSpec.input || 0) +
    (cachedIn / 1_000_000) * Number(rateSpec.cachedInput ?? rateSpec.input ?? 0) +
    (out / 1_000_000) * Number(rateSpec.output || 0);
  return Number(usd.toFixed(8));
}

export function estimateProviderCallLatencyMs(rateSpec, completionTokens = 0) {
  const ttft = Number(rateSpec.ttftMs || 200);
  const tps = Math.max(1, Number(rateSpec.tokPerSec || 100));
  return Number((ttft + (Math.max(0, completionTokens) / tps) * 1000).toFixed(3));
}

/**
 * Fail-closed budget circuit breaker for live LLM spend.
 */
export function createBudgetCircuitBreaker({
  liveRequested = false,
  envApproved = process.env.ISLX_BENCH_LIVE_APPROVED === '1',
  authorizeLiveUsd = 0,
} = {}) {
  // Round reservations up, limits down. Never authorize a non-finite amount.
  const units = 1e9;
  const amount = value => Number.isFinite(value) && value >= 0 && Number.isSafeInteger(Math.ceil(value * units));
  const cap = amount(authorizeLiveUsd) ? Math.floor(authorizeLiveUsd * units) : 0;
  const authorized = liveRequested === true && envApproved === true && cap > 0;
  let committed = 0;
  let reserved = 0;
  let reportedUsd = 0;
  let unpricedCalls = 0;
  let callsAttempted = 0;
  let callsBlocked = 0;
  let inFlight = 0;
  let blocked = false;

  function check(estimate) {
    if (!authorized) {
      callsBlocked++;
      return { allowed: false, code: 'LIVE_SPEND_NOT_AUTHORIZED',
        reason: 'Live calls require approval and a positive finite spending limit.' };
    }
    if (blocked || !amount(estimate) || Math.ceil(estimate * units) > cap - committed - reserved) {
      callsBlocked++;
      return { allowed: false, code: 'BUDGET_CIRCUIT_BREAKER_TRIPPED',
        reason: 'The requested reservation is invalid or exceeds the remaining budget.' };
    }
    return { allowed: true, code: 'AUTHORIZED' };
  }

  function settle(held, actual, failed) {
    reserved -= held;
    if (!amount(actual)) {
      // Without a reported price, keep the full reservation. The estimate is
      // used for the budget only, never returned as a provider charge.
      committed += held;
      unpricedCalls++;
    } else {
      const charged = Math.ceil(actual * units);
      reportedUsd += actual;
      committed += charged;
    }
    if (failed || committed >= cap) blocked = true;
  }

  return {
    authorized,
    maxUsd: cap / units,
    get spentUsd() { return inFlight || unpricedCalls ? null : reportedUsd; },
    get remainingUsd() { return Math.max(0, cap - committed - reserved) / units; },
    get tripped() { return blocked; },
    canSpend(estimate = 0) { return check(estimate); },
    reserve(estimate) {
      const decision = check(estimate);
      if (!decision.allowed) return decision;
      const held = Math.ceil(estimate * units);
      reserved += held;
      inFlight++;
      callsAttempted++;
      let open = true;
      return { ...decision, settle(actual, failed = false) {
        if (!open) throw new Error('Budget reservation already settled.');
        open = false;
        inFlight--;
        settle(held, actual, failed || (amount(actual) && Math.ceil(actual * units) > held));
      } };
    },
    recordSpend(actual) {
      callsAttempted++;
      settle(0, actual, !amount(actual));
      return this.snapshot();
    },
    snapshot() {
      return {
        authorized, liveRequested: Boolean(liveRequested), envApproved: Boolean(envApproved),
        maxUsd: this.maxUsd, spentUsd: this.spentUsd, remainingUsd: this.remainingUsd,
        reservedUsd: reserved / units, committedUsd: committed / units, reportedUsd, unpricedCalls,
        inFlight, callsAttempted, callsBlocked, tripped: blocked,
      };
    },
  };
}

/**
 * Creates a provider adapter for OpenAI, Anthropic, Google Gemini, Cerebras, or Local OpenAI-compatible endpoints.
 * In calibrated simulation mode (default), performs zero network calls (`liveSpendUsd: 0`, `fabricatedTokens: false`).
 */
export function createProviderAdapter({
  provider = 'openai',
  model = null,
  apiKey = null,
  baseUrl = null,
  live = false,
  circuitBreaker = null,
  fetchImpl = globalThis.fetch,
  simulatedHandler = null,
} = {}) {
  const rateSpec = resolveRateSpec(provider, model || '');
  const resolvedModel = model || rateSpec.model;
  const endpoint = baseUrl || PROVIDER_ENDPOINTS[provider];
  if (!endpoint) {
    throw new Error(`Unsupported provider "${provider}". Supported: ${Object.keys(PROVIDER_ENDPOINTS).join(', ')}`);
  }

  return {
    provider,
    model: resolvedModel,
    tier: rateSpec.tier,
    rateSpec,
    endpoint,

    async complete({
      systemPrompt = '',
      userPrompt = '',
      cachedPromptTokens = 0,
      maxTokens = 512,
      metadata = {},
    } = {}) {
      const t0 = performance.now();

      if (!live) {
        const simResult =
          typeof simulatedHandler === 'function'
            ? await simulatedHandler({ provider, model: resolvedModel, systemPrompt, userPrompt, metadata })
            : { text: '{"status":"SIMULATED_OK"}' };

        const hostWallMs = Number((performance.now() - t0).toFixed(4));
        const outputText = typeof simResult === 'string' ? simResult : String(simResult?.text ?? '');
        const promptTokens = countDeterministicTokens(`${systemPrompt}\n${userPrompt}`);
        const boundedCached = Math.min(promptTokens, Math.max(0, Number(cachedPromptTokens) || 0));
        const completionTokens = countDeterministicTokens(outputText);
        const modeledInferenceUsd = computeInferenceUsd(rateSpec, {
          promptTokens,
          cachedPromptTokens: boundedCached,
          completionTokens,
        });
        const modeledLatencyMs = estimateProviderCallLatencyMs(rateSpec, completionTokens);

        return {
          ok: true,
          executionMode: EXECUTION_MODE_SIMULATED,
          provider,
          model: resolvedModel,
          text: outputText,
          promptTokens,
          cachedPromptTokens: boundedCached,
          completionTokens,
          totalTokens: promptTokens + completionTokens,
          modeledInferenceUsd,
          liveSpendUsd: 0,
          modeledLatencyMs,
          hostWallMs,
          liveProviderVerified: false,
          fabricatedTokens: false,
          tokenSource: 'deterministic-character-estimate',
          payload: typeof simResult === 'object' && simResult !== null ? simResult : null,
        };
      }

      // Live mode: enforce fail-closed budget circuit breaker
      const breaker = circuitBreaker || createBudgetCircuitBreaker({ liveRequested: true, authorizeLiveUsd: 0 });
      const failure = (code, reason, attempted = false) => ({
        ok: false, executionMode: EXECUTION_MODE_LIVE, code, reason, provider, model: resolvedModel,
        promptTokens: attempted ? null : 0, cachedPromptTokens: attempted ? null : 0,
        completionTokens: attempted ? null : 0, totalTokens: attempted ? null : 0,
        modeledInferenceUsd: attempted ? null : 0, liveSpendUsd: attempted ? null : 0,
        hostWallMs: performance.now() - t0, liveProviderVerified: false, fabricatedTokens: false,
      });
      // Never read provider credentials on a policy or pricing refusal.
      if (process.env.ISLX_ZERO_LIVE_SPEND === '1' || process.env.ISLX_BENCH_LIVE_APPROVED !== '1')
        return failure('LIVE_SPEND_NOT_AUTHORIZED', 'Live provider requests are disabled.');
      if (!Number.isSafeInteger(maxTokens) || maxTokens <= 0 || typeof systemPrompt !== 'string' || typeof userPrompt !== 'string')
        return failure('INVALID_PROVIDER_REQUEST', 'Expected string prompts and a positive token limit.');
      if (typeof resolvedModel !== 'string' || !resolvedModel.trim())
        return failure('UNPRICED_ROUTE', 'Model must match the selected rate.');
      const freeRoute = provider === 'openrouter' && (resolvedModel.endsWith(':free') ||
        (resolvedModel === rateSpec.model && rateSpec.requestZeroPrice));
      const local = provider === 'local' || provider === 'ollama';
      if (rateSpec.provider !== provider || (!freeRoute && !local && rateSpec.model !== resolvedModel) ||
          ((local || freeRoute) && endpoint !== PROVIDER_ENDPOINTS[provider]))
        return failure('UNPRICED_ROUTE', 'No matching rate and endpoint for this provider model.');
      // Reserve full requested output, uncompressed input and framing. A
      // caller's cache hint cannot reduce the amount held for a live call.
      const inputReserve = Buffer.byteLength(JSON.stringify([
        { role: 'system', content: systemPrompt }, { role: 'user', content: userPrompt },
      ]));
      const estimate = local || freeRoute ? 0 :
        (inputReserve * rateSpec.input + maxTokens * rateSpec.output) / 1_000_000;
      const gate = breaker.canSpend(estimate);
      if (!gate.allowed) return failure(gate.code, gate.reason);
      const effectiveKey = apiKey || (fetchImpl === globalThis.fetch && endpoint === PROVIDER_ENDPOINTS[provider]
        ? resolveEnvApiKeyForProvider(provider) : null);
      if (!local && (!effectiveKey || !String(effectiveKey).trim()))
        return failure('LIVE_API_KEY_MISSING', 'No key for the requested provider.');
      const reservation = breaker.reserve(estimate);
      if (!reservation.allowed) return failure(reservation.code, reservation.reason);

      let charge = null;
      let failed = true;
      try {
        let response;
        if (provider === 'anthropic') {
          response = await fetchImpl(endpoint, {
            method: 'POST', redirect: 'error',
            headers: {
              'content-type': 'application/json',
              'x-api-key': String(effectiveKey).trim(),
              'anthropic-version': '2023-06-01',
            },
            body: JSON.stringify({
              model: resolvedModel,
              max_tokens: maxTokens,
              temperature: 0,
              ...(systemPrompt ? { system: systemPrompt } : {}),
              messages: [{ role: 'user', content: userPrompt }],
            }),
          });
        } else if (provider === 'google') {
          const url = `${endpoint.replace(/\/$/, '')}/${resolvedModel}:generateContent?key=${encodeURIComponent(String(effectiveKey).trim())}`;
          response = await fetchImpl(url, {
            method: 'POST', redirect: 'error',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              ...(systemPrompt ? { systemInstruction: { parts: [{ text: systemPrompt }] } } : {}),
              contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
              generationConfig: { temperature: 0, maxOutputTokens: maxTokens },
            }),
          });
        } else {
          const headers = { 'content-type': 'application/json' };
          if (effectiveKey && String(effectiveKey).trim()) {
            headers.authorization = `Bearer ${String(effectiveKey).trim()}`;
          }
          response = await fetchImpl(endpoint, {
            method: 'POST', redirect: 'error',
            headers,
            body: JSON.stringify({
              model: resolvedModel,
              temperature: 0,
              max_tokens: maxTokens,
              ...(freeRoute ? { provider: { max_price: { prompt: 0, completion: 0, request: 0 } } } : {}),
              messages: [
                ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
                { role: 'user', content: userPrompt },
              ],
            }),
          });
        }

        if (!response.ok) return failure('HTTP_' + response.status, 'Provider returned an HTTP error.', true);
        const json = await response.json();
        const hostWallMs = Number((performance.now() - t0).toFixed(4));
        const usage = provider === 'google' ? json?.usageMetadata : json?.usage;
        const value = usage?.cost;
        if (typeof value === 'number' && Number.isFinite(value) && value >= 0) charge = value;
        const valid = n => Number.isSafeInteger(n) && n >= 0;
        let text, promptTokens, completionTokens, cached;
        if (provider === 'anthropic') {
          text = json?.content?.map(b => b.text ?? '').join('\n');
          const input = usage?.input_tokens;
          cached = usage?.cache_read_input_tokens;
          const written = usage?.cache_creation_input_tokens;
          if (valid(input) && (cached === undefined || valid(cached)) && (written === undefined || valid(written)))
            promptTokens = input + (cached ?? 0) + (written ?? 0);
          completionTokens = usage?.output_tokens;
        } else if (provider === 'google') {
          text = json?.candidates?.[0]?.content?.parts?.map(p => p.text ?? '').join('\n');
          promptTokens = usage?.promptTokenCount;
          const tokens = usage?.candidatesTokenCount;
          const thoughts = usage?.thoughtsTokenCount;
          if (valid(tokens) && (thoughts === undefined || valid(thoughts))) completionTokens = tokens + (thoughts ?? 0);
          cached = usage?.cachedContentTokenCount;
        } else {
          text = json?.choices?.[0]?.message?.content;
          promptTokens = usage?.prompt_tokens;
          completionTokens = usage?.completion_tokens;
          cached = usage?.prompt_tokens_details?.cached_tokens;
        }
        const invalid = (code, reason) => ({ ...failure(code, reason, true), liveSpendUsd: charge });
        if (!valid(promptTokens) || !valid(completionTokens) || !valid(promptTokens + completionTokens) ||
            (cached !== undefined && (!valid(cached) || cached > promptTokens)))
          return invalid('PROVIDER_USAGE_UNAVAILABLE', 'Provider token counts missing or inconsistent.');
        if (typeof text !== 'string' || !text.trim() || json.error)
          return invalid('PROVIDER_RESULT_UNAVAILABLE', 'Provider returned no usable response.');
        const modeledInferenceUsd = computeInferenceUsd(rateSpec, {
          promptTokens, cachedPromptTokens: cached ?? 0, completionTokens,
        });
        const overrun = completionTokens > maxTokens || (charge !== null ? charge > estimate :
          !freeRoute && !local && modeledInferenceUsd > estimate);
        failed = overrun;
        return {
          ok: !overrun, executionMode: EXECUTION_MODE_LIVE, provider, model: resolvedModel,
          ...(overrun ? { code: 'BUDGET_RESERVATION_EXCEEDED', reason: 'Provider exceeded its reserved limit.' } : { text }),
          promptTokens, cachedPromptTokens: cached ?? null, completionTokens, totalTokens: promptTokens + completionTokens,
          modeledInferenceUsd, liveSpendUsd: charge, modeledLatencyMs: hostWallMs, hostWallMs,
          liveProviderVerified: !overrun && fetchImpl === globalThis.fetch && endpoint === PROVIDER_ENDPOINTS[provider],
          fabricatedTokens: false, tokenSource: 'live-provider-usage', payload: null,
        };
      } catch {
        return { ...failure('PROVIDER_REQUEST_FAILED', 'Request failed or response was malformed.', true), liveSpendUsd: charge };
      } finally {
        reservation.settle(charge, failed);
      }
    },
  };
}

// Don't grade a failed request as a correct abstention. Preserve spend evidence.
export function requireBenchmarkResponse(result, breaker) {
  if (!result.ok) {
    throw Object.assign(new Error(result.reason ?? 'Benchmark request failed.'), {
      code: result.code, budget: breaker?.snapshot(), liveSpendUsd: result.liveSpendUsd,
    });
  }
}

export function formatProviderSpend(usd) {
  return Number.isFinite(usd) ? '$' + usd : 'unknown';
}
