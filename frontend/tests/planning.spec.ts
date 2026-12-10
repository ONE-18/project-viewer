import { test, expect, type Page } from '@playwright/test';
import { openFirstProject, switchProject } from './navigation';

const project = { id: 1, name: 'equipo/repo', repo_url: 'https://github.com/equipo/repo', default_branch: null, last_synced_at: null, sync_status: 'error', sync_error: 'Git no disponible' };
const goal = { id: 10, project_id: 1, title: 'Preparar entrega', description: 'Trabajo real', status: 'pending', target_date: '2027-01-15', milestone_id: null };
const milestone = { id: 20, project_id: 1, version: 'v1', description: 'Primera entrega', target_date: null, tag_name: null, total_goals: 1, completed_goals: 0, progress: 0 };
async function setup(page: Page) {
  await page.route('**/api/session', r => r.fulfill({ json: { authenticated: true, auth_required: false } }));
  await page.route('**/api/projects', r => r.fulfill({ json: [project, { ...project, id: '2', name: 'otro/repo' }] }));
  await page.route('**/api/projects/*/goals', r => r.fulfill({ json: [goal] }));
  await page.route('**/api/projects/*/goal-order', r => r.fulfill({ json: { mode: 'created_desc', goal_ids: [], revision: 0 } }));
  await page.route('**/api/projects/*/milestones', r => r.fulfill({ json: [milestone] }));
  await page.route('**/api/projects/*/tags', r => r.fulfill({ json: [{ name: 'v1.0', sha: 'aaaaaaa' }] }));
}

test('el ID persistente identifica objetivos con el mismo título en lista y Kanban', async ({ page }) => {
  await setup(page);
  await page.route('**/api/projects/1/goals', r => r.fulfill({ json: [
    { ...goal, id: 37 }, { ...goal, id: 142, status: 'done' },
  ] }));
  await page.goto('/');
  await openFirstProject(page);
  await page.getByRole('tab', { name: 'Objetivos', exact: true }).click();
  for (const view of ['Lista', 'Kanban']) {
    await page.getByRole('button', { name: view, exact: true }).click();
    for (const id of [37, 142]) {
      const card = page.getByRole('article').filter({ has: page.getByText(`Objetivo #${id}`, { exact: true }) });
      await expect(card).toHaveCount(1);
      await expect(card.getByRole('heading', { name: goal.title, exact: true })).toBeVisible();
    }
  }
  await page.reload();
  await page.getByRole('tab', { name: 'Objetivos', exact: true }).click();
  await expect(page.getByText('Objetivo #37', { exact: true })).toBeVisible();
  await expect(page.getByText('Objetivo #142', { exact: true })).toBeVisible();
});

test('ordena objetivos por estado y creación descendente en Lista y Kanban', async ({ page }) => {
  await setup(page);
  const goals = [
    { ...goal, id: 6, status: 'pending', created_at: '2026-03-01T00:00:00Z' },
    { ...goal, id: 1, status: 'done', created_at: '2026-12-01T00:00:00Z' },
    { ...goal, id: '10', status: 'in_progress', created_at: '2026-01-02T00:00:00Z' },
    { ...goal, id: 9, status: 'in_progress', created_at: '2026-01-02T00:00:00Z' },
    { ...goal, id: 7, status: 'in_progress', created_at: '2026-01-03T00:00:00Z' },
    { ...goal, id: 100, status: 'pending', created_at: null },
    { ...goal, id: 200, status: 'pending' },
    { ...goal, id: 8, status: 'pending', created_at: '2026-01-01T00:00:00Z', target_date: '2028-01-01' },
  ];
  await page.route('**/api/projects/1/goals', r => r.fulfill({ json: goals }));
  await page.goto('/');
  await openFirstProject(page);
  await page.getByRole('tab', { name: 'Objetivos', exact: true }).click();
  const expected = [7, 10, 9, 6, 8, 200, 100, 1].map(id => `Objetivo #${id}`);
  await expect(page.locator('.goal-list > article > .notice')).toHaveText(expected);
  await page.getByRole('button', { name: 'Kanban', exact: true }).click();
  await expect(page.getByRole('region', { name: 'En curso', exact: true }).locator('article > .notice')).toHaveText(expected.slice(0, 3));
  await expect(page.getByRole('region', { name: 'Pendientes', exact: true }).locator('article > .notice')).toHaveText(expected.slice(3, 7));
  await expect(page.getByRole('region', { name: 'Completados', exact: true }).locator('article > .notice')).toHaveText(expected.slice(7));
  await page.reload();
  await page.getByRole('tab', { name: 'Objetivos', exact: true }).click();
  await expect(page.locator('.goal-list > article > .notice')).toHaveText(expected);
});

