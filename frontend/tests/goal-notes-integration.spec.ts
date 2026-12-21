import { test, expect } from '@playwright/test';
import { openFirstProject, switchProject } from './navigation';

test('nota vinculada a tarea real persiste al recargar', async ({ page, request, baseURL }) => {
  test.skip(process.env.PLAYWRIGHT_GOAL_NOTES_WRITE !== '1', 'Solo contenedor desechable');
  expect(new URL(baseURL!).port).not.toBe('8080');
  const goalResponse = await request.post('/api/projects/1/goals', { data: { title: 'Tarea de prueba' } });
  expect(goalResponse.status()).toBe(201);
  const goal = await goalResponse.json();
  await page.goto('/');
  await openFirstProject(page);
  await page.getByRole('tab', { name: 'Notas', exact: true }).click();
  await page.getByRole('button', { name: 'Nueva nota', exact: true }).click();
  await page.getByLabel('Título', { exact: true }).fill('Nota de la tarea');
  await page.getByLabel('Contenido Markdown').fill('**Decisión real**');
  await page.getByLabel('Tipo de enlace').selectOption('goal');
  await page.getByLabel('Tarea', { exact: true }).selectOption(String(goal.id));
  await page.getByRole('button', { name: 'Guardar nota', exact: true }).click();
  await expect(page.getByRole('article')).toContainText(`Tarea: ${goal.id}`);
  await page.reload();
  await page.getByRole('tab', { name: 'Notas', exact: true }).click();
  await expect(page.getByRole('article')).toContainText('Decisión real');
  const notes = await (await request.get('/api/projects/1/notes')).json();
  expect(notes[0].link_type).toBe('goal');
  expect(notes[0].link_target).toBe(String(goal.id));
});
