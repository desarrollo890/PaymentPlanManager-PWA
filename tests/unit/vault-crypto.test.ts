import test from 'node:test';
import assert from 'node:assert/strict';
import { createVault, unlockVault, recoverVault, changeVaultPassword, encodeJson, decodeJson } from '@paymentplan/crypto';
import { randomUUID } from 'node:crypto';
test('password and independent recovery unlock the same nonextractable key; lock and tampering are enforced', async () => {
  const password = 'Synthetic fixture password 2026';
  const created = await createVault(password), context = { vaultId: created.header.vaultId, keyId: created.header.keyId, blockId: randomUUID(), purpose: 'batch' as const };
  const original = { synthetic: true, principalCents: 12345 };
  const block = await created.cipher.seal(encodeJson(original), context);
  const reopened = await unlockVault(created.header, password); assert.deepEqual(decodeJson(await reopened.open(block, context)), original);
  await assert.rejects(unlockVault(created.header, 'Incorrect synthetic password'));
  await assert.rejects(reopened.open({ ...block, blockId: randomUUID() }, context));
  await assert.rejects(reopened.open({ ...block, ciphertextBase64: block.ciphertextBase64.slice(0, -4) + 'AAAA' }, context));
  const recovered = await recoverVault(created.header, created.recoveryKey, 'New synthetic password 2026');
  assert.deepEqual(decodeJson(await recovered.cipher.open(block, context)), original);
  await assert.rejects(unlockVault(recovered.header, password));
  const after = await unlockVault(recovered.header, 'New synthetic password 2026'); assert.deepEqual(decodeJson(await after.open(block, context)), original);
  created.cipher.lock(); assert.throws(() => created.cipher.seal(encodeJson(original), context), /bloqueada/);
  after.lock(); reopened.lock(); recovered.cipher.lock();
});

test('changing a password preserves encrypted data and recovery without retaining the old password in the new header', async () => {
  const current = 'Synthetic old access 2026', next = 'Synthetic new access 2026';
  const created = await createVault(current);
  const context = { vaultId: created.header.vaultId, keyId: created.header.keyId, blockId: randomUUID(), purpose: 'batch' as const };
  const block = await created.cipher.seal(encodeJson({ synthetic: 42 }), context);
  await assert.rejects(changeVaultPassword(created.header, 'Wrong password 2026', next));
  await assert.rejects(changeVaultPassword(created.header, current, 'short'));
  const header = await changeVaultPassword(created.header, current, next);
  assert.equal(header.keyId, created.header.keyId);
  assert.deepEqual(header.recoveryWrap, created.header.recoveryWrap);
  await assert.rejects(unlockVault(header, current));
  const cipher = await unlockVault(header, next);
  assert.deepEqual(decodeJson(await cipher.open(block, context)), { synthetic: 42 });
  const recovered = await recoverVault(header, created.recoveryKey, 'Synthetic recovery 2026');
  assert.deepEqual(decodeJson(await recovered.cipher.open(block, context)), { synthetic: 42 });
  assert(!JSON.stringify(header).includes(next));
  cipher.lock(); recovered.cipher.lock(); created.cipher.lock();
});
