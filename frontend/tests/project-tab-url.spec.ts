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

test('la URL restaura pestaña, recarga e historial conservando proyecto, parámetros y hash', async ({ page }) => {
  await setup(page);
  await page.goto(path + '?tab=notes&keep=1#anchor');
  await selected(page, 'Notas');
  await page.getByRole('tab', { name: 'Objetivos', exact: true }).click();
  expect(new URL(page.url()).searchParams.get('tab')).toBe('goals');
  expect(new URL(page.url()).searchParams.get('keep')).toBe('1');
  expect(new URL(page.url()).hash).toBe('#anchor');
  await page.reload();
  await selected(page, 'Objetivos');
  await page.goBack();
  await selected(page, 'Notas');
  await page.goForward();
  await selected(page, 'Objetivos');
  await page.getByRole('tab', { name: 'Objetivos', exact: true }).click();
  await page.goBack();
  await selected(page, 'Notas'); // Re-selecting a tab must not add another history entry.
  await page.getByRole('button', { name: 'Volver a proyectos', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Catálogo de proyectos', exact: true })).toBeVisible();
  await page.goBack();
  await selected(page, 'Notas');
});

test('pestañas por defecto e inválidas respetan proyectos sin repositorio y no ocultan la selección', async ({ page }) => {
  await setup(page);
  await page.goto(path);
  await selected(page, 'Historial');
  await page.goto(path + '?tab=unknown&keep=1');
  await selected(page, 'Historial');
  await expect.poll(() => new URL(page.url()).searchParams.get('tab')).toBe('history');
  expect(new URL(page.url()).searchParams.get('keep')).toBe('1');
  await page.goto('/projects/Idea');
  await selected(page, 'Objetivos');
  await page.goto('/projects/Idea?tab=history&keep=2');
  await selected(page, 'Objetivos');
  await expect.poll(() => new URL(page.url()).searchParams.get('tab')).toBe('goals');
  await page.goto('/projects/Idea?tab=notes&tab=goals');
  await selected(page, 'Notas');
  await expect.poll(() => new URL(page.url()).searchParams.getAll('tab')).toEqual(['notes']);
});

test('Añadir nota cambia la URL sin perder su objetivo y Atrás/Adelante no reabre borradores', async ({ page }) => {
  await setup(page);
  await page.goto(path + '?tab=goals');
  await selected(page, 'Objetivos');
  await page.getByRole('button', { name: 'Añadir nota', exact: true }).click();
  await selected(page, 'Notas');
  expect(new URL(page.url()).searchParams.get('tab')).toBe('notes');
  await expect(page.getByRole('form', { name: 'Formulario de nota', exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Objetivo', exact: true })).toHaveValue('35');
  await page.goBack();
  await selected(page, 'Objetivos');
  await page.goForward();
  await selected(page, 'Notas');
  await expect(page.getByRole('form', { name: 'Formulario de nota', exact: true })).toHaveCount(0);
});