test('reordena tras completar, crear y reabrir sin enviar fechas de creación', async ({ page }) => {
  await setup(page);
  let goals = [
    { ...goal, id: 10, status: 'in_progress', created_at: '2026-01-01T00:00:00Z' },
    { ...goal, id: 11, status: 'pending', created_at: '2026-01-02T00:00:00Z' },
    { ...goal, id: 12, status: 'done', created_at: '2026-01-03T00:00:00Z' },
  ];
  await page.route('**/api/projects/1/goals', r => {
    if (r.request().method() === 'POST') {
      const body = r.request().postDataJSON();
      expect(body).not.toHaveProperty('created_at');
      const created = { ...goal, ...body, id: 20, created_at: '2026-04-01T00:00:00Z' };
      goals.push(created);
      return r.fulfill({ status: 201, json: created });
    }
    return r.fulfill({ json: goals });
  });
  await page.route('**/api/projects/1/goals/*', r => {
    const id = Number(new URL(r.request().url()).pathname.split('/').pop());
    const body = r.request().postDataJSON();
    expect(body).not.toHaveProperty('created_at');
    goals = goals.map(g => g.id === id ? { ...g, ...body } : g);
    return r.fulfill({ json: goals.find(g => g.id === id) });
  });
  await page.goto('/');
  await openFirstProject(page);
  await page.getByRole('tab', { name: 'Objetivos', exact: true }).click();
  const notices = page.locator('.goal-list > article > .notice');
  const card = (id: number) => page.getByRole('article').filter({ has: page.getByText(`Objetivo #${id}`, { exact: true }) });
  await card(10).getByRole('combobox').selectOption('done');
  await expect(notices).toHaveText([11, 12, 10].map(id => `Objetivo #${id}`));
  await page.getByRole('button', { name: 'Nuevo objetivo', exact: true }).click();
  await page.getByLabel('Título', { exact: true }).fill('Objetivo recién creado');
  await page.getByRole('button', { name: 'Guardar objetivo', exact: true }).click();
  await expect(notices).toHaveText([20, 11, 12, 10].map(id => `Objetivo #${id}`));
  await card(11).getByRole('combobox').selectOption('in_progress');
  await expect(notices).toHaveText([11, 20, 12, 10].map(id => `Objetivo #${id}`));
  await card(20).getByRole('combobox').selectOption('in_progress');
  await expect(notices).toHaveText([20, 11, 12, 10].map(id => `Objetivo #${id}`));
  await card(20).getByRole('button', { name: 'Editar objetivo', exact: true }).click();
  await page.getByLabel('Título', { exact: true }).fill('Título actualizado');
  await page.getByRole('button', { name: 'Guardar objetivo', exact: true }).click();
  await expect(notices).toHaveText([20, 11, 12, 10].map(id => `Objetivo #${id}`));
  await page.reload();
  await page.getByRole('tab', { name: 'Objetivos', exact: true }).click();
  await expect(notices).toHaveText([20, 11, 12, 10].map(id => `Objetivo #${id}`));
});

