import { expect, test } from '@playwright/test';
import { openFirstProject } from './navigation';

// Lectura únicamente: el padre prepara un proyecto real ya sincronizado.
// Nunca da de alta repositorios ni llama a /sync.
test('consulta un proyecto Git real existente sin mutarlo', async ({ page, request }) => {
  const id = process.env.PLAYWRIGHT_REAL_PROJECT_ID;
  test.skip(!id, 'Requiere PLAYWRIGHT_REAL_PROJECT_ID de un proyecto existente ready');
  const response = await request.get(`/api/projects/${encodeURIComponent(id!)}`);
  expect(response.ok()).toBe(true);
  const project = await response.json();
  expect(project.sync_status).toBe('ready');
  const graphResponse = await request.get(`/api/projects/${encodeURIComponent(id!)}/graph?limit=100`);
  expect(graphResponse.ok()).toBe(true);
  const graph = await graphResponse.json();
  expect(graph.commits.length).toBeGreaterThan(0);
  await page.goto('/');
  await openFirstProject(page);
  await expect(page.getByRole('img', { name: 'Grafo de commits' })).toBeVisible();
  await expect(page.locator('circle[data-commit]')).toHaveCount(graph.commits.length);
  const sha = graph.commits[0].sha;
  await page.getByRole('button', { name: new RegExp(sha.slice(0, 7)) }).click();
  await expect(page.getByRole('region', { name: 'Detalle del commit' })).toContainText(sha);
});
