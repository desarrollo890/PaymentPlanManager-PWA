const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
(async () => {
  const { createServer } = await import('vite');
  const root = path.resolve(__dirname, '..');
  const server = await createServer({ root: path.join(root, 'apps/pwa'), configFile: path.join(root, 'apps/pwa/vite.config.ts'), server: { host: '127.0.0.1', port: 0 } });
  await server.listen();
  const browser = await chromium.launch({ headless: true });
  try {
    for (const width of [1440, 390]) {
      const context = await browser.newContext({ viewport: { width, height: 900 } });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/PaymentPlanManager-PWA/`);
      await page.locator('input[name="password"]').fill('synthetic-vocalia-password');
      await page.locator('input[name="confirmation"]').fill('synthetic-vocalia-password');
      await page.getByRole('button', { name: 'Crear cartera', exact: true }).click();
      await page.getByRole('checkbox', { name: 'Guardé la clave de recuperación en un lugar seguro' }).check();
      await page.getByRole('button', { name: 'Abrir mi cartera', exact: true }).click();
      const link = page.getByRole('link', { name: 'Vocalía', exact: true });
      if (!await link.isVisible()) await page.getByRole('button', { name: 'Más', exact: true }).click();
      await link.click();
      await page.getByRole('button', { name: 'Nuevo grupo', exact: true }).click();
      await page.getByRole('dialog').locator('input[name="name"]').fill('Grupo sintético');
      await page.getByRole('button', { name: 'Guardar grupo', exact: true }).click();
      await page.getByRole('button', { name: 'Alumnos (0)', exact: true }).click();
      await page.locator('textarea[name="names"]').fill(Array.from({ length: 23 }, (_, i) => `Alumno ${String(i + 1).padStart(2, '0')}`).join('\n'));
      await page.getByRole('button', { name: 'Agregar', exact: true }).click();
      await page.getByText('23 registros · Página 1 de 3').waitFor();
      assert.equal(await page.getByRole('button', { name: 'Dar de baja', exact: true }).count(), 10);
      await page.getByRole('button', { name: 'Eventos', exact: true }).click();
      await page.getByRole('button', { name: 'Nuevo evento', exact: true }).click();
      await page.getByRole('dialog').locator('input[name="name"]').fill('Posada sintética');
      await page.locator('input[name="goal"]').fill('2300');
      await page.getByRole('button', { name: 'Guardar evento', exact: true }).click();
      await page.getByText('23 registros · Página 1 de 3').waitFor();
      await page.getByRole('button', { name: 'Editar', exact: true }).last().click();
      assert(await page.getByRole('dialog').isVisible());
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Registrar pago', exact: true }).first().click();
      await page.getByRole('button', { name: 'Guardar pago', exact: true }).click();
      await page.getByRole('button', { name: 'Resumen y reportes', exact: true }).click();
      await page.getByRole('button', { name: 'Exportar CSV', exact: true }).waitFor();
      assert.deepEqual(errors, []);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await context.close();
      console.log(`PASS Vocalía ${width}px: students, pagination, event, edit drawer, payment, reports`);
    }
  } finally { await browser.close(); await server.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
