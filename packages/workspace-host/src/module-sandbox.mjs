// This program runs entirely inside QuickJS Wasm. Each invocation gets one
// input, a closed graph of transpiled modules and a fresh heap. Expected
// values and the comparison never enter the guest.
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core';
import variant from '@jitl/quickjs-wasmfile-release-sync';

function guest(graph, entry, name, args) {
  'use strict';
  const tags = { undefined, NaN, '-0': -0, Infinity, '-Infinity': -Infinity };
  function decode(x) {
    if (!x || typeof x !== 'object') return x;
    if (Object.hasOwn(x, '__darwinTag')) return tags[x.__darwinTag];
    for (const k of Object.keys(x)) x[k] = decode(x[k]);
    return x;
  }
  // Reject sparse arrays, cycles, functions, accessors, host-like values and
  // forged tags. Do not call an output's toJSON method.
  const stringify = JSON.stringify;
  const keys = Reflect.ownKeys;
  const descriptor = Object.getOwnPropertyDescriptor;
  const prototype = Object.getPrototypeOf;
  const array = Array.isArray;
  const plain = Object.prototype;
  const finite = Number.isFinite;
  const same = Object.is;
  const promise = Promise;
  let remaining = 4096;
  function encode(x, depth) {
    if (depth > 16 || --remaining < 0) throw Error();
    if (x === undefined || (typeof x === 'number' && (!finite(x) || same(x, -0))))
      return '{"__darwinTag":' + stringify(same(x, -0) ? '-0' : '' + x) + '}';
    if (x === null || typeof x === 'boolean' || typeof x === 'number' || typeof x === 'string') {
      if (typeof x === 'string' && x.length > 4096) throw Error();
      return stringify(x);
    }
    if (typeof x !== 'object') throw Error();
    const list = array(x);
    if (!list && prototype(x) !== plain && prototype(x) !== null) throw Error();
    const names = keys(x);
    if (list && names.length !== x.length + 1) throw Error();
    let out = list ? '[' : '{';
    for (let i = 0; i < names.length; i++) {
      const k = names[i];
      if (list && k === 'length') continue;
      if (typeof k !== 'string' || k === '__darwinTag' || k === '__proto__' || (list && k !== '' + i)) throw Error();
      const d = descriptor(x, k);
      if (!d.enumerable || !('value' in d)) throw Error();
      if (i) out += ',';
      if (!list) out += stringify(k) + ':';
      out += encode(d.value, depth + 1);
      if (out.length > 32768) throw Error();
    }
    return out + (list ? ']' : '}');
  }

  const cache = Object.create(null);
  const factory = Function;
  const own = Object.hasOwn;
  globalThis.Date = undefined;
  Math.random = undefined;
  function load(id) {
    if (!own(graph, id)) throw Error();
    if (cache[id]) return cache[id].exports;
    const [code, imports] = graph[id];
    const mod = cache[id] = { exports: {} };
    // Construct in the guest global scope, outside this loader's closure.
    const execute = factory('module', 'exports', 'require', code);
    execute(mod, mod.exports, specifier => {
      if (typeof specifier !== 'string' || !own(imports, specifier)) throw Error();
      return load(imports[specifier]);
    });
    return mod.exports;
  }
  const inputs = decode(args);
  const exports = load(entry);
  if (!own(exports, name) || typeof exports[name] !== 'function') return 'missing';
  const fn = exports[name];
  let value;
  try { value = fn(...inputs); }
  catch { return 'threw'; }
  if (value instanceof promise) return (async () => {
    let resolved;
    try { resolved = await value; } catch { return 'threw'; }
    return encode(resolved, 0);
  })();
  return encode(value, 0);
}

export const threw = Symbol('guest exception');

export async function createSandbox() {
  const wasm = await newQuickJSWASMModuleFromVariant(variant);
  const prefix = '(' + guest.toString() + ')(';
  return (graph, file, name, args) => {
    const vm = wasm.newContext();
    try {
      vm.runtime.setMemoryLimit(24 * 1024 * 1024);
      vm.runtime.setMaxStackSize(512 * 1024);
      const deadline = performance.now() + 100;
      vm.runtime.setInterruptHandler(() => performance.now() >= deadline);
      const code = prefix + graph + ',' + JSON.stringify(file) + ',' + JSON.stringify(name) +
        ',JSON.parse(' + JSON.stringify(JSON.stringify(args)) + '))';
      const result = vm.evalCode(code, 'probe.js', { type: 'global' });
      if (result.error) {
        result.error.dispose();
        throw Error('MODULE_UNVERIFIED');
      }
      let text;
      try {
        if (vm.typeof(result.value) === 'string') text = vm.getString(result.value);
        else {
          const jobs = vm.runtime.executePendingJobs(1024);
          if (jobs.error) { jobs.error.dispose(); throw Error('MODULE_UNVERIFIED'); }
          const state = vm.getPromiseState(result.value);
          if (state.type !== 'fulfilled') {
            if (state.type === 'rejected') state.error.dispose();
            throw Error('MODULE_UNVERIFIED');
          }
          try { text = vm.getString(state.value); } finally { state.value.dispose(); }
        }
      } finally { result.value.dispose(); }
      if (text === 'missing') throw Error('GUARD_TARGET_MISSING');
      if (text === 'threw') return threw;
      if (text.length > 32768) throw Error('MODULE_UNVERIFIED');
      return JSON.parse(text);
    } finally { vm.dispose(); }
  };
}
