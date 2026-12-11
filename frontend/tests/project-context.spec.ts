import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const project = { id: 1, name: 'Contexto ñ', repo_url: null, sync_status: 'not_configured', default_branch: null, last_synced_at: null, sync_error: null };
const markdown = '# Contexto para continuar\n\n## Instrucción de recepción\nContrasta rama, SHA y cambios locales.\n\n> | Criterio | Estado |\n> | --- | --- |\n> | ñ 🧪 | pendiente |\n> \n> ```sh\n> echo íntegro\n> ```\n> ![no](https://evil.invalid/image.png)\n> <script>alert(1)</script>\n';
const packet = { version: 1, generated_at: '2026-12-11T00:00:00+00:00', project, missing: ['Sin relevo'], markdown };
async function mock(page: import('@playwright/test').Page) {
  await page.route('**/api/session', r => r.fulfill({ json: { authenticated: true, auth_required: false } }));
  await page.route('**/api/projects', r => r.fulfill({ json: [project, { ...project, id: 2, name: 'Segundo' }] }));
  await page.route('**/api/projects/*/handoffs', r => r.fulfill({ json: [] }));
}

test('preview copia y descarga usan exactamente el mismo paquete; fallback móvil seguro', async ({ page }) => {
  await mock(page);
  let calls = 0;
  let remoteImages = 0;
  page.on('request', r => { if (r.url().includes('evil.invalid')) remoteImages++; });
  await page.route('**/api/projects/1/context', r => { calls++; return r.fulfill({ json: packet }); });
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { (window as unknown as { copied: string }).copied = text; } } }));
  await page.goto('/projects/Contexto%20%C3%B1?tab=handoffs');
  await page.getByRole('button', { name: 'Copiar contexto para continuar', exact: true }).click();
  const preview = page.getByRole('region', { name: 'Vista previa del contexto' });
  await expect(preview.locator('table')).toHaveCount(1);
  await expect(preview.locator('pre')).toContainText('echo íntegro');
  await expect(preview.locator('img, script, a[href^="javascript:"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Copiar Markdown', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Contexto copiado' })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { copied: string }).copied)).toBe(markdown);
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Descargar contexto Markdown', exact: true }).click();
  const download = await downloadPromise;
  expect(await readFile((await download.path())!, 'utf8')).toBe(markdown);
  expect(calls).toBe(1);
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new DOMException('Denied', 'NotAllowedError'); } } }));
  await page.getByRole('button', { name: 'Copiar Markdown', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'No se pudo copiar' })).toBeVisible();
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }));
  await page.getByRole('button', { name: 'Copiar Markdown', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Portapapeles no disponible' })).toBeVisible();
  await expect(preview).toBeVisible();
  await expect(page.getByRole('button', { name: 'Descargar contexto Markdown' })).toBeEnabled();
  await page.setViewportSize({ width: 320, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath('context-320.png'), fullPage: true });
  expect(remoteImages).toBe(0);
});


test('errores y proyectos cruzados no se convierten en contexto válido; descarta lecturas tardías', async ({ page }) => {
  await mock(page);
  let mode = 'error';
  let release: (() => void) | undefined;
  await page.route('**/api/projects/1/context', async r => {
    if (mode === 'error') return r.fulfill({ status: 503, json: { detail: 'Lectura fallida' } });
    if (mode === 'wrong') return r.fulfill({ json: { ...packet, project: { id: 2 } } });
    if (mode === 'late') await new Promise<void>(resolve => { release = resolve; });
    await r.fulfill({ json: packet }).catch(() => undefined);
  });
  await page.route('**/api/projects/2/context', r => r.fulfill({ json: { ...packet, project: { id: 2 }, markdown: '# Segundo solamente' } }));
  await page.goto('/projects/Contexto%20%C3%B1?tab=handoffs');
  const open = page.getByRole('button', { name: 'Copiar contexto para continuar', exact: true });
  await open.click();
  await expect(page.getByRole('alert')).toContainText('Lectura fallida');
  await expect(page.getByRole('region', { name: 'Vista previa del contexto' })).toHaveCount(0);
  mode = 'wrong'; await open.click();
  await expect(page.getByRole('alert')).toContainText('otro proyecto');
  await expect(page.getByRole('button', { name: 'Copiar Markdown', exact: true })).toHaveCount(0);
  mode = 'ok'; await open.click();
  await expect(page.getByRole('region', { name: 'Vista previa del contexto' })).toBeVisible();
  mode = 'late'; await open.click();
  await expect.poll(() => !!release).toBe(true);
  await expect(page.getByRole('button', { name: 'Copiar Markdown', exact: true })).toHaveCount(0);
  // SPA project change, not a document reload: pending fetch must be aborted.
  await page.evaluate(() => { history.pushState({}, '', '/projects/Segundo?tab=handoffs'); dispatchEvent(new PopStateEvent('popstate')); });
  await expect(page.getByRole('heading', { name: 'Segundo', exact: true })).toBeVisible();
  release!();
  await expect(page.getByRole('region', { name: 'Vista previa del contexto' })).toHaveCount(0);
  await open.click();
  await expect(page.getByRole('region', { name: 'Vista previa del contexto' })).toHaveText(/Segundo solamente/);
  await expect(page.getByRole('region', { name: 'Vista previa del contexto' }).locator('table')).toHaveCount(0);
});

