import { test, expect, type Page } from '@playwright/test';

const project = { id: 1, name: 'notes-progress-test', repo_url: 'https://github.com/test/offline', sync_status: 'error', sync_error: 'Fixture sin Git', default_branch: null, last_synced_at: null };
async function setup(page: Page) {
  const notes = [{ id: 1, project_id: 1, title: 'Nota primera', content: '**Texto íntegro**\n\n| A | B |\n| - | - |\n| x | y |', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', link_type: 'milestone', link_target: '1' }, { id: 2, project_id: 1, title: 'Nota segunda', content: 'Segundo contenido', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', link_type: null, link_target: null }];
  const milestones = [{ id: 1, project_id: 1, version: 'v1', description: 'Hito', target_date: null, tag_name: null, total_goals: 3, completed_goals: 2, progress: 66.66666666666667 }, { id: 2, project_id: 1, version: 'v2', description: '', target_date: null, tag_name: null, total_goals: 0, completed_goals: 0, progress: 0 }, { id: 3, project_id: 1, version: 'v3', description: '', target_date: null, tag_name: null, total_goals: 1, completed_goals: 1, progress: 100 }];
  const writes: string[] = [];
  page.on('request', r => { if (!['GET', 'HEAD'].includes(r.method())) writes.push(r.method()); });
  await page.route('**/api/session', r => r.fulfill({ json: { authenticated: true, auth_required: false } }));
  await page.route('**/api/projects', r => r.fulfill({ json: [project] }));
  await page.route('**/api/projects/1', r => r.fulfill({ json: project }));
  await page.route('**/api/projects/1/notes', r => r.fulfill({ json: notes }));
  await page.route('**/api/projects/1/milestones', r => r.fulfill({ json: milestones }));
  await page.route('**/api/projects/1/goals', r => r.fulfill({ json: [] }));
  await page.route('**/api/projects/1/goal-order', r => r.fulfill({ json: { mode: 'created_desc', revision: 0, goal_ids: [] } }));
  await page.goto('/projects/notes-progress-test');
  return { notes, writes };
}

test('44 notas colapsables independientes por teclado conservan edición, Markdown y acciones', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const { notes, writes } = await setup(page);
  await page.getByRole('tab', { name: 'Notas', exact: true }).click();
  const first = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Nota primera', exact: true }) });
  const second = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Nota segunda', exact: true }) });
  await expect(first.locator('strong')).toBeVisible();
  await expect(first.locator('details.note-content')).toHaveAttribute('open', '');
  await first.locator('summary').focus();
  await page.keyboard.press('Enter');
  await expect(first.locator('strong')).toBeHidden();
  await expect(second.getByText('Segundo contenido', { exact: true })).toBeVisible();
  await expect(first.getByRole('heading', { name: 'Nota primera', exact: true })).toBeVisible();
  await expect(first.getByRole('button', { name: 'Editar nota', exact: true })).toBeVisible();
  await expect(first.locator('time')).toHaveCount(2);
  await first.getByRole('button', { name: 'Editar nota', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Contenido Markdown', exact: true })).toHaveValue(notes[0].content);
  await expect(page.getByRole('region', { name: 'Vista previa' }).getByRole('table')).toBeVisible();
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await first.locator('summary').focus();
  await page.keyboard.press('Space');
  await expect(first.getByRole('table')).toBeVisible();
  await page.getByRole('tab', { name: 'Resumen', exact: true }).click();
  const summaryNote = page.getByRole('region', { name: 'Nota Nota primera', exact: true });
  await expect(summaryNote.getByRole('table')).toBeVisible();
  await summaryNote.locator('summary').click();
  await expect(summaryNote.getByRole('table')).toBeHidden();
  await expect(summaryNote.getByRole('heading', { name: 'Nota primera', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Activar tema oscuro', exact: true }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: '../.git/goals-44-45/notes-dark-320.png', fullPage: true });
  expect(writes).toEqual([]);
});

test('45 porcentajes con máximo dos decimales en hitos, resumen y descarga sin alterar progreso', async ({ page }) => {
  await setup(page);
  await page.getByRole('tab', { name: 'Hitos', exact: true }).click();
  const cards = page.locator('.planning-card');
  await expect(cards.nth(0)).toContainText('66,67%');
  await expect(cards.nth(1)).toContainText('0%');
  await expect(cards.nth(2)).toContainText('100%');
  await expect(page.getByRole('progressbar', { name: 'Progreso de v1' })).toHaveAttribute('value', '66.66666666666667');
  await expect(page.locator('.planning')).not.toContainText('66.66666666666667%');
  await page.getByRole('tab', { name: 'Resumen', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Hito v1', exact: true })).toContainText('66,67%');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Descargar Markdown', exact: true }).click()]);
  const stream = await download.createReadStream();
  let content = '';
  for await (const chunk of stream!) content += chunk.toString();
  expect(content).toContain('66,67%');
  expect(content).not.toContain('66.66666666666667%');
});
