import { expect, test } from '@playwright/test';
const counts = { projects: 2, milestones: 3, goals: 4, notes: 5, handoffs: 2 };
const file = { name: 'backup-test.json', size: 1000, created_at: '2026-12-06T12:00:00Z' };
test.beforeEach(async ({ page }) => {
  await page.route('**/api/session', route => route.fulfill({ json: { authenticated: true, auth_required: false } }));
  await page.route('**/api/projects', route => route.fulfill({ json: [] }));
  await page.route('**/api/backups', route => route.fulfill({ json: { files: [file] } }));
});
test('copias del servidor con análisis, cancelación y confirmación sin subir ni descargar archivos', async ({ page }) => {
  let previews = 0, imports = 0, exports = 0, downloads = 0;
  page.on('download', () => downloads++);
  await page.route('**/api/backups/export', route => { exports++; return route.fulfill({ status: 201, json: file }); });
  await page.route('**/api/backups/preview', route => { previews++; expect(route.request().postDataJSON()).toEqual({ name: file.name }); return route.fulfill({ json: { confirmation_id: 'confirmed-file', name: file.name, counts, to_add: counts, skipped_projects: 0 } }); });
  await page.route('**/api/backups/import', route => { imports++; expect(route.request().postDataJSON()).toEqual({ confirmation_id: 'confirmed-file' }); return route.fulfill({ json: { created: counts, skipped_projects: 0 } }); });
  await page.goto('/');
  await expect(page.getByRole('region', { name: 'Copias de seguridad', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Copias de seguridad', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Copias de seguridad', exact: true });
  await expect(panel).toContainText('/backups');
  await expect(page.locator('input[type="file"]')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Exportar copia', exact: true }).click();
  await expect(panel).toContainText('Copia guardada en /backups/backup-test.json');
  await panel.getByLabel('Archivo del servidor').selectOption(file.name);
  await panel.getByRole('button', { name: 'Analizar importación' }).click();
  await expect(panel.getByRole('region', { name: 'Confirmar importación de copia' })).toContainText('Proyectos: 2');
  await expect(panel.getByRole('region', { name: 'Confirmar importación de copia' })).toContainText('Relevos: 2');
  expect(imports).toBe(0);
  await panel.getByRole('button', { name: 'Cancelar importación' }).click();
  await expect(panel.getByRole('button', { name: 'Confirmar importación' })).toHaveCount(0);
  await panel.getByRole('button', { name: 'Analizar importación' }).click();
  await panel.getByRole('button', { name: 'Confirmar importación', exact: true }).click();
  await expect(panel).toContainText('Importación completada');
  expect({ previews, imports, exports, downloads }).toEqual({ previews: 2, imports: 1, exports: 1, downloads: 0 });
  await page.setViewportSize({ width: 320, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
test('archivo cambiado permite reintentar sin confirmar datos obsoletos', async ({ page }) => {
  await page.route('**/api/backups/preview', route => route.fulfill({ json: { confirmation_id: 'old', name: file.name, counts, to_add: counts, skipped_projects: 0 } }));
  await page.route('**/api/backups/import', route => route.fulfill({ status: 409, json: { detail: 'La copia cambió; vuelve a analizarla' } }));
  await page.goto('/');
  await page.getByRole('button', { name: 'Copias de seguridad', exact: true }).click();
  await page.getByLabel('Archivo del servidor').selectOption(file.name);
  await page.getByRole('button', { name: 'Analizar importación' }).click();
  await page.getByRole('button', { name: 'Confirmar importación', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('La copia cambió');
  await expect(page.getByRole('button', { name: 'Confirmar importación', exact: true })).toHaveCount(0);
});

test('directorio no disponible muestra error y permite actualizar archivos', async ({ page }) => {
  let available = false;
  await page.route('**/api/backups', route => route.fulfill(available ? { json: { files: [file] } } : { status: 503, json: { detail: 'Directorio de copias no disponible' } }));
  await page.goto('/');
  await page.getByRole('button', { name: 'Copias de seguridad', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Directorio de copias no disponible');
  available = true;
  await page.getByRole('button', { name: 'Actualizar archivos' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByLabel('Archivo del servidor').locator('option')).toHaveCount(2);
});
