import { test, expect } from '@playwright/test';
import { openFirstProject, switchProject } from './navigation';

for (const origin of ['commit', 'goal', 'milestone'] as const) {
  test(`crea nota preenlazada desde ${origin} sin guardar antes de confirmar`, async ({ page }) => {
    const sha = 'a'.repeat(40);
    const project = { id: 1, name: 'repo', repo_url: 'https://github.com/a/b', sync_status: 'ready', sync_error: null };
    const commit = { sha, parents: [], author: 'Autor', email: 'a@example.test', date: '2026-01-01T00:00:00Z', message: 'Commit de prueba', refs: [] };
    const goals = [{ id: 7, title: 'Objetivo de prueba', description: '', status: 'pending', target_date: null, milestone_id: null }];
    const milestones = [{ id: 8, version: 'v1', description: '', target_date: null, tag_name: null, progress: 0, total_goals: 0, completed_goals: 0 }];
    await page.route('**/api/session', r => r.fulfill({ json: { authenticated: true, auth_required: false } }));
    await page.route('**/api/projects', r => r.fulfill({ json: [project, { ...project, id: 2, name: 'segundo' }] }));
    await page.route('**/api/projects/*/graph?*', r => r.fulfill({ json: { commits: [commit], branches: ['main'], tags: [], truncated: false } }));
    await page.route('**/api/projects/1/commits/*', r => r.fulfill({ json: { ...commit, files: [], files_truncated: false } }));
    await page.route('**/api/projects/*/goals', r => r.fulfill({ json: goals }));
  await page.route('**/api/projects/*/goal-order', r => r.fulfill({ json: { mode: 'created_desc', goal_ids: [], revision: 0 } }));
    await page.route('**/api/projects/*/milestones', r => r.fulfill({ json: milestones }));
    await page.route('**/api/projects/*/tags', r => r.fulfill({ json: [] }));
    let writes = 0;
    await page.route('**/api/projects/*/notes', r => {
      if (r.request().method() !== 'POST') return r.fulfill({ json: [] });
      writes++;
      const body = r.request().postDataJSON();
      expect(Object.keys(body).sort()).toEqual(['content', 'link_target', 'link_type', 'title']);
      expect(body.link_type).toBe(origin);
      expect(body.link_target).toBe(origin === 'commit' ? sha : origin === 'goal' ? '7' : '8');
      return r.fulfill({ status: 201, json: { ...body, id: 1, project_id: 1, created_at: commit.date, updated_at: commit.date } });
    });
    await page.goto('/');
  await openFirstProject(page);
    if (origin === 'commit') await page.getByRole('button', { name: /aaaaaaa/ }).click();
    else await page.getByRole('tab', { name: origin === 'goal' ? 'Objetivos' : 'Hitos', exact: true }).click();
    await page.getByRole('button', { name: 'Añadir nota', exact: true }).click();
    await expect(page.getByRole('tab', { name: 'Notas', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByLabel('Tipo de enlace')).toHaveValue(origin);
    const target = page.getByLabel(origin === 'commit' ? 'SHA completo' : origin === 'goal' ? 'Objetivo' : 'Hito', { exact: true });
    await expect(target).toHaveValue(origin === 'commit' ? sha : origin === 'goal' ? '7' : '8');
    expect(writes).toBe(0);
    await page.getByLabel('Título', { exact: true }).fill('Nota contextual');
    await page.getByLabel('Contenido Markdown').fill('**Detalle**');
    await page.getByRole('button', { name: 'Guardar nota', exact: true }).click();
    await expect(page.getByRole('form', { name: 'Formulario de nota' })).toHaveCount(0);
    expect(writes).toBe(1);
    await page.getByRole('tab', { name: 'Historial', exact: true }).click();
    await page.getByRole('tab', { name: 'Notas', exact: true }).click();
    await expect(page.getByRole('form', { name: 'Formulario de nota' })).toHaveCount(0);
  });
}