test('cliente limpio autenticado recibe punto de parada y comprobaciones desde persistencia real', async ({ browser, playwright }) => {
  const api = process.env.CONTEXT_API_URL;
  expect(api, 'Requiere backend desechable explícito; nunca omitir esta recepción').toBeTruthy();
  const origin = new URL(api!);
  expect(origin.hostname).toBe('127.0.0.1');
  expect(origin.port).not.toBe('8080');
  expect(api).toBe(process.env.PLAYWRIGHT_BASE_URL);
  const sender = await playwright.request.newContext({ baseURL: api });
  expect((await sender.post('/api/login', { data: { password: 'integration-test-only' } })).ok()).toBe(true);
  const name = `Recepción aislada ñ ${Date.now()}`;
  const projectResponse = await sender.post('/api/projects', { data: { name, description: 'Validar recepción secuencial, sin desarrollar la fixture' } });
  expect(projectResponse.status()).toBe(201);
  const p = await projectResponse.json();
  const base = `/api/projects/${p.id}`;
  const goal = await (await sender.post(base + '/goals', { data: { title: 'Continuar criterio dos', description: '## Criterios originales\n| Criterio | Estado |\n| --- | --- |\n| uno | probado |\n| dos | pendiente |\n\n```sh\nuv run pytest -k dos\n```' } })).json();
  const note = await (await sender.post(base + '/notes', { data: { title: 'Decisión explícita', content: 'No tocar código sin comparar rama y SHA. 🧪' } })).json();
  await sender.post(base + '/notes', { data: { title: 'NO EXPORTAR', content: 'Nota no seleccionada' } });
  const body = { author_declared: 'Emisor fixture', scope: 'Continuar criterio dos', state: 'Criterio uno probado; parado antes de revisión del dos', next_step: 'Comparar rama, SHA y cambios locales antes de continuar', pending: 'Prueba del criterio dos', tests: 'uv run pytest -k uno: 1 passed (declarado)', evidence: '/equipo-origen/log — no transferido', code: { branch: 'feat/fixture', sha: 'b'.repeat(40), environment: 'Equipo origen', availability: 'uncommitted' }, goal_id: goal.id, relevant_note_ids: [note.id] };
  const hResponse = await sender.post(base + '/handoffs', { data: body });
  expect(hResponse.status()).toBe(201);
  const h = await hResponse.json();
  expect(await (await sender.get(base + `/handoffs/${h.id}`)).json()).toEqual(h);
  // Update current state to prove the receiver can distinguish it from the stored criteria.
  await sender.patch(base + `/goals/${goal.id}`, { data: { description: '## Criterios actuales\n- Revisión requerida' } });
  const before = await Promise.all(['/goals', '/notes', '/handoffs'].map(async s => (await sender.get(base + s)).json()));
  await sender.dispose();
  const receiver = await playwright.request.newContext({ baseURL: api, extraHTTPHeaders: { Authorization: 'Bearer context-test-only' } });
  const response = await receiver.get(base + '/context');
  expect(response.status()).toBe(200);
  const received = await response.json();
  expect(received.handoff.id).toBe(h.id);
  expect(received.handoff.declared.state).toContain('parado antes de revisión');
  expect(received.handoff.declared.next_step).toContain('rama, SHA y cambios locales');
  expect(received.current_goal.description).toContain('Criterios actuales');
  expect(received.handoff.goal_snapshot.description).toContain('Criterios originales');
  expect(received.notes).toHaveLength(1);
  expect(received.markdown).not.toContain('NO EXPORTAR');
  expect(received.reception).toContain('no código ni permisos');
  const context = await browser.newContext();
  const page = await context.newPage();
  let writes = 0;
  page.on('request', r => { if (r.url().includes('/api/projects') && r.method() !== 'GET') writes++; });
  await page.goto(`/projects/${encodeURIComponent(name)}?tab=handoffs`);
  await page.getByLabel('Contraseña', { exact: true }).fill('integration-test-only');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await page.getByRole('button', { name: 'Copiar contexto para continuar', exact: true }).click();
  const preview = page.getByRole('region', { name: 'Vista previa del contexto' });
  await expect(preview.getByText('Criterio uno probado; parado antes de revisión del dos', { exact: true })).toBeVisible();
  await expect(preview.getByRole('heading', { name: 'Criterios originales', exact: true })).toBeVisible();
  await expect(preview.getByRole('heading', { name: 'Criterios actuales', exact: true })).toBeVisible();
  await expect(preview.locator('table')).toHaveCount(1);
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Descargar contexto Markdown', exact: true }).click();
  const download = await downloadPromise;
  const downloaded = await readFile((await download.path())!, 'utf8');
  // Same server composer; only generated_at differs across separate API/UI reads.
  expect(downloaded.replaceAll(/Generación UTC: [^\n]+/g, 'Generación UTC: <UTC>')).toBe(received.markdown.replaceAll(/Generación UTC: [^\n]+/g, 'Generación UTC: <UTC>'));
  await page.setViewportSize({ width: 320, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath('reception-320.png'), fullPage: true });
  expect(writes).toBe(0);
  const after = await Promise.all(['/goals', '/notes', '/handoffs'].map(async s => (await receiver.get(base + s)).json()));
  expect(after).toEqual(before);
  await test.info().attach('reception.json', { body: JSON.stringify({ project: p.id, handoff: h.id, scope: received.handoff.declared.scope, stopping_point: received.handoff.declared.state, checks: received.reception, project_writes_by_receiver: writes }, null, 2), contentType: 'application/json' });
  await context.close(); await receiver.dispose();
});
