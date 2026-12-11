import { test, expect } from '@playwright/test';

const evidencePath = (name: string) => process.env.HANDOFF_EVIDENCE_DIR ? `${process.env.HANDOFF_EVIDENCE_DIR}/${name}` : test.info().outputPath(name);

// Own disposable API, never normal dev or a production origin.
test('guarda relevo, recupera campos e historial sin modificar objetivo ni notas', async ({ page, playwright }) => {
  const request = await playwright.request.newContext({ baseURL: process.env.HANDOFF_API_URL || process.env.PLAYWRIGHT_BASE_URL });
  if (process.env.HANDOFF_API_URL !== process.env.PLAYWRIGHT_BASE_URL) await page.route('**/api/**', async route => {
    const response = await request.fetch(new URL(route.request().url()).pathname, { method: route.request().method(), data: route.request().postDataBuffer() || undefined, headers: { 'Content-Type': 'application/json' } });
    await route.fulfill({ response });
  });
  test.skip(!process.env.HANDOFF_API_URL, 'Requiere API desechable explícita');
  const origin = new URL(process.env.HANDOFF_API_URL!);
  expect(origin.hostname).toBe('127.0.0.1');
  expect(origin.port).not.toBe('8080');
  const name = `Relevo aislado ñ ${Date.now()}`;
  const project = await (await request.post('/api/projects', { data: { name, description: 'Idea sin Git' } })).json();
  const base = `/api/projects/${project.id}`;
  const goal = await (await request.post(base + '/goals', { data: { title: 'Continuar', description: '## Criterios\n- Uno' } })).json();
  const note = await (await request.post(base + '/notes', { data: { title: 'Decisión explícita', content: '**Razón** original' } })).json();
  await page.goto(`/projects/${encodeURIComponent(name)}?tab=handoffs`);
  await expect(page.getByRole('tab', { name: 'Relevos', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('Todavía no hay relevos.')).toBeVisible();
  await page.getByRole('button', { name: 'Nuevo relevo', exact: true }).click();
  const form = page.getByRole('form', { name: 'Formulario de relevo' });
  await form.getByLabel('Autor declarado').fill('Agente de prueba');
  await form.getByLabel('Objetivo vinculado').selectOption(String(goal.id));
  await form.getByLabel(`Nota #${note.id}: Decisión explícita`).check();
  await form.getByLabel('Objetivo y alcance').fill('## Reanudar\n**Mantener** criterios');
  await form.getByLabel('Estado comprobado (declarado)').fill('Prueba local, no comprobada por aplicación');
  await form.getByLabel('Decisiones y motivos').fill('SQLite para simplicidad');
  await form.getByLabel('Bloqueos').fill('Ninguno conocido');
  await form.getByLabel('Pendientes').fill('Revisión independiente');
  await form.getByLabel('Siguiente paso').fill('Contrastar código antes de editar');
  await form.getByLabel('Pruebas y resultados').fill('uv run pytest — 1 passed');
  await form.getByLabel('Evidencias y accesibilidad').fill('/equipo-origen/logs — no disponible aquí');
  await form.getByLabel('No comprobado').fill('[peligro](javascript:alert(1)) ![remota](https://evil.invalid/a.png) <script>alert(1)</script>');
  await form.getByLabel('Rama declarada').fill('feat/relevo');
  await form.getByLabel('SHA completo declarado').fill('a'.repeat(40));
  await form.getByLabel('Equipo y entorno').fill('Origen / worktree sin transferir');
  await form.getByLabel('Disponibilidad del código').selectOption('uncommitted');
  await form.getByRole('button', { name: 'Guardar relevo', exact: true }).click();
  await expect(form).toHaveCount(0);
  await page.reload();
  const latest = page.getByRole('region', { name: 'Último relevo' });
  await expect(latest.getByRole('heading', { name: 'Reanudar' })).toBeVisible();
  await expect(latest.getByText('SQLite para simplicidad')).toBeVisible();
  await expect(latest.getByText('Cambios sin commit')).toBeVisible();
  await expect(latest.getByText(/El código local no se transfiere/)).toBeVisible();
  await expect(latest.locator('img, script, a[href^="javascript:"]')).toHaveCount(0);
  await expect(latest.getByText('## Criterios', { exact: false })).toHaveCount(0); // safe Markdown
  await expect(latest.getByRole('heading', { name: 'Criterios', exact: true })).toBeVisible();
  await expect(latest.getByText('Razón', { exact: true })).toBeVisible();
  const saved = await (await request.get(base + '/handoffs/latest')).json();
  expect(saved.goal_id).toBe(goal.id);
  expect(saved.relevant_notes[0].note_id).toBe(note.id);
  expect(saved.declared.code.sha).toBe('a'.repeat(40));
  await page.screenshot({ path: evidencePath('handoff-desktop.png'), fullPage: true });
  await page.getByRole('button', { name: 'Nuevo relevo', exact: true }).click();
  await form.getByLabel('Autor declarado').fill('Otro agente');
  await form.getByLabel('Objetivo y alcance').fill('Segundo relevo');
  await form.getByLabel('Siguiente paso').fill('Revisar siguiente entrega');
  await form.getByRole('button', { name: 'Guardar relevo', exact: true }).click();
  await expect(latest.getByText('Segundo relevo', { exact: true })).toBeVisible();
  await page.getByText('Historial de relevos', { exact: true }).click();
  await expect(page.getByRole('region', { name: 'Historial de relevos' }).getByText('Agente de prueba', { exact: false })).toBeVisible();
  expect(await (await request.get(base + '/goals')).json()).toEqual([goal]);
  expect(await (await request.get(base + '/notes')).json()).toEqual([note]);
  await page.setViewportSize({ width: 320, height: 900 });
  await page.screenshot({ path: evidencePath('handoff-mobile.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await request.dispose();
});


test('errores explícitos, cancelación, Markdown inerte y formulario móvil conservado', async ({ page }) => {
  const project = { id: 1, name: 'Errores de relevo', repo_url: null, sync_status: 'not_configured', default_branch: null, last_synced_at: null, sync_error: null };
  let failRead = true;
  let writes = 0;
  await page.route('**/api/session', r => r.fulfill({ json: { authenticated: true, auth_required: false } }));
  await page.route('**/api/projects', r => r.fulfill({ json: [project] }));
  await page.route('**/api/projects/1/goals', r => r.fulfill({ json: [] }));
  await page.route('**/api/projects/1/notes', r => r.fulfill({ json: [] }));
  await page.route('**/api/projects/1/handoffs', r => {
    if (r.request().method() === 'POST') { writes++; return r.fulfill({ status: 422, json: { detail: 'No se pudo guardar' } }); }
    return failRead ? r.fulfill({ status: 503, json: { detail: 'Lectura no disponible' } }) : r.fulfill({ json: [] });
  });
  await page.goto('/projects/Errores%20de%20relevo?tab=handoffs');
  await expect(page.getByRole('alert')).toHaveText('Lectura no disponible');
  await expect(page.getByText('Todavía no hay relevos.')).toHaveCount(0);
  failRead = false;
  await page.getByRole('button', { name: 'Actualizar relevos', exact: true }).click();
  await expect(page.getByText('Todavía no hay relevos.')).toBeVisible();
  await page.getByRole('button', { name: 'Nuevo relevo', exact: true }).click();
  const form = page.getByRole('form', { name: 'Formulario de relevo' });
  await form.getByLabel('Autor declarado').fill('Autor no autenticado');
  await form.getByLabel('Objetivo y alcance').fill('Texto **íntegro** ñ');
  await form.getByLabel('Siguiente paso').fill('Pedir revisión');
  await form.getByLabel('Disponibilidad del código').selectOption('not_applicable');
  await form.getByRole('button', { name: 'Guardar relevo', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('No se pudo guardar');
  await expect(form.getByLabel('Objetivo y alcance')).toHaveValue('Texto **íntegro** ñ');
  expect(writes).toBe(1);
  await page.setViewportSize({ width: 320, height: 900 });
  await page.getByRole('button', { name: 'Tema oscuro' }).click();
  const authorBox = await form.getByLabel('Autor declarado').boundingBox();
  const scopeLabelBox = await form.getByLabel('Objetivo y alcance').locator('..').boundingBox();
  expect(scopeLabelBox!.y - (authorBox!.y + authorBox!.height)).toBeGreaterThanOrEqual(12);
  await page.screenshot({ path: evidencePath('handoff-form-dark-320.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await form.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(form).toHaveCount(0);
  expect(writes).toBe(1);
});
