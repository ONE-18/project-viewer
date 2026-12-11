import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const sha = '0123456789abcdef0123456789abcdef01234567';

test('referencia opcional persiste en API real, recarga y otro cliente; reabrir no la borra', async ({ page, playwright }) => {
  const api = process.env.GOAL_COMMIT_API_URL;
  expect(api, 'Requiere backend desechable explícito').toBeTruthy();
  expect(api).toBe(process.env.PLAYWRIGHT_BASE_URL);
  expect(new URL(api!).hostname).toBe('127.0.0.1');
  expect(new URL(api!).port).not.toBe('8080');
  const setup = await playwright.request.newContext({ baseURL: api });
  const name = `Commit final aislado ${Date.now()}`;
  const response = await setup.post('/api/projects', { data: { name } });
  expect(response.status()).toBe(201);
  const project = await response.json();
  const base = `/api/projects/${project.id}`;
  await page.goto(`/projects/${encodeURIComponent(name)}?tab=goals`);
  await page.getByRole('button', { name: 'Nuevo objetivo', exact: true }).click();
  const form = page.getByRole('form', { name: 'Formulario de objetivo' });
  await form.getByLabel('Título', { exact: true }).fill('Final declarado');
  await expect(form.getByLabel('Commit final (opcional)', { exact: true })).toHaveCount(0);
  await form.getByLabel('Estado', { exact: true }).selectOption('done');
  await form.getByLabel('Commit final (opcional)', { exact: true }).fill(sha);
  await expect(form.getByText(/Referencia declarada; no verificada en Git/)).toBeVisible();
  await form.getByRole('button', { name: 'Guardar objetivo', exact: true }).click();
  await expect(form).toHaveCount(0);
  let card = page.locator('.goal-card').filter({ hasText: 'Final declarado' });
  await expect(card.getByText(sha, { exact: true })).toBeVisible();
  await expect(card.locator('a')).toHaveCount(0); // idea, no invented repository
  await expect(card.locator('.goal-status-badge')).toHaveText('Completado');
  await page.reload();
  await expect(card.getByText(sha, { exact: true })).toBeVisible();
  const other = await playwright.request.newContext({ baseURL: api });
  let goals = await (await other.get(base + '/goals')).json();
  expect(goals).toHaveLength(1);
  expect(goals[0].completion_commit_sha).toBe(sha);
  expect(goals[0].status).toBe('done');
  await card.getByLabel('Estado del objetivo', { exact: true }).selectOption('done');
  await expect(card.locator('.goal-status-badge')).toHaveText('Completado');
  await card.getByLabel('Estado del objetivo', { exact: true }).selectOption('in_progress');
  await expect(card.locator('.goal-status-badge')).toHaveText('En curso');
  await card.getByRole('button', { name: 'Editar objetivo', exact: true }).click();
  await expect(form.getByLabel('Commit final (opcional)', { exact: true })).toHaveCount(0);
  await form.getByLabel('Título', { exact: true }).fill('Final conservado');
  await form.getByRole('button', { name: 'Guardar objetivo', exact: true }).click();
  card = page.locator('.goal-card').filter({ hasText: 'Final conservado' });
  await expect(form).toHaveCount(0);
  await page.getByRole('button', { name: 'Kanban', exact: true }).click();
  await expect(card.getByText(sha, { exact: true })).toBeVisible();
  goals = await (await other.get(base + '/goals')).json();
  expect(goals[0].completion_commit_sha).toBe(sha);
  expect(goals[0].status).toBe('in_progress');
  // Resumen deliberately still shows only goals with notes.
  expect((await setup.post(base + '/notes', { data: { title: 'Evidencia', link_type: 'goal', link_target: String(goals[0].id) } })).status()).toBe(201);
  await page.getByRole('tab', { name: 'Resumen', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Objetivo Final conservado', exact: true }).getByText(sha, { exact: true })).toBeVisible();
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Descargar Markdown', exact: true }).click();
  expect(await readFile((await (await downloaded).path())!, 'utf8')).toContain(`Commit final (referencia declarada, no verificada en Git): ${sha}`);
  await page.getByRole('tab', { name: 'Objetivos', exact: true }).click();
  await expect(card).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('goal-commit-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 320, height: 900 });
  await page.getByRole('button', { name: 'Activar tema oscuro', exact: true }).click();
  await card.getByRole('button', { name: 'Editar objetivo', exact: true }).click();
  await page.screenshot({ path: test.info().outputPath('goal-commit-form-320.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(form.getByLabel('Commit final (opcional)', { exact: true })).toHaveCount(0);
  await form.getByLabel('Estado', { exact: true }).selectOption('done');
  await expect(form.getByLabel('Commit final (opcional)', { exact: true })).toHaveValue(sha);
  await form.getByLabel('Commit final (opcional)', { exact: true }).fill('');
  await form.getByRole('button', { name: 'Guardar objetivo', exact: true }).click();
  await expect(form).toHaveCount(0);
  await page.reload();
  await expect(card).toBeVisible();
  await expect(card.getByText(sha, { exact: true })).toHaveCount(0);
  goals = await (await other.get(base + '/goals')).json();
  expect(goals[0].completion_commit_sha).toBeNull();
  expect(goals[0].status).toBe('done');
  await other.dispose(); await setup.dispose();
});

test('presentación simulada: validación literal y enlaces seguros en Lista Kanban Resumen y Markdown', async ({ page }) => {
  const project = { id: 1, name: 'Enlace final', repo_url: 'https://github.com/ONE-18/project-viewer.git', sync_status: 'ready' };
  const goal = { id: 1, project_id: 1, title: 'Asociado', description: '', status: 'done', target_date: null, milestone_id: null, completion_commit_sha: sha };
  let repo = project.repo_url;
  let writes = 0;
  await page.route('**/api/session', r => r.fulfill({ json: { authenticated: true, auth_required: false } }));
  await page.route('**/api/projects', r => r.fulfill({ json: [{ ...project, repo_url: repo }] }));
  await page.route('**/api/projects/1/goals', r => r.fulfill({ json: [goal] }));
  await page.route('**/api/projects/1/milestones', r => r.fulfill({ json: [] }));
  await page.route('**/api/projects/1/goal-order', r => r.fulfill({ json: { mode: 'created_desc', revision: 0, goal_ids: [1] } }));
  await page.route('**/api/projects/1/notes', r => r.fulfill({ json: [{ id: 1, project_id: 1, title: 'Nota', content: '', link_type: 'goal', link_target: '1', created_at: '2026-01-01', updated_at: '2026-01-01' }] }));
  await page.route('**/api/projects/1/goals/1', r => { writes++; return r.fulfill({ status: 503, json: { detail: 'Guardado no disponible' } }); });
  await page.goto('/projects/Enlace%20final?tab=goals');
  const card = page.locator('.goal-card');
  await card.getByRole('button', { name: 'Editar objetivo', exact: true }).click();
  const form = page.getByRole('form', { name: 'Formulario de objetivo' });
  for (const invalid of ['A'.repeat(40), sha.slice(0, 7), ` ${sha}`, `${sha} `, `https://github.com/o/r/commit/${sha}`]) {
    await form.getByLabel('Commit final (opcional)', { exact: true }).fill(invalid);
    await form.getByRole('button', { name: 'Guardar objetivo', exact: true }).click();
    await expect(form).toBeVisible();
    expect(writes).toBe(0);
  }
  await form.getByLabel('Commit final (opcional)', { exact: true }).fill('b'.repeat(40));
  await form.getByRole('button', { name: 'Guardar objetivo', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Guardado no disponible');
  await expect(form.getByLabel('Commit final (opcional)', { exact: true })).toHaveValue('b'.repeat(40));
  await form.getByRole('button', { name: 'Cancelar', exact: true }).click();
  const href = `https://github.com/ONE-18/project-viewer/commit/${sha}`;
  for (const view of ['Lista', 'Kanban']) {
    await page.getByRole('button', { name: view, exact: true }).click();
    const link = card.getByRole('link', { name: sha, exact: true });
    await expect(link).toHaveAttribute('href', href);
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  }
  await page.getByRole('tab', { name: 'Resumen', exact: true }).click();
  await expect(page.getByRole('link', { name: sha, exact: true })).toHaveAttribute('href', href);
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Descargar Markdown', exact: true }).click();
  expect(await readFile((await (await downloaded).path())!, 'utf8')).toContain(`[${sha}](${href})`);
  // Untrusted project metadata must not become an active link, even if API data is malformed.
  for (const invalid of ['javascript:alert(1)', 'https://github.com.evil.invalid/o/r', 'https://github.com/o/../r', 'https://github.com/o/r?x=1', 'https://user@github.com/o/r']) {
    repo = invalid;
    await page.goto('/projects/Enlace%20final?tab=goals');
    await expect(card.getByText(sha, { exact: true })).toBeVisible();
    await expect(card.getByRole('link')).toHaveCount(0);
  }
  expect(writes).toBe(1);
});


test('completed-only editor on official dev with every API request mocked', async ({ page }) => {
  const project = { id: 1, name: 'Completed only', repo_url: null, sync_status: 'not_configured' };
  const historical = { id: 1, project_id: 1, title: 'Reopened historical', description: '', status: 'in_progress', target_date: null, milestone_id: null, completion_commit_sha: sha };
  let goals = [historical];
  const writes: { method: string; body: Record<string, unknown> }[] = [];
  // Catch ALL API traffic first: no ordinary-dev reads or writes are needed.
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (!['GET', 'HEAD'].includes(request.method())) {
      expect(path).toMatch(/^\/api\/projects\/1\/goals(?:\/1)?$/);
      const body = request.postDataJSON();
      writes.push({ method: request.method(), body });
      const saved = { ...historical, id: path.endsWith('/1') ? 1 : 2, completion_commit_sha: null, ...body };
      if (request.method() === 'POST') goals = [...goals, saved];
      else goals = goals.map(g => g.id === 1 ? { ...g, ...body } : g);
      return route.fulfill({ status: request.method() === 'POST' ? 201 : 200, json: saved });
    }
    let data: unknown = [];
    if (path === '/api/session') data = { authenticated: true, auth_required: false };
    else if (path === '/api/projects') data = [project];
    else if (path.endsWith('/goals')) data = goals;
    else if (path.endsWith('/goal-order')) data = { mode: 'created_desc', revision: 0, goal_ids: goals.map(g => g.id) };
    return route.fulfill({ json: data });
  });
  await page.goto('/projects/Completed%20only?tab=goals');
  await page.getByRole('button', { name: 'Nuevo objetivo', exact: true }).click();
  const form = page.getByRole('form', { name: 'Formulario de objetivo' });
  const field = form.getByLabel('Commit final (opcional)', { exact: true });
  const help = form.getByText(/Referencia declarada; no verificada en Git/);
  await expect(field).toHaveCount(0); await expect(help).toHaveCount(0);
  await form.getByLabel('Título', { exact: true }).fill('Draft');
  await form.getByLabel('Estado', { exact: true }).selectOption('in_progress');
  await expect(field).toHaveCount(0); await expect(help).toHaveCount(0);
  await form.getByLabel('Estado', { exact: true }).selectOption('done');
  await expect(field).toBeVisible(); await expect(help).toBeVisible();
  await field.fill(sha);
  await form.getByLabel('Estado', { exact: true }).selectOption('pending');
  await expect(field).toHaveCount(0); await expect(help).toHaveCount(0);
  await form.getByLabel('Estado', { exact: true }).selectOption('done');
  await expect(field).toHaveValue(sha);
  await field.fill('invalid-draft');
  await form.getByLabel('Estado', { exact: true }).selectOption('in_progress');
  await expect(field).toHaveCount(0); await expect(help).toHaveCount(0);
  await form.getByRole('button', { name: 'Guardar objetivo', exact: true }).click();
  await expect(form).toHaveCount(0);
  expect(writes).toHaveLength(1);
  expect(writes[0].body.status).toBe('in_progress');
  expect(writes[0].body.completion_commit_sha ?? null).toBeNull();
  const card = page.locator('.goal-card').filter({ hasText: 'Reopened historical' });
  await expect(card.getByText(sha, { exact: true })).toBeVisible();
  await card.getByRole('button', { name: 'Editar objetivo', exact: true }).click();
  await expect(field).toHaveCount(0); await expect(help).toHaveCount(0);
  await form.getByLabel('Estado', { exact: true }).selectOption('done');
  await expect(field).toHaveValue(sha);
  await field.fill('b'.repeat(40));
  await form.getByLabel('Estado', { exact: true }).selectOption('in_progress');
  await form.getByLabel('Título', { exact: true }).fill('Reopened edited');
  await form.getByRole('button', { name: 'Guardar objetivo', exact: true }).click();
  await expect(form).toHaveCount(0);
  expect(writes).toHaveLength(2);
  expect(writes[1].body).toEqual({ title: 'Reopened edited' });
  await expect(page.locator('.goal-card').filter({ hasText: 'Reopened edited' }).getByText(sha, { exact: true })).toBeVisible();
});
