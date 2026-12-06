import { test, expect, type Page } from '@playwright/test';
import { openFirstProject, switchProject } from './navigation';

const project = { id: 1, name: 'equipo/repo', repo_url: 'https://github.com/equipo/repo', default_branch: null, last_synced_at: null, sync_status: 'error', sync_error: 'Git no disponible' };
const initial = { id: 10, project_id: 1, title: 'Referencia conservada', content: '**Texto**', created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-02T11:00:00Z', link_type: 'milestone', link_target: '99' };
async function setup(page: Page) {
  await page.route('**/api/session', r => r.fulfill({ json: { authenticated: true, auth_required: false } }));
  await page.route('**/api/projects', r => r.fulfill({ json: [project, { ...project, id: 2, name: 'otro/repo' }] }));
  await page.route('**/api/projects/*/milestones', r => r.fulfill({ json: [{ id: 20, version: 'v1' }] }));
  await page.route('**/api/projects/*/notes', r => r.fulfill({ json: [] }));
}

test('notas CRUD sin Git: POST explícito, PATCH parcial, referencias y confirmación DELETE 204', async ({ page }) => {
  await setup(page);
  let notes = [{ ...initial }];
  const patches: object[] = [];
  await page.route('**/api/projects/1/notes', r => {
    if (r.request().method() === 'POST') {
      expect(r.request().postDataJSON()).toEqual({ title: 'Nueva nota', content: '# Decisión\n\n**Markdown**', link_type: null, link_target: null });
      const note = { ...initial, ...r.request().postDataJSON(), id: 11 };
      notes.push(note);
      return r.fulfill({ status: 201, json: note });
    }
    return r.fulfill({ json: notes });
  });
  await page.route('**/api/projects/1/notes/11', r => {
    if (r.request().method() === 'DELETE') { notes = notes.filter(n => n.id !== 11); return r.fulfill({ status: 204 }); }
    const patch = r.request().postDataJSON(); patches.push(patch);
    notes = notes.map(n => n.id === 11 ? { ...n, ...patch } : n);
    return r.fulfill({ json: notes.find(n => n.id === 11) });
  });
  await page.goto('/');
  await openFirstProject(page);
  await expect(page.getByRole('tab', { name: 'Historial' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: 'Notas', exact: true }).click();
  await expect(page.getByRole('article')).toContainText('Hito: 99');
  await expect(page.getByRole('article').locator('time')).toHaveCount(2);
  await page.getByRole('button', { name: 'Nueva nota', exact: true }).click();
  await page.getByLabel('Título', { exact: true }).fill('  Nueva nota  ');
  await page.getByLabel('Contenido Markdown').fill('# Decisión\n\n**Markdown**');
  await expect(page.getByRole('region', { name: 'Vista previa' }).getByRole('heading', { name: 'Decisión' })).toBeVisible();
  await page.getByRole('button', { name: 'Guardar nota' }).click();
  const card = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Nueva nota', exact: true }) });
  await expect(card.locator('strong')).toHaveText('Markdown');
  for (const [type, target, label] of [['commit', 'a'.repeat(40), 'SHA completo'], ['branch', 'feature/existente', 'Rama existente'], ['milestone', '20', 'Hito']] as const) {
    await card.getByRole('button', { name: 'Editar nota' }).click();
    await page.getByLabel('Tipo de enlace').selectOption(type);
    if (type === 'milestone') await page.getByLabel(label, { exact: true }).selectOption(target);
    else await page.getByLabel(label, { exact: true }).fill(target);
    await page.getByRole('button', { name: 'Guardar nota' }).click();
    await expect(page.getByRole('form', { name: 'Formulario de nota' })).toHaveCount(0);
    expect(patches.at(-1)).toEqual({ link_type: type, link_target: target });
  }
  await card.getByRole('button', { name: 'Editar nota' }).click();
  await page.getByLabel('Tipo de enlace').selectOption('');
  await page.getByRole('button', { name: 'Guardar nota' }).click();
  await expect(page.getByRole('form', { name: 'Formulario de nota' })).toHaveCount(0);
  expect(patches.at(-1)).toEqual({ link_type: null, link_target: null });
  page.once('dialog', d => d.dismiss());
  await card.getByRole('button', { name: 'Eliminar nota' }).click();
  await expect(card).toBeVisible();
  page.once('dialog', d => d.accept());
  await card.getByRole('button', { name: 'Eliminar nota' }).click();
  await expect(card).toHaveCount(0);
  await switchProject(page, 'otro/repo');
  await page.getByRole('tab', { name: 'Notas', exact: true }).click();
  await expect(page.getByText('Todavía no hay notas.')).toBeVisible();
});

test('Markdown seguro en notas y preview: HTML y javascript inertes, ninguna imagen carga red', async ({ page }) => {
  await setup(page);
  const content = '# Seguro\n\n**Texto**\n\n<script>window.notesXss=1</script>\n\n<img src="https://tracker.invalid/html" onerror="window.notesXss=1">\n\n![Píxel](https://tracker.invalid/pixel)\n\n![Local](/api/private-image)\n\n[Malicioso](javascript:alert(1))\n\n[Documentación](https://example.com)';
  const images: string[] = [];
  page.on('request', r => { if (r.resourceType() === 'image') images.push(r.url()); });
  await page.route('**/api/projects/1/notes', r => r.fulfill({ json: [{ ...initial, content }] }));
  await page.goto('/');
  await openFirstProject(page);
  await page.getByRole('tab', { name: 'Notas', exact: true }).click();
  await expect(page.getByRole('article').getByRole('heading', { name: 'Seguro' })).toBeVisible();
  await page.getByRole('button', { name: 'Editar nota' }).click();
  const preview = page.getByRole('region', { name: 'Vista previa' });
  await expect(preview.locator('strong')).toHaveText('Texto');
  await expect(preview).toContainText('Imagen bloqueada: Píxel');
  await expect(page.locator('.notes img, .notes script, .notes a[href^="javascript:"]')).toHaveCount(0);
  expect(await page.evaluate(() => 'notesXss' in window)).toBe(false);
  expect(images).toEqual([]);
  await expect(preview.getByRole('link', { name: 'Documentación' })).toHaveAttribute('rel', 'noreferrer noopener');
});

test('carga, reintento, límites, SHA inválido y error de escritura conservan borrador', async ({ page }) => {
  await setup(page);
  let reads = 0, writes = 0;
  await page.route('**/api/projects/1/notes', async r => {
    if (r.request().method() === 'POST') { writes++; return r.fulfill({ status: 422, json: { detail: [{ msg: 'Rama inexistente' }] } }); }
    await new Promise(resolve => setTimeout(resolve, 200));
    return r.fulfill(++reads === 1 ? { status: 503, json: { detail: 'Notas no disponibles' } } : { json: [] });
  });
  await page.goto('/');
  await openFirstProject(page);
  await page.getByRole('tab', { name: 'Notas', exact: true }).click();
  await expect(page.getByText('Cargando notas…')).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('Notas no disponibles');
  await page.getByRole('button', { name: 'Reintentar notas' }).click();
  await page.getByRole('button', { name: 'Nueva nota' }).click();
  const title = page.getByLabel('Título', { exact: true });
  await expect(title).toHaveAttribute('maxlength', '200');
  await expect(page.getByLabel('Contenido Markdown')).toHaveAttribute('maxlength', '100000');
  await title.fill('   ');
  await page.getByRole('button', { name: 'Guardar nota' }).click();
  await expect(page.getByRole('alert')).toContainText('título es obligatorio');
  await title.fill('Mi borrador');
  await page.getByLabel('Tipo de enlace').selectOption('commit');
  await page.getByLabel('SHA completo').fill('abc123');
  await page.getByRole('button', { name: 'Guardar nota' }).click();
  await expect(page.getByRole('alert')).toContainText('SHA completo de 40');
  expect(writes).toBe(0);
  await page.getByLabel('Tipo de enlace').selectOption('branch');
  await page.getByLabel('Rama existente').fill('no-existe');
  for (let attempt = 0; attempt < 2; attempt++) {
    await page.getByRole('button', { name: 'Guardar nota' }).click();
    await expect(page.getByRole('alert')).toContainText('Rama inexistente');
    await expect(title).toHaveValue('Mi borrador');
  }
  expect(writes).toBe(2);
});

test('notas responsive a 320 y 1440px en claro y oscuro', async ({ page }) => {
  await setup(page);
  await page.route('**/api/projects/1/notes', r => r.fulfill({ json: [{ ...initial, title: 'Largo'.repeat(40), content: `# ${'Texto'.repeat(80)}\n\n\`\`\`\n${'código'.repeat(200)}\n\`\`\`` }] }));
  await page.goto('/');
  await openFirstProject(page);
  await page.getByRole('tab', { name: 'Notas', exact: true }).click();
  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    for (const theme of ['oscuro', 'claro']) {
      await page.getByRole('button', { name: `Activar tema ${theme}` }).click();
      await expect(page.getByRole('article')).toBeVisible();
      await page.getByRole('button', { name: 'Editar nota' }).click();
      await expect(page.getByRole('region', { name: 'Vista previa' })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
    }
  }
});
