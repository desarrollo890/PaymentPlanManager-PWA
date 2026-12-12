const assert = require('node:assert/strict'), path = require('node:path');
const { chromium } = require('playwright');
(async () => {
  const { createServer } = await import('vite'), root = path.resolve(__dirname, '..'), base = '/PaymentPlanManager-PWA/';
  const server = await createServer({ root: path.join(root, 'apps/pwa'), configFile: path.join(root, 'apps/pwa/vite.config.ts'), server: { host: '127.0.0.1', port: 0 } });
  await server.listen(); const browser = await chromium.launch({ headless: true });
  try {
    const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
    const pages = await Promise.all(contexts.map(c => c.newPage()));
    for (const page of pages) {
      await page.route('**/access-harness.html', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Synthetic access test</title>' }));
      await page.goto(`http://127.0.0.1:${server.httpServer.address().port}${base}access-harness.html`);
      await page.evaluate(async ({ root, base }) => {
        const load = name => import(base + '@fs/' + root.replaceAll('\\', '/') + '/packages/' + name + '/src/index.ts');
        const [app, crypt, storage] = await Promise.all(['application', 'crypto', 'storage'].map(load));
        globalThis.h = { app, crypt, store: new storage.IndexedVaultStore(), old: 'Synthetic old password 2026', next: 'Synthetic new password 2026', today: '2026-12-11' };
      }, { root, base });
    }
    const seed = await pages[0].evaluate(async () => {
      const h = globalThis.h, created = await h.crypt.createVault(h.old);
      await h.store.initialize(created.header);
      h.session = new h.app.VaultSession(h.store, created.header, created.cipher); await h.session.refresh();
      await h.session.commit(h.session.commands(h.today).saveCashAccount({ name: 'Synthetic account', kind: 'debit', openingDate: h.today, openingCents: 10000, color: '#0067D8', archived: false }), h.today);
      return { backup: await h.session.backup(), recovery: created.recoveryKey };
    });
    await pages[1].evaluate(async seed => {
      const h = globalThis.h; await h.store.initialize(seed.backup.header);
      h.session = new h.app.VaultSession(h.store, seed.backup.header, await h.crypt.unlockVault(seed.backup.header, h.old)); await h.session.refresh(); await h.session.receive(seed.backup.blocks);
      await h.session.commit(h.session.commands(h.today).saveCashEntry({ accountId: h.session.portfolio.cashAccounts[0].id, toAccountId: null, cardMovementId: null, date: h.today, amountCents: 1234, kind: 'income', categoryId: null, description: 'Unsynced device income' }), h.today);
    }, seed);
    const published = await pages[0].evaluate(async () => {
      const h = globalThis.h, next = await h.crypt.changeVaultPassword(h.session.header, h.old, h.next);
      await h.store.initialize(next, true); return next;
    });
    const result = await pages[1].evaluate(async published => {
      const h = globalThis.h, oldHeader = h.session.header, before = await h.store.load(oldHeader.vaultId);
      h.session.lock();
      let wrongRejected = false; try { await h.app.adoptVaultAccess(h.store, oldHeader, 'Incorrect password 2026', [published]); } catch { wrongRejected = true; }
      if (!wrongRejected || (await h.store.load(oldHeader.vaultId)).metadata.header.passwordWrap.blockId !== oldHeader.passwordWrap.blockId) throw Error('Invalid credentials changed local access');
      const adopted = await h.app.adoptVaultAccess(h.store, oldHeader, h.next, [published]);
      const after = await h.store.load(oldHeader.vaultId);
      if (JSON.stringify(before.pending) !== JSON.stringify(after.pending) || JSON.stringify(before.blocks) !== JSON.stringify(after.blocks) || before.metadata.deviceId !== after.metadata.deviceId || before.metadata.sequence !== after.metadata.sequence) throw Error('Access adoption lost local state');
      h.session = new h.app.VaultSession(h.store, adopted.header, adopted.cipher); await h.session.refresh();
      const entries = h.session.portfolio.cashEntries.length;
      const header = after.metadata.header; h.session.lock();
      const offline = await h.app.adoptVaultAccess(h.store, header, h.next); offline.cipher.lock();
      let oldRejected = false; try { await h.crypt.unlockVault(header, h.old); } catch { oldRejected = true; }
      return { entries, oldRejected, pending: after.pending.length, wrap: header.passwordWrap.blockId };
    }, published);
    assert.equal(result.entries, 1); assert(result.oldRejected); assert(result.pending > 0); assert.equal(result.wrap, published.passwordWrap.blockId);
    console.log('PASS two devices: new password adopted, old local password rejected, unsynced blocks preserved, subsequent offline unlock works');
  } finally { await browser.close(); await server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
