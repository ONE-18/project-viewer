import { test, expect } from '@playwright/test';
import { openFirstProject, switchProject } from './navigation';

test('vincula una nota a un objetivo del proyecto', async ({ page }) => {
  const project = { id: 1, name: 'repo', repo_url: 'https://github.com/a/b', sync_status: 'error', sync_error: 'Offline' };
  await page.route('**/api/session', r => r.fulfill({ json: { authenticated: true, auth_required: false } }));
  await page.route('**/api/projects', r => r.fulfill({ json: [project] }));
  await page.route('**/api/projects/1/goals', r => r.fulfill({ json: [{ id: 7, title: 'Publicar MVP' }] }));
  await page.route('**/api/projects/1/notes', r => {
    if (r.request().method() === 'POST') {
      expect(r.request().postDataJSON()).toEqual({ title: 'Decisión', content: 'Detalle', link_type: 'goal', link_target: '7' });
      return r.fulfill({ status: 201, json: { ...r.request().postDataJSON(), id: 2, project_id: 1, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' } });
    }
    return r.fulfill({ json: [] });
  });
  await page.goto('/');
  await openFirstProject(page);
  await page.getByRole('tab', { name: 'Notas', exact: true }).click();
  await page.getByRole('button', { name: 'Nueva nota', exact: true }).click();
  await page.getByLabel('Título', { exact: true }).fill('Decisión');
  await page.getByLabel('Contenido Markdown').fill('Detalle');
  await page.getByLabel('Tipo de enlace').selectOption('goal');
  await page.getByLabel('Objetivo', { exact: true }).selectOption('7');
  await page.getByRole('button', { name: 'Guardar nota', exact: true }).click();
  await expect(page.getByRole('article')).toContainText('Objetivo: 7');
});
