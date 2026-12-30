/**
 * Ordered, Sequenced, Idempotent, Backpressured Event Stream (`@islx/workspace-host/src/event-stream.mjs`).
 *
 * Replaces status polling (`POLL_MS = 1000`) and O(N) JSONL re-reading buses with:
 *   - Monotonically sequenced events (`seq` + `epoch`)
 *   -Bounded ring buffer (`maxBufferSize`) supporting reconnection & renderer reload recovery (`replaySince`)
 *   - Client-side idempotent deduplication, stale-epoch/out-of-order rejection, and 60Hz frame-budget batching
 *   - Sub-millisecond local delivery latency instrumentation
 */

import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { WORKSPACE_CONTRACT_VERSION } from './contracts.mjs';

export const WORKSPACE_STREAM_EVENT_TYPES = Object.freeze([
  'request_lifecycle',
  'route_decision',
  'tool_activity',
  'model_output',
  'turn_usage',
  'agent_status',
  'tool_invocation',
  'tool_completion',
  'file_modified',
  'file_mutation',
  'diff_available',
  'verification_result',
  'authority_request',
  'authority_resolved',
  'approval_requested',
  'approval_resolved',
  'capability_resolution',
  'capability_admitted',
  'capability_reverified',
  'capital_event',
  'snapshot_created',
  'rollback_completed',
  'session_updated',
  'state_transition',
  'execution_error',
  'execution_cancelled',
  'execution_completed',
  'turn_completed',
]);

const VALID_EVENT_TYPES = new Set(WORKSPACE_STREAM_EVENT_TYPES);

