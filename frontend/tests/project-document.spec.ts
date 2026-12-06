import { expect, test } from '@playwright/test';

const project = { id: 1, name: 'Documento de prueba', repo_url: 'https://github.com/test/document', sync_status: 'error', sync_error: 'Sin conexión', default_branch: null, last_synced_at: null };
const milestone = { id: 10, project_id: 1, version: 'v1.0', description: 'Descripción del hito', target_date: '2027-01-01', tag_name: 'release', total_goals: 1, completed_goals: 1, progress: 100 };
const goals = [
  { id: 20, project_id: 1, title: 'Objetivo incluido', description: 'Descripción del objetivo', status: 'done', target_date: null, milestone_id: 10 },
  { id: 21, project_id: 1, title: 'Objetivo independiente', description: '', status: 'pending', target_date: '2027-02-01', milestone_id: null },
];
const note = (id: number, title: string, link_type: string | null, link_target: string | null) => ({ id, project_id: 1, title, content: `Texto **${title}**`, created_at: '2026-01-01T12:00:00Z', updated_at: '2026-02-01T12:00:00Z', link_type, link_target });
const notes = [note(1, 'Nota del hito', 'milestone', '10'), note(2, 'Nota del objetivo', 'goal', '20'), note(3, 'Nota independiente', 'goal', '21'), note(4, 'Nota general', null, null), note(5, 'Nota del commit excluida', 'commit', 'a'.repeat(40)), note(6, 'Nota de rama', 'branch', 'main'), note(7, 'Nota huérfana', 'goal', '999')];

test.beforeEach(async ({ page }) => {
  await page.route('**/api/session', route => route.fulfill({ json: { authenticated: true, auth_required: false } }));
  await page.route('**/api/projects', route => route.fulfill({ json: [project] }));
  await page.route('**/api/projects/1/milestones', route => route.fulfill({ json: [milestone] }));
  await page.route('**/api/projects/1/goals', route => route.fulfill({ json: goals }));
  await page.route('**/api/projects/1/notes', route => route.fulfill({ json: notes }));
  await page.goto('/');
  await page.getByRole('button', { name: `Abrir proyecto ${project.name}` }).click();
});

test('documento jerárquico completo sin notas de commits, exportable y sin escribir datos', async ({ page }) => {
  const writes: string[] = [];
  page.on('request', request => { if (request.method() !== 'GET') writes.push(request.url()); });
  await page.getByRole('tab', { name: 'Documento', exact: true }).click();
  const document = page.getByRole('article', { name: 'Documento del proyecto' });
  await expect(document.getByRole('heading', { name: project.name, exact: true })).toBeVisible();
  const hit = document.getByRole('region', { name: 'Hito v1.0', exact: true });
  await expect(hit).toContainText('Descripción del hito');
  await expect(hit).toContainText('Nota del hito');
  await expect(hit).toContainText('Objetivo incluido');
  await expect(hit).toContainText('Nota del objetivo');
  await expect(hit).toContainText('Hecho');
  await expect(hit).toContainText('100%');
  const unassigned = document.getByRole('region', { name: 'Objetivos sin hito', exact: true });
  await expect(unassigned).toContainText('Objetivo independiente');
  await expect(unassigned).toContainText('Nota independiente');
  await expect(document.getByRole('region', { name: 'Notas generales', exact: true })).toContainText('Nota general');
  await expect(document.getByRole('region', { name: 'Notas de ramas', exact: true })).toContainText('main');
  await expect(document.getByRole('region', { name: 'Referencias no disponibles', exact: true })).toContainText('Nota huérfana');
  await expect(document).not.toContainText('Nota del commit excluida');
  await expect(document.locator('strong').filter({ hasText: 'Nota general' })).toBeVisible();
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Descargar Markdown', exact: true }).click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toMatch(/\.md$/);
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) chunks.push(chunk);
  const content = Buffer.concat(chunks).toString('utf8');
  for (const text of ['# Documento de prueba', '## Hitos', '### v1.0', 'Objetivo incluido', 'Nota del hito', 'Nota del objetivo', '## Objetivos sin hito', 'Nota independiente', '## Notas generales', 'Nota general', 'Nota de rama', 'Nota huérfana']) expect(content).toContain(text);
  expect(content).not.toContain('Nota del commit excluida');
  expect(writes).toEqual([]);
});

