import assert from 'node:assert/strict';
import test from 'node:test';
import { compileDependencies, fitsComposition, resolveCompositionGraph } from '../src/composition.mjs';

const pin = id => ({ id, hash: 'hash-' + id });
const resolve = (links, roots) => resolveCompositionGraph(roots.map(id => ({ id })), ({ id }) => ({
  pin: pin(id), pins: links[id], dep: { capId: id, sourceText: 'original' },
}));

test('shared helpers keep ordered aliases even when the second root is nested in the first', () => {
  const links = { adjusted: [pin('checkout'), pin('increment')], checkout: [pin('double'), pin('fee')] };
  const graph = resolve(links, ['adjusted', 'checkout']);
  assert.deepEqual(graph.roots.map(n => n.calls), [3, 2]);
  const deps = compileDependencies(graph);
  assert.equal(deps.length, 5);
  assert.equal(deps.find(d => d.capId === 'checkout').jsName, 'stepTwo');
  assert.match(deps.find(d => d.capId === 'adjusted').sourceText, /stepTwo\(x\)/);
  links.adjusted[0].hash = 'different';
  assert.equal(resolve(links, ['checkout', 'adjusted']), null);
});

test('cycles, missing pins and repeated siblings fail closed', () => {
  for (const children of [[pin('outer'), pin('x')], [{ id: 'x' }, pin('y')], [pin('x'), pin('x')]]) {
    assert.equal(resolve({ outer: [pin('inner'), pin('z')], inner: children }, ['outer']), null);
  }
});

test('expansion counts every call through a shared branch, not only distinct helpers', () => {
  const links = {};
  for (let i = 1; i <= 6; i++) {
    for (const name of ['a', 'b']) links[name + i] = [pin('a' + (i - 1)), pin('b' + (i - 1))];
  }
  assert.equal(fitsComposition(resolve(links, ['a5', 'b5']).roots), true);
  assert.equal(fitsComposition(resolve(links, ['a6', 'b0']).roots), false);
  links.tooLarge = [pin('a6'), pin('b0')];
  assert.equal(resolve(links, ['tooLarge']), null);
});