test('cada descripción se puede desplegar y colapsar sin modificar el objetivo', async ({ page }) => {
  await setup(page);
  const second = { ...goal, id: 11, title: 'Segundo objetivo', description: 'Otro detalle', status: 'done' };
  await page.route('**/api/projects/1/goals', r => r.fulfill({ json: [goal, second] }));
  const writes: string[] = [];
  page.on('request', request => { if (!['GET', 'HEAD'].includes(request.method())) writes.push(request.method()); });
  await page.goto('/');
  await openFirstProject(page);
  await page.getByRole('tab', { name: 'Objetivos', exact: true }).click();
  for (const view of ['Lista', 'Kanban']) {
    await page.getByRole('button', { name: view, exact: true }).click();
    const first = page.getByRole('article').filter({ has: page.getByText('Objetivo #10', { exact: true }) });
    const other = page.getByRole('article').filter({ has: page.getByText('Objetivo #11', { exact: true }) });
    const description = first.getByText(goal.description, { exact: true });
    await expect(description).toBeHidden();
    await expect(first.getByRole('heading', { name: goal.title, exact: true })).toBeVisible();
    await expect(first.getByRole('button', { name: 'Editar objetivo', exact: true })).toBeVisible();
    const toggle = first.locator('summary');
    await expect(toggle).toHaveText('Descripción');
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(description).toBeVisible();
    await expect(other.getByText(second.description, { exact: true })).toBeHidden();
    await other.locator('summary').click();
    await expect(other.getByText(second.description, { exact: true })).toBeVisible();
    await toggle.focus();
    await page.keyboard.press('Space');
    await expect(description).toBeHidden();
    await expect(other.getByText(second.description, { exact: true })).toBeVisible();
    await other.locator('summary').click();
    await expect(other.getByText(second.description, { exact: true })).toBeHidden();
  }
  await expect(page.getByRole('heading', { name: goal.title, exact: true })).toBeVisible();
  expect(writes).toEqual([]);
});

