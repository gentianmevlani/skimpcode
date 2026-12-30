import assert from 'node:assert/strict';
import test from 'node:test';
import { generateEd25519ActorKeys } from '../islx-agent-runtime/src/crypto-canon.mjs';
import { signPublicationWitness, verifyPublicationWitness } from '../packages/compounding-multimodal/src/publication-witness.mjs';

test('B8 approves only exact visual QA counts at the independently authorized visibility', () => {
  const capture = generateEd25519ActorKeys('capture');
  const approver = generateEd25519ActorKeys('approver');
  const other = generateEd25519ActorKeys('other');
  const signOptions = { approverKeys: approver, capturePublicKeyPem: capture.publicKeyPem };
  for (const targetTier of ['ORG_PRIVATE', 'PUBLIC_COMMONS']) {
    const descriptor = { targetTier, checkedTargets: 12, passedTargets: 10 };
    const verifyOptions = { targetTier, capturePublicKeyPem: capture.publicKeyPem, trustedApproverPublicKeyPem: approver.publicKeyPem };
    const signed = signPublicationWitness(descriptor, signOptions);
    assert.equal(signed.ok, true);
    const witness = JSON.parse(JSON.stringify(signed.witness));
    assert.deepEqual(verifyPublicationWitness(witness, verifyOptions), { ok: true, descriptor });
    for (const options of [
      { trustedApproverPublicKeyPem: other.publicKeyPem }, { capturePublicKeyPem: other.publicKeyPem },
      { targetTier: targetTier === 'ORG_PRIVATE' ? 'PUBLIC_COMMONS' : 'ORG_PRIVATE' }, { trustedApproverPublicKeyPem: null },
    ]) assert.equal(verifyPublicationWitness(witness, { ...verifyOptions, ...options }).ok, false);
    for (const changed of [
      { ...witness, descriptor: { ...descriptor, passedTargets: 11 } },
      { ...witness, descriptor: { ...descriptor, note: 'hidden metadata' } },
      { ...witness, rawFixture: Buffer.from('image') },
      { ...witness, signature: Buffer.alloc(64).toString('base64') },
    ]) assert.equal(verifyPublicationWitness(changed, verifyOptions).ok, false);
    for (const added of [
      { proceduralFixtureSeed: 42 }, { rgbaBytes: new Uint8Array(4) }, { rawFixture: 'data:image/png;base64,YQ==' },
      { EXIF: 'private' }, { checkedTargets: '12' }, { passedTargets: 13 }, { passedTargets: -1 },
    ]) assert.equal(signPublicationWitness({ ...descriptor, ...added }, signOptions).ok, false);
    assert.equal(signPublicationWitness(descriptor, {
      ...signOptions, capturePublicKeyPem: approver.publicKeyPem.replaceAll('\n', '\r\n'),
    }).ok, false);
    assert.equal(signPublicationWitness(descriptor, {
      ...signOptions, approverKeys: { publicKeyPem: approver.publicKeyPem, privateKeyPem: other.privateKeyPem },
    }).ok, false);
  }
});