test('fallo de carga no ofrece documento parcial y permite reintentar', async ({ page }) => {
  let fail = true;
  await page.route('**/api/projects/1/goals', route => route.fulfill(fail ? { status: 500, json: { detail: 'Error de objetivos' } } : { json: goals }));
  await page.getByRole('tab', { name: 'Documento', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Error de objetivos');
  await expect(page.getByRole('button', { name: 'Descargar Markdown' })).toHaveCount(0);
  fail = false;
  await page.getByRole('button', { name: 'Reintentar documento' }).click();
  await expect(page.getByRole('article', { name: 'Documento del proyecto' })).toContainText('Objetivo incluido');
});

test('documento vacío y Markdown seguro responsive en ambos temas', async ({ page }) => {
  await page.route('**/api/projects/1/milestones', route => route.fulfill({ json: [] }));
  await page.route('**/api/projects/1/goals', route => route.fulfill({ json: [] }));
  await page.route('**/api/projects/1/notes', route => route.fulfill({ json: [{ ...notes[3], content: '<script>alert(1)</script>\n\n![remota](https://example.invalid/tracker)\n\n[enlace](javascript:alert(1))\n\n' + 'x'.repeat(300) }] }));
  const remote: string[] = [];
  page.on('request', request => { if (request.url().includes('example.invalid')) remote.push(request.url()); });
  await page.getByRole('tab', { name: 'Documento', exact: true }).click();
  const document = page.getByRole('article', { name: 'Documento del proyecto' });
  await expect(document.getByRole('heading', { name: 'Hitos', exact: true })).toHaveCount(0);
  await expect(document.getByRole('region', { name: 'Objetivos sin hito', exact: true })).toHaveCount(0);
  await expect(document.locator('script, img, a[href^="javascript:"]')).toHaveCount(0);
  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => window.document.documentElement.dataset.theme = value, theme);
      expect(await page.evaluate(() => window.document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
  }
  expect(remote).toEqual([]);
});

test('omite elementos sin notas y secciones vacías en pantalla y Markdown conservando hitos de objetivos con notas', async ({ page }) => {
  await page.route('**/api/projects/1/milestones', route => route.fulfill({ json: [milestone, { ...milestone, id: 11, version: 'Hito sin notas' }, { ...milestone, id: 12, version: 'Hito con nota propia' }] }));
  await page.route('**/api/projects/1/goals', route => route.fulfill({ json: [...goals, { ...goals[0], id: 22, title: 'Objetivo sin notas' }, { ...goals[0], id: 23, milestone_id: 11, title: 'Objetivo de hito vacío' }] }));
  await page.route('**/api/projects/1/notes', route => route.fulfill({ json: [notes[1], note(8, 'Solo nota del hito', 'milestone', '12'), notes[4]] }));
  await page.getByRole('tab', { name: 'Documento', exact: true }).click();
  const document = page.getByRole('article', { name: 'Documento del proyecto' });
  await expect(document.getByRole('region', { name: 'Hito v1.0', exact: true })).toContainText('Nota del objetivo');
  await expect(document.getByRole('region', { name: 'Hito Hito con nota propia', exact: true })).toContainText('Solo nota del hito');
  for (const name of ['Hito Hito sin notas', 'Objetivo Objetivo sin notas', 'Objetivo Objetivo de hito vacío', 'Objetivos sin hito', 'Notas generales', 'Notas de ramas', 'Referencias no disponibles']) {
    await expect(document.getByRole('region', { name, exact: true })).toHaveCount(0);
  }
  await expect(document).not.toContainText('Sin objetivos.');
  const event = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Descargar Markdown' }).click();
  const stream = await (await event).createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) chunks.push(chunk);
  const content = Buffer.concat(chunks).toString('utf8');
  for (const text of ['### v1.0', 'Objetivo incluido', 'Nota del objetivo', 'Hito con nota propia', 'Solo nota del hito']) expect(content).toContain(text);
  for (const text of ['Hito sin notas', 'Objetivo sin notas', 'Objetivo de hito vacío', 'Objetivo independiente', 'Objetivos sin hito', 'Notas generales', 'Sin objetivos.', 'Nota del commit excluida']) expect(content).not.toContain(text);
});

test('sin notas relevantes muestra solo un aviso global sin secciones vacías', async ({ page }) => {
  await page.route('**/api/projects/1/notes', route => route.fulfill({ json: [notes[4]] }));
  await page.getByRole('tab', { name: 'Documento', exact: true }).click();
  const document = page.getByRole('article', { name: 'Documento del proyecto' });
  await expect(document).toContainText('No hay notas para mostrar.');
  await expect(document.locator('h2, h3, h4, h5')).toHaveCount(0);
});