export class WorkspaceEventStream {
  constructor({ maxBufferSize = 2048, epoch = null } = {}) {
    this.epoch = epoch || `ep_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    this.maxBufferSize = Math.max(64, Number(maxBufferSize) || 2048);
    this._seq = 0;
    this._ringBuffer = [];
    this._subscribers = new Set();
    this._deliveryLatencySamplesMs = [];
    this._emittedEventIds = new Set();
    this._emittedIdQueue = [];
  }

  get currentSeq() {
    return this._seq;
  }

  /**
   * Emits a typed, monotonically sequenced workspace event to all live subscribers
   * and records it in the bounded reconnection ring buffer.
   */
  emit(type, payload = {}, { requestId = null, conversationId = null, eventId = null } = {}) {
    if (!VALID_EVENT_TYPES.has(type)) {
      throw new Error(`INVALID_STREAM_EVENT_TYPE: Unsupported workspace stream event "${type}".`);
    }

    const resolvedEventId = eventId || `ev_${this.epoch}_${this._seq + 1}`;
    if (this._emittedEventIds.has(resolvedEventId)) {
      const existing = this._ringBuffer.find((e) => e.eventId === resolvedEventId);
      return existing || null;
    }

    const t0 = performance.now();
    this._seq += 1;

    const envelope = Object.freeze({
      contractVersion: WORKSPACE_CONTRACT_VERSION,
      epoch: this.epoch,
      seq: this._seq,
      eventId: resolvedEventId,
      type,
      requestId: requestId || payload?.requestId || null,
      conversationId: conversationId || payload?.conversationId || null,
      emittedAtMs: Date.now(),
      timestamp: new Date().toISOString(),
      payload,
    });

    this._emittedEventIds.add(resolvedEventId);
    this._emittedIdQueue.push(resolvedEventId);
    if (this._emittedIdQueue.length > this.maxBufferSize * 2) {
      const evictedId = this._emittedIdQueue.shift();
      if (evictedId) this._emittedEventIds.delete(evictedId);
    }

    this._ringBuffer.push(envelope);
    if (this._ringBuffer.length > this.maxBufferSize) {
      this._ringBuffer.shift();
    }

    for (const listener of this._subscribers) {
      try {
        listener(envelope);
      } catch {
        // Subscriber errors never break host event propagation.
      }
    }

    const dtMs = Number((performance.now() - t0).toFixed(4));
    this._deliveryLatencySamplesMs.push(dtMs);
    if (this._deliveryLatencySamplesMs.length > 1000) {
      this._deliveryLatencySamplesMs.shift();
    }

    return envelope;
  }

  subscribe(listener) {
    if (typeof listener !== 'function') {
      throw new TypeError('WorkspaceEventStream subscriber must be a function.');
    }
    this._subscribers.add(listener);
    return () => {
      this._subscribers.delete(listener);
    };
  }

  /**
   * Replays buffered events strictly after `afterSeq` for renderer reconnection / reload recovery.
   * Signals `resyncRequired: true` if the client's `epoch` mismatches or `afterSeq` fell out of the bounded buffer.
   */
  replaySince(afterSeq = 0, clientEpoch = null) {
    if (clientEpoch && clientEpoch !== this.epoch) {
      return {
        ok: true,
        epoch: this.epoch,
        currentSeq: this._seq,
        resyncRequired: true,
        reason: 'EPOCH_CHANGED',
        events: [],
      };
    }

    const numericAfter = Math.max(0, Number(afterSeq) || 0);
    if (numericAfter === this._seq) {
      return {
        ok: true,
        epoch: this.epoch,
        currentSeq: this._seq,
        resyncRequired: false,
        reason: null,
        events: [],
      };
    }

    if (numericAfter > this._seq) {
      return {
        ok: true,
        epoch: this.epoch,
        currentSeq: this._seq,
        resyncRequired: true,
        reason: 'CLIENT_SEQ_AHEAD_OF_HOST',
        events: [],
      };
    }

    const oldestBufferedSeq = this._ringBuffer[0]?.seq ?? this._seq + 1;
    if (this._ringBuffer.length > 0 && numericAfter + 1 < oldestBufferedSeq) {
      return {
        ok: true,
        epoch: this.epoch,
        currentSeq: this._seq,
        resyncRequired: true,
        reason: 'SEQ_EVICTED_FROM_BOUNDED_BUFFER',
        oldestBufferedSeq,
        events: [],
      };
    }

    const events = this._ringBuffer.filter((ev) => ev.seq > numericAfter);
    return {
      ok: true,
      epoch: this.epoch,
      currentSeq: this._seq,
      resyncRequired: false,
      reason: null,
      events,
    };
  }

  getMetrics() {
    const samples = [...this._deliveryLatencySamplesMs].sort((a, b) => a - b);
    const pick = (p) => {
      if (samples.length === 0) return 0;
      const idx = Math.min(samples.length - 1, Math.max(0, Math.ceil((p / 100) * samples.length) - 1));
      return samples[idx];
    };
    return {
      epoch: this.epoch,
      currentSeq: this._seq,
      bufferedEvents: this._ringBuffer.length,
      maxBufferSize: this.maxBufferSize,
      subscriberCount: this._subscribers.size,
      localDispatchLatencyMs: {
        sampleCount: samples.length,
        p50: pick(50),
        p95: pick(95),
        p99: pick(99),
        max: samples[samples.length - 1] ?? 0,
      },
    };
  }
}

/**
 * Client-side idempotent, ordered, backpressure-aware receiver (`WorkspaceStreamReceiver`).
 *
 * Enforces:
 *   - Duplicate `eventId` / `seq` rejection
 *   - Stale epoch & out-of-order rejection (triggers `onGapDetected` so client fetches `replaySince`)
 *   - Coalesces high-rate `model_output` deltas within `batchWindowMs` (default 8ms, < 1 frame at 60Hz)
 *     so token bursts never rerender the entire conversation per token while lifecycle events flush immediately!
 */
export class WorkspaceStreamReceiver {
  constructor({
    batchWindowMs = 8,
    maxPendingQueue = 512,
    onBatch,
    onGapDetected = null,
    scheduleFn = null,
  } = {}) {
    if (typeof onBatch !== 'function') {
      throw new TypeError('WorkspaceStreamReceiver requires an onBatch callback.');
    }
    this.batchWindowMs = Math.max(0, Number(batchWindowMs) ?? 8);
    this.maxPendingQueue = Math.max(32, Number(maxPendingQueue) || 512);
    this.onBatch = onBatch;
    this.onGapDetected = onGapDetected;
    this.scheduleFn =
      scheduleFn ||
      ((cb) => {
        const timer = setTimeout(cb, this.batchWindowMs);
        return () => clearTimeout(timer);
      });

    this.epoch = null;
    this.lastSeq = 0;
    this._seenEventIds = new Set();
    this._pending = [];
    this._cancelScheduled = null;
    this.stats = {
      accepted: 0,
      duplicatesDropped: 0,
      staleDropped: 0,
      gapsDetected: 0,
      coalescedChunks: 0,
      batchesFlushed: 0,
    };
  }

  reset(newEpoch = null, baseSeq = 0) {
    if (this._cancelScheduled) {
      this._cancelScheduled();
      this._cancelScheduled = null;
    }
    this._pending = [];
    this._seenEventIds.clear();
    this.epoch = newEpoch;
    this.lastSeq = baseSeq;
  }

  ingest(envelope) {
    if (!envelope || typeof envelope !== 'object') return { accepted: false, reason: 'INVALID_ENVELOPE' };
    if (envelope.contractVersion !== WORKSPACE_CONTRACT_VERSION) {
      return { accepted: false, reason: 'VERSION_MISMATCH' };
    }

    if (this.epoch === null) {
      this.epoch = envelope.epoch;
    } else if (envelope.epoch !== this.epoch) {
      this.stats.staleDropped += 1;
      if (this.onGapDetected) {
        this.onGapDetected({ reason: 'EPOCH_CHANGED', expectedEpoch: this.epoch, receivedEpoch: envelope.epoch });
      }
      return { accepted: false, reason: 'EPOCH_MISMATCH' };
    }

    if (this._seenEventIds.has(envelope.eventId)) {
      this.stats.duplicatesDropped += 1;
      return { accepted: false, reason: 'DUPLICATE_EVENT_ID' };
    }

    if (typeof envelope.seq !== 'number' || envelope.seq <= this.lastSeq) {
      this.stats.staleDropped += 1;
      return { accepted: false, reason: 'STALE_OR_DUPLICATE_SEQ' };
    }

    if (this.lastSeq > 0 && envelope.seq > this.lastSeq + 1) {
      this.stats.gapsDetected += 1;
      if (this.onGapDetected) {
        this.onGapDetected({
          reason: 'SEQUENCE_GAP',
          lastSeq: this.lastSeq,
          receivedSeq: envelope.seq,
          epoch: this.epoch,
        });
      }
      return { accepted: false, reason: 'OUT_OF_ORDER_GAP' };
    }

    this.lastSeq = envelope.seq;
    this._seenEventIds.add(envelope.eventId);
    if (this._seenEventIds.size > 4096) {
      const first = this._seenEventIds.values().next().value;
      if (first) this._seenEventIds.delete(first);
    }
    this.stats.accepted += 1;

    // Coalesce adjacent `model_output` chunks for the same `requestId` under backpressure
    const prev = this._pending[this._pending.length - 1];
    if (
      envelope.type === 'model_output' &&
      prev &&
      prev.type === 'model_output' &&
      prev.requestId === envelope.requestId
    ) {
      this._pending[this._pending.length - 1] = {
        ...envelope,
        payload: {
          ...prev.payload,
          ...envelope.payload,
          delta: String(prev.payload?.delta || '') + String(envelope.payload?.delta || ''),
        },
      };
      this.stats.coalescedChunks += 1;
    } else {
      if (this._pending.length >= this.maxPendingQueue) {
        this.flush();
      }
      this._pending.push(envelope);
    }

    const isImmediateControlEvent =
      envelope.type !== 'model_output' || this.batchWindowMs === 0;

    if (isImmediateControlEvent) {
      this.flush();
    } else if (!this._cancelScheduled) {
      this._cancelScheduled = this.scheduleFn(() => {
        this._cancelScheduled = null;
        this.flush();
      });
    }

    return { accepted: true, seq: envelope.seq };
  }

  flush() {
    if (this._cancelScheduled) {
      this._cancelScheduled();
      this._cancelScheduled = null;
    }
    if (this._pending.length === 0) return;
    const batch = this._pending;
    this._pending = [];
    this.stats.batchesFlushed += 1;
    this.onBatch(batch);
  }
}
