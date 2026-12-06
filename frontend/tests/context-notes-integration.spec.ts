import { test, expect } from '@playwright/test';
import { openFirstProject, switchProject } from './navigation';

test('notas contextuales reales desde commit, objetivo e hito', async ({ page, request, baseURL }) => {
  test.skip(process.env.PLAYWRIGHT_CONTEXT_NOTES_WRITE !== '1', 'Solo instancia desechable');
  expect(new URL(baseURL!).port).not.toBe('8080');
  const projectId = process.env.PLAYWRIGHT_REAL_PROJECT_ID || '1';
  const base = `/api/projects/${projectId}`;
  const goals = await (await request.get(`${base}/goals`)).json();
  const milestones = await (await request.get(`${base}/milestones`)).json();
  const goal = goals[0] || await (await request.post(`${base}/goals`, { data: { title: 'Objetivo contextual' } })).json();
  const milestone = milestones[0] || await (await request.post(`${base}/milestones`, { data: { version: 'v-context' } })).json();
  const graph = await (await request.get(`${base}/graph`)).json();
  const sha = graph.commits[0].sha;
  await page.goto('/');
  await openFirstProject(page);
  for (const [type, target, tab] of [['commit', sha, 'Historial'], ['goal', String(goal.id), 'Objetivos'], ['milestone', String(milestone.id), 'Hitos']]) {
    await page.getByRole('tab', { name: tab, exact: true }).click();
    if (type === 'commit') await page.getByRole('button', { name: new RegExp(sha.slice(0, 7)) }).click();
    await page.getByRole('button', { name: 'Añadir nota', exact: true }).click();
    await expect(page.getByLabel('Tipo de enlace')).toHaveValue(type);
    await page.getByLabel('Título', { exact: true }).fill(`Nota ${type}`);
    await page.getByLabel('Contenido Markdown').fill('**Contexto real**');
    await page.getByRole('button', { name: 'Guardar nota', exact: true }).click();
    await expect(page.getByRole('form', { name: 'Formulario de nota' })).toHaveCount(0);
    const saved = (await (await request.get(`${base}/notes`)).json()).find((n: { title: string }) => n.title === `Nota ${type}`);
    expect(saved.link_type).toBe(type);
    expect(saved.link_target).toBe(target);
  }
});
