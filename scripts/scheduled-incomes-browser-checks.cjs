const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
(async () => {
  const { createServer } = await import('vite');
  const root = path.resolve(__dirname, '..');
  const server = await createServer({ root: path.join(root, 'apps/pwa'), configFile: path.join(root, 'apps/pwa/vite.config.ts'), server: { host: '127.0.0.1', port: 0 } });
  await server.listen(); const browser = await chromium.launch({ headless: true });
  try {
    for (const width of [1440, 390]) {
      const context = await browser.newContext({ viewport: { width, height: 900 } }), page = await context.newPage(), errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/PaymentPlanManager-PWA/`);
      const fill = (name, value) => page.locator(`input[name="${name}"]`).fill(value);
      const nav = async name => { const link = page.getByRole('navigation', { name: 'Navegación principal' }).getByRole('link', { name, exact: true }); if (!await link.isVisible()) await page.getByRole('button', { name: 'Más', exact: true }).click(); await link.click(); };
      await fill('password', 'synthetic-income-password'); await fill('confirmation', 'synthetic-income-password');
      await page.getByRole('button', { name: 'Crear cartera', exact: true }).click();
      await page.getByRole('checkbox', { name: 'Guardé la clave de recuperación en un lugar seguro' }).check();
      await page.getByRole('button', { name: 'Abrir mi cartera', exact: true }).click();
      await nav('Cuentas'); await page.getByRole('button', { name: 'Nueva cuenta', exact: true }).click();
      await fill('name', 'Nómina sintética'); await fill('opening', '100');
      await page.getByRole('dialog').getByRole('button', { name: 'Guardar', exact: true }).click();
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      await nav('Preferencias'); await page.locator('select[name="payrollAccount"]').selectOption({ label: 'Nómina sintética' });
      await page.getByRole('button', { name: 'Guardar ingresos', exact: true }).click();
      await page.getByRole('button', { name: 'Programar ingreso', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await dialog.locator('input[name="amount"]').fill('5000');
      await dialog.getByRole('button', { name: 'Guardar programación', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
      await nav('Calendario'); await page.getByRole('button', { name: 'Registrar recepción', exact: true }).click();
      await dialog.locator('input[name="amount"]').fill('4800');
      await dialog.getByRole('button', { name: 'Confirmar recepción', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
      await nav('Cuentas'); assert.match(await page.locator('.planning-amount').textContent(), /4,900/);
      await nav('Presupuesto');
      const panel = page.locator('section.panel').filter({ has: page.getByRole('heading', { name: 'Ingresos programados', exact: true }) });
      await panel.locator('select').selectOption('received');
      await panel.getByRole('button', { name: 'Editar recepción', exact: true }).click();
      assert.equal(Number(await dialog.locator('input[name="amount"]').inputValue()), 4800);
      await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click();
      await page.reload();
      await fill('password', 'synthetic-income-password'); await page.getByRole('button', { name: 'Desbloquear', exact: true }).click();
      await nav('Preferencias');
      await page.getByRole('button', { name: 'Programar ingreso', exact: true }).click();
      await dialog.locator('select').selectOption('workSavings');
      await dialog.locator('input[name="amount"]').fill('2000'); await dialog.locator('input[name="count"]').fill('2');
      await dialog.getByRole('button', { name: 'Guardar programación', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
      assert.equal(await page.getByRole('button', { name: 'Registrar recepción', exact: true }).count(), 2);
      assert.deepEqual(errors, []);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await context.close(); console.log(`PASS scheduled incomes ${width}px: program, receive, balances, reload and half-year repeats`);
    }
  } finally { await browser.close(); await server.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