test('editar un objetivo plegado conserva la descripción completa sin recortes', async ({ page }) => {
  await setup(page);
  const content = '# Primera línea\n\n<script>texto literal</script>\n\n' + 'Detalle '.repeat(400);
  await page.route('**/api/projects/1/goals', r => r.fulfill({ json: [{ ...goal, description: content }] }));
  await page.goto('/');
  await openFirstProject(page);
  await page.getByRole('tab', { name: 'Objetivos', exact: true }).click();
  await expect(page.locator('.goal-description')).not.toHaveAttribute('open');
  await page.getByRole('button', { name: 'Editar objetivo', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Descripción', exact: true })).toHaveValue(content);
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await page.locator('summary').click();
  await expect(page.locator('.goal-description .note-markdown').getByRole('heading', { name: 'Primera línea', exact: true })).toBeVisible();
  await expect(page.locator('.goal-description .note-markdown > p')).toHaveText('Detalle '.repeat(400));
  await expect(page.locator('.goal-description script')).toHaveCount(0);
});

test('no ofrece un desplegable para descripciones vacías ni de solo espacios', async ({ page }) => {
  await setup(page);
  await page.route('**/api/projects/1/goals', r => r.fulfill({ json: [
    { ...goal, description: '' }, { ...goal, id: 11, description: '   ' },
  ] }));
  await page.goto('/');
  await openFirstProject(page);
  await page.getByRole('tab', { name: 'Objetivos', exact: true }).click();
  for (const view of ['Lista', 'Kanban']) {
    await page.getByRole('button', { name: view, exact: true }).click();
    await expect(page.getByRole('article')).toHaveCount(2);
    await expect(page.locator('.goal-description')).toHaveCount(0);
  }
});

test('CRUD de objetivos con campos explícitos, edición parcial, Kanban y DELETE 204', async ({ page }) => {
  await setup(page);
  let goals = [{ ...goal }];
  await page.route('**/api/projects/1/goals', async r => {
    if (r.request().method() === 'POST') {
      expect(r.request().postDataJSON()).toEqual({ title: 'Nuevo objetivo', description: 'Detalle', status: 'in_progress', target_date: '2027-02-01', milestone_id: 20 });
      goals.push({ ...r.request().postDataJSON(), id: 11, project_id: 1 });
      return r.fulfill({ status: 201, json: goals[1] });
    }
    return r.fulfill({ json: goals });
  });
  await page.route('**/api/projects/1/goals/11', async r => {
    if (r.request().method() === 'DELETE') { goals = goals.filter(g => g.id !== 11); return r.fulfill({ status: 204 }); }
    const patch = r.request().postDataJSON();
    expect(Object.keys(patch)).toHaveLength(1);
    goals = goals.map(g => g.id === 11 ? { ...g, ...patch } : g);
    return r.fulfill({ json: goals.find(g => g.id === 11) });
  });
  await page.goto('/');
  await openFirstProject(page);
  await page.getByRole('tab', { name: 'Objetivos' }).click();
  await page.getByRole('button', { name: 'Nuevo objetivo', exact: true }).click();
  await page.getByLabel('Título', { exact: true }).fill('Nuevo objetivo');
  await page.getByLabel('Descripción', { exact: true }).fill('Detalle');
  await page.getByLabel('Estado', { exact: true }).selectOption('in_progress');
  await page.getByLabel('Fecha objetivo', { exact: true }).fill('2027-02-01');
  await page.getByLabel('Hito', { exact: true }).selectOption('20');
  await page.getByRole('button', { name: 'Guardar objetivo' }).click();
  const card = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Nuevo objetivo', exact: true }) });
  await expect(card).toContainText('Detalle');
  await card.getByRole('button', { name: 'Editar objetivo' }).click();
  await page.getByLabel('Título', { exact: true }).fill('Objetivo editado');
  await page.getByRole('button', { name: 'Guardar objetivo' }).click();
  await page.getByRole('button', { name: 'Kanban', exact: true }).click();
  await page.getByLabel('Estado de Objetivo editado').selectOption('done');
  await expect(page.getByRole('region', { name: 'Completados', exact: true })).toContainText('Objetivo editado');
  page.once('dialog', d => d.dismiss());
  await page.getByRole('article').filter({ hasText: 'Objetivo editado' }).getByRole('button', { name: 'Eliminar objetivo' }).click();
  await expect(page.getByRole('heading', { name: 'Objetivo editado', exact: true })).toBeVisible();
  page.once('dialog', d => d.accept());
  await page.getByRole('article').filter({ hasText: 'Objetivo editado' }).getByRole('button', { name: 'Eliminar objetivo' }).click();
  await expect(page.getByRole('heading', { name: 'Objetivo editado', exact: true })).toHaveCount(0);
});

test('CRUD de hitos, tag existente, progreso y desasociación al borrar', async ({ page }) => {
  await setup(page);
  let milestones = [{ ...milestone }];
  let goals = [{ ...goal, milestone_id: 20 as number | null }];
  await page.route('**/api/projects/1/goals', r => r.fulfill({ json: goals }));
  await page.route('**/api/projects/1/milestones', r => {
    if (r.request().method() === 'POST') {
      expect(r.request().postDataJSON()).toEqual({ version: 'v2', description: 'Segunda entrega', target_date: '2027-03-01', tag_name: 'v1.0' });
      milestones.push({ ...r.request().postDataJSON(), id: 21, project_id: 1, total_goals: 2, completed_goals: 1, progress: 50 });
      return r.fulfill({ status: 201, json: milestones[1] });
    }
    return r.fulfill({ json: milestones });
  });
  await page.route('**/api/projects/1/milestones/*', r => {
    const id = Number(r.request().url().split('/').pop());
    if (r.request().method() === 'DELETE') {
      milestones = milestones.filter(m => m.id !== id); goals = goals.map(g => ({ ...g, milestone_id: null }));
      return r.fulfill({ status: 204 });
    }
    expect(r.request().postDataJSON()).toEqual({ version: 'v2.1' });
    milestones = milestones.map(m => m.id === id ? { ...m, ...r.request().postDataJSON() } : m);
    return r.fulfill({ json: milestones.find(m => m.id === id) });
  });
  await page.goto('/');
  await openFirstProject(page);
  await page.getByRole('tab', { name: 'Hitos', exact: true }).click();
  await page.getByRole('button', { name: 'Nuevo hito' }).click();
  await page.getByLabel('Versión', { exact: true }).fill('v2');
  await page.getByLabel('Descripción', { exact: true }).fill('Segunda entrega');
  await page.getByLabel('Fecha objetivo', { exact: true }).fill('2027-03-01');
  await page.getByLabel('Tag existente', { exact: true }).selectOption('v1.0');
  await page.getByRole('button', { name: 'Guardar hito' }).click();
  let card = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'v2', exact: true }) });
  await expect(card.getByRole('progressbar')).toHaveAttribute('value', '50');
  await expect(card).toContainText('1 de 2 objetivos completados');
  await card.getByRole('button', { name: 'Editar hito' }).click();
  await page.getByLabel('Versión', { exact: true }).fill('v2.1');
  await page.getByRole('button', { name: 'Guardar hito' }).click();
  card = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'v2.1', exact: true }) });
  page.once('dialog', d => d.dismiss());
  await card.getByRole('button', { name: 'Eliminar hito' }).click();
  await expect(card).toBeVisible();
  page.once('dialog', d => d.accept());
  await page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'v1', exact: true }) }).getByRole('button', { name: 'Eliminar hito' }).click();
  await expect(page.getByRole('heading', { name: 'v1', exact: true })).toHaveCount(0);
  await page.getByRole('tab', { name: 'Objetivos' }).click();
  await expect(page.getByRole('article').filter({ hasText: 'Preparar entrega' })).toContainText('Sin hito');
});

