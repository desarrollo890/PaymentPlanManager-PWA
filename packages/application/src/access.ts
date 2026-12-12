import { assertVaultHeader, unlockVault } from '@paymentplan/crypto';
import type { VaultCipher, VaultHeader } from '@paymentplan/crypto';
import type { IndexedVaultStore } from '@paymentplan/storage';
import { decodeBatches } from './session.ts';

// Adoption only replaces access metadata, after authenticating every local block.
// The device ID, sequence, encrypted blocks and pending outbox remain untouched.
export async function adoptVaultAccess(store: IndexedVaultStore, original: VaultHeader, password: string, published: readonly VaultHeader[] = []): Promise<{ header: VaultHeader; cipher: VaultCipher }> {
  assertVaultHeader(original);
  const candidates = [original, ...published.filter(h => h.vaultId === original.vaultId && h.keyId === original.keyId && h.passwordWrap.blockId !== original.passwordWrap.blockId)];
  let failure: unknown = Error('No se pudo desbloquear la cartera.');
  for (const header of candidates) {
    assertVaultHeader(header);
    let cipher: VaultCipher;
    try { cipher = await unlockVault(header, password); } catch (error) { failure = error; continue; }
    try {
      const local = (await store.list()).find(v => v.vaultId === header.vaultId);
      if (local) {
        assertVaultHeader(local.header);
        if (local.header.keyId !== header.keyId) throw Error('El acceso corresponde a otra clave de cartera.');
        await decodeBatches(header, cipher, (await store.load(header.vaultId)).blocks);
        if (local.header.passwordWrap.blockId !== header.passwordWrap.blockId) await store.initialize(header, true);
      }
      return { header, cipher };
    } catch (error) { cipher.lock(); throw error; }
  }
  throw failure;
}
