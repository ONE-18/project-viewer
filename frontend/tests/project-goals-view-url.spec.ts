import { test, expect, type Page } from '@playwright/test';

const project = { id: 1, name: 'Pestañas ñ / prueba', description: '', repo_url: 'https://github.com/test/offline', sync_status: 'error', sync_error: 'Fixture sin Git', default_branch: null, last_synced_at: null };
const idea = { ...project, id: 2, name: 'Idea', repo_url: null, sync_status: 'not_configured', sync_error: null };
const path = `/projects/${encodeURIComponent(project.name)}`;
async function setup(page: Page) {
  await page.route('**/api/session', r => r.fulfill({ json: { authenticated: true, auth_required: false } }));
  await page.route('**/api/projects', r => r.fulfill({ json: [project, idea] }));
  await page.route('**/api/projects/*/goals', r => r.fulfill({ json: [{ id: 35, project_id: 1, title: 'Objetivo de prueba', description: '', status: 'pending', target_date: null, milestone_id: null }] }));
  await page.route('**/api/projects/*/milestones', r => r.fulfill({ json: [] }));
  await page.route('**/api/projects/*/notes', r => r.fulfill({ json: [] }));
  await page.route('**/api/projects/*/goal-order', r => r.fulfill({ json: { mode: 'created_desc', revision: 0, goal_ids: [35] } }));
}
const selected = (page: Page, name: string) => expect(page.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true');

// API fixtures only: exercises the official dev assets, not backend persistence.
const viewSelected = (page: Page, name: string) => expect(page.getByRole('button', { name, exact: true })).toHaveAttribute('aria-pressed', 'true');

test('goals view is restored from URL, reload and browser history without duplicate selection', async ({ page }) => {
  await setup(page);
  await page.goto(path + '?tab=goals&view=kanban&keep=1#anchor');
  await viewSelected(page, 'Kanban');
  await page.reload();
  await viewSelected(page, 'Kanban');
  const initialHistory = await page.evaluate(() => history.length);
  await page.getByRole('button', { name: 'Lista', exact: true }).click();
  await viewSelected(page, 'Lista');
  expect(new URL(page.url()).searchParams.get('view')).toBe('list');
  expect(new URL(page.url()).searchParams.get('tab')).toBe('goals');
  expect(new URL(page.url()).searchParams.get('keep')).toBe('1');
  expect(new URL(page.url()).hash).toBe('#anchor');
  expect(await page.evaluate(() => history.length)).toBe(initialHistory + 1);
  await page.getByRole('button', { name: 'Lista', exact: true }).click();
  expect(await page.evaluate(() => history.length)).toBe(initialHistory + 1);
  await page.goBack();
  await viewSelected(page, 'Kanban');
  await page.goForward();
  await viewSelected(page, 'Lista');
});

test('explicit invalid and duplicate views normalize with tabs in one replacement preserving foreign URL state', async ({ page }) => {
  await setup(page);
  await page.goto('/');
  await page.goto(path + '?tab=invalid&tab=goals&view=invalid&view=kanban&keep=1&keep=2#anchor');
  await selected(page, 'Historial');
  await expect.poll(() => new URL(page.url()).searchParams.getAll('view')).toEqual(['list']);
  expect(new URL(page.url()).searchParams.getAll('tab')).toEqual(['history']);
  expect(new URL(page.url()).searchParams.getAll('keep')).toEqual(['1', '2']);
  expect(new URL(page.url()).hash).toBe('#anchor');
  await page.goBack();
  await expect(page.getByRole('region', { name: 'Catálogo de proyectos', exact: true })).toBeVisible();
  await page.goto('/projects/Idea?tab=history&view=kanban&view=list&keep=3#idea');
  await viewSelected(page, 'Kanban');
  await expect.poll(() => new URL(page.url()).searchParams.getAll('view')).toEqual(['kanban']);
  expect(new URL(page.url()).searchParams.getAll('tab')).toEqual(['goals']);
  expect(new URL(page.url()).searchParams.get('keep')).toBe('3');
  expect(new URL(page.url()).hash).toBe('#idea');
  await page.goto('/projects/Idea?view=');
  await viewSelected(page, 'Lista');
  await expect.poll(() => new URL(page.url()).searchParams.get('view')).toBe('list');
});

test('bare idea links default to list; chosen view survives tabs but never leaks to another project', async ({ page }) => {
  await setup(page);
  await page.goto('/projects/Idea');
  await viewSelected(page, 'Lista');
  expect(new URL(page.url()).search).toBe('');
  const initialHistory = await page.evaluate(() => history.length);
  await page.getByRole('button', { name: 'Lista', exact: true }).click();
  expect(await page.evaluate(() => history.length)).toBe(initialHistory);
  expect(new URL(page.url()).search).toBe('');
  await page.getByRole('button', { name: 'Kanban', exact: true }).click();
  expect(new URL(page.url()).searchParams.get('tab')).toBe('goals');
  expect(new URL(page.url()).searchParams.get('view')).toBe('kanban');
  for (const tab of ['Hitos', 'Notas']) {
    await page.getByRole('tab', { name: tab, exact: true }).click();
    await selected(page, tab);
    expect(new URL(page.url()).searchParams.get('view')).toBe('kanban');
    await page.getByRole('tab', { name: 'Objetivos', exact: true }).click();
    await viewSelected(page, 'Kanban');
  }
  await page.reload();
  await viewSelected(page, 'Kanban');
  await page.getByRole('button', { name: 'Volver a proyectos', exact: true }).click();
  await page.getByRole('link', { name: `Abrir proyecto ${project.name}`, exact: true }).click();
  await selected(page, 'Historial');
  expect(new URL(page.url()).search).toBe('');
  await page.getByRole('tab', { name: 'Objetivos', exact: true }).click();
  await viewSelected(page, 'Lista');
});