test('errores detail array conservan el formulario y permiten reintentar sin inventar datos', async ({ page }) => {
  await setup(page);
  let attempts = 0;
  await page.route('**/api/projects/1/goals', r => {
    if (r.request().method() === 'POST') return r.fulfill(++attempts === 1 ? { status: 422, json: { detail: [{ loc: ['body', 'title'], msg: 'Título rechazado por validación', type: 'value_error' }] } } : { status: 503, json: { detail: 'Servidor ocupado' } });
    return r.fulfill({ json: [] });
  });
  await page.goto('/');
  await openFirstProject(page);
  await page.getByRole('tab', { name: 'Objetivos' }).click();
  await page.getByRole('button', { name: 'Nuevo objetivo' }).click();
  await page.getByLabel('Título', { exact: true }).fill('Conservar texto');
  await expect(page.getByLabel('Título', { exact: true })).toHaveAttribute('maxlength', '200');
  await expect(page.getByLabel('Descripción', { exact: true })).toHaveAttribute('maxlength', '20000');
  await page.getByRole('button', { name: 'Guardar objetivo' }).click();
  await expect(page.getByRole('alert')).toContainText('Título rechazado por validación');
  await expect(page.getByLabel('Título', { exact: true })).toHaveValue('Conservar texto');
  await page.getByRole('button', { name: 'Guardar objetivo' }).click();
  await expect(page.getByRole('alert')).toContainText('Servidor ocupado');
  await expect(page.getByRole('heading', { name: 'Conservar texto' })).toHaveCount(0);
});

