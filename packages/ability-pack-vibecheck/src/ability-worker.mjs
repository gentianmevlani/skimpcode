/**
 * Runs one VibeCheck ability in a worker thread, then exits. Reading, parsing and scanning a repository takes
 * seconds to minutes of plain CPU work; on the calling thread the desktop app could not answer a click.
 */
import { deserialize, serialize } from 'node:v8';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { runVibecheckArchitectureRoutes } from './abilities/architecture-routes.mjs';
import { runVibecheckCodeGraph } from './abilities/code-graph.mjs';
import { runVibecheckImpactRadius } from './abilities/impact-radius.mjs';
import { runVibecheckRegressionDelta } from './abilities/regression-delta.mjs';
import { runVibecheckReleaseReadiness } from './abilities/release-readiness.mjs';
import { runVibecheckSecurityScan } from './abilities/security-scan.mjs';
import { AbilityContractError } from './security.mjs';

const EXECUTORS = Object.freeze({
  'vibecheck.code_graph': runVibecheckCodeGraph,
  'vibecheck.architecture_routes': runVibecheckArchitectureRoutes,
  'vibecheck.security_scan': runVibecheckSecurityScan,
  'vibecheck.impact_radius': runVibecheckImpactRadius,
  'vibecheck.regression_delta': runVibecheckRegressionDelta,
  'vibecheck.release_readiness': runVibecheckReleaseReadiness,
});

const RAW_GRAPH = '_rawGraph';
/** List items per part: a code graph is megabytes, and the caller unpacks it one part at a time. */
const PART_ITEMS = 1000;

/** An output as `[key, bytes]` parts. Shared memory, so a later ability can be handed the same bytes. */
function pack(output) {
  const parts = [];
  const add = (key, value) => {
    const bytes = serialize(value);
    const shared = new Uint8Array(new SharedArrayBuffer(bytes.length));
    shared.set(bytes);
    parts.push([key, shared]);
  };
  for (const [key, value] of Object.entries(output)) {
    add(key, Array.isArray(value) ? value.slice(0, PART_ITEMS) : value);
    if (Array.isArray(value)) for (let i = PART_ITEMS; i < value.length; i += PART_ITEMS) add(key, value.slice(i, i + PART_ITEMS));
  }
  // Not enumerable: impact_radius reads it, receipts and callers never see it.
  if (output[RAW_GRAPH]) add(RAW_GRAPH, output[RAW_GRAPH]);
  return parts;
}

function unpackPart(output, [key, shared]) {
  const value = deserialize(Buffer.from(shared));
  if (key === RAW_GRAPH) Object.defineProperty(output, key, { value, enumerable: false, configurable: true });
  else if (Object.hasOwn(output, key)) for (const item of value) output[key].push(item);
  else output[key] = value;
}

class Packed {
  constructor(parts) { this.packed = parts; }
}

/** Outputs handed out by `runAbility`, so passing one to the next ability copies nothing. */
const partsOf = new WeakMap();
const mapInputs = (input, fn) => {
  const each = (value) => Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fn(v)]));
  const mapped = each(input);
  if (input.upstreamOutputs && typeof input.upstreamOutputs === 'object') mapped.upstreamOutputs = each(input.upstreamOutputs);
  return mapped;
};

export async function runAbility(abilityId, input) {
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { abilityId, input: mapInputs(input, (v) => (partsOf.has(v) ? new Packed(partsOf.get(v)) : v)) },
  });
  const reply = await new Promise((done, fail) => {
    worker.once('message', done);
    worker.once('error', fail);
    worker.once('exit', (code) => fail(new Error(`${abilityId} stopped early (exit ${code}).`)));
  });
  if (reply.refused) {
    const { code, message, detail } = reply.refused;
    throw Object.assign(new AbilityContractError(code, message, detail), { message });
  }
  if (reply.error) throw reply.error;
  const output = {};
  for (const part of reply.parts) {
    if (part[0] === RAW_GRAPH) continue;
    unpackPart(output, part);
    await new Promise((next) => { setImmediate(next); });
  }
  partsOf.set(output, reply.parts);
  return output;
}

if (!isMainThread && workerData?.abilityId && Object.hasOwn(EXECUTORS, workerData.abilityId)) {
  const input = mapInputs(workerData.input, (value) => {
    if (!Array.isArray(value?.packed)) return value;
    const output = {};
    for (const part of value.packed) unpackPart(output, part);
    return output;
  });
  try {
    parentPort.postMessage({ parts: pack(await EXECUTORS[workerData.abilityId](input)) });
  } catch (error) {
    parentPort.postMessage(error instanceof AbilityContractError
      ? { refused: { code: error.code, message: error.message, detail: error.detail } }
      : { error });
  }
}