test('carga y error de planificación se recuperan; tags 409 no bloquean metadatos sin tag', async ({ page }) => {
  await setup(page);
  let reads = 0, saved = false;
  await page.route('**/api/projects/1/goals', async r => {
    await new Promise(resolve => setTimeout(resolve, 200));
    return r.fulfill(++reads === 1 ? { status: 503, json: { detail: 'Planificación no disponible' } } : { json: [] });
  });
  await page.route('**/api/projects/1/tags', r => r.fulfill({ status: 409, json: { detail: 'Repositorio no sincronizado' } }));
  await page.route('**/api/projects/1/milestones', r => {
    if (r.request().method() === 'POST') {
      expect(r.request().postDataJSON()).toEqual({ version: 'sin-git', description: '', target_date: null, tag_name: null }); saved = true;
      return r.fulfill({ status: 201, json: { ...milestone, version: 'sin-git' } });
    }
    return r.fulfill({ json: saved ? [{ ...milestone, version: 'sin-git' }] : [] });
  });
  await page.goto('/');
  await openFirstProject(page);
  await page.getByRole('tab', { name: 'Hitos', exact: true }).click();
  await expect(page.getByText('Cargando planificación…')).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('Planificación no disponible');
  await page.getByRole('button', { name: 'Reintentar planificación' }).click();
  await expect(page.getByText('Todavía no hay hitos.')).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('Puedes guardar los metadatos');
  await page.getByRole('button', { name: 'Nuevo hito' }).click();
  await page.getByLabel('Versión', { exact: true }).fill('sin-git');
  await expect(page.getByLabel('Versión', { exact: true })).toHaveAttribute('maxlength', '200');
  await page.getByRole('button', { name: 'Guardar hito' }).click();
  await expect(page.getByRole('heading', { name: 'sin-git', exact: true })).toBeVisible();
  await page.route('**/api/projects/1/tags', r => r.fulfill({ json: [{ name: 'v-real', sha: 'bbbbbbb' }] }));
  await page.getByRole('button', { name: 'Reintentar tags' }).click();
  await page.getByRole('button', { name: 'Nuevo hito' }).click();
  await expect(page.getByLabel('Tag existente', { exact: true }).getByRole('option', { name: 'v-real' })).toHaveCount(1);
});

for (const width of [320, 375, 768, 1440]) {
  test(`planificación responsive a ${width}px, ambos temas y controles de teclado`, async ({ page }) => {
    await setup(page);
    await page.route('**/api/projects/1/goals', r => r.fulfill({ json: [{ ...goal, title: 'Objetivo'.repeat(25), description: 'Contenido'.repeat(300) }] }));
    await page.setViewportSize({ width, height: 850 });
    await page.goto('/');
  await openFirstProject(page);
    for (const theme of ['oscuro', 'claro']) {
      await page.getByRole('button', { name: `Activar tema ${theme}` }).click();
      await page.getByRole('tab', { name: 'Objetivos' }).click();
      await page.getByRole('button', { name: 'Kanban', exact: true }).click();
      await expect(page.getByRole('article')).toHaveCount(1);
      const descriptionToggle = page.locator('.goal-description > summary');
      await descriptionToggle.click();
      await expect(page.locator('.goal-description .planning-description')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.getByRole('button', { name: 'Nuevo objetivo' }).click();
      await page.getByLabel('Título', { exact: true }).fill('Teclado');
      await page.getByLabel('Estado', { exact: true }).focus();
      await page.keyboard.press('ArrowDown');
      await expect(page.getByLabel('Estado', { exact: true })).toHaveValue('in_progress');
      await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
      await page.getByRole('tab', { name: 'Hitos', exact: true }).click();
      await page.getByRole('button', { name: 'Nuevo hito' }).click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
  });
}

test('planificación independiente de Git, carga y aislamiento entre proyectos numéricos y string', async ({ page }) => {
  await setup(page);
  await page.route('**/api/projects/2/goals', r => r.fulfill({ json: [] }));
  await page.goto('/');
  await openFirstProject(page);
  await expect(page.getByRole('tab', { name: 'Historial' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: 'Objetivos' }).click();
  await expect(page.getByRole('heading', { name: 'Preparar entrega' })).toBeVisible();
  await switchProject(page, 'otro/repo');
  await page.getByRole('tab', { name: 'Objetivos', exact: true }).click();
  await expect(page.getByText('Todavía no hay objetivos.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Preparar entrega' })).toHaveCount(0);
});
