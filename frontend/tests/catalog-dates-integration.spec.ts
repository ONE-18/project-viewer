import { expect, test } from '@playwright/test';

test('ordena fechas persistidas de repositorios reales sin interceptar la API', async ({ page, request }) => {
  test.skip(process.env.PLAYWRIGHT_CATALOG_DATES_INTEGRATION !== '1', 'Requiere instancia desechable con al menos dos repositorios sincronizados');
  const response = await request.get('/api/projects');
  expect(response.ok()).toBe(true);
  const projects = await response.json() as { id: number; name: string; repo_created_at: string | null; last_commit_at: string | null }[];
  expect(projects.length).toBeGreaterThanOrEqual(2);
  for (const project of projects) {
    expect(project.repo_created_at).toBeTruthy();
    expect(project.last_commit_at).toBeTruthy();
  }
  await page.goto('/');
  const items = page.getByRole('region', { name: 'Catálogo de proyectos' }).getByRole('button', { name: /^Abrir proyecto / });
  for (const [sort, field] of [['repo_created_desc', 'repo_created_at'], ['commit_desc', 'last_commit_at']] as const) {
    await page.getByLabel('Ordenar por').selectOption(sort);
    const expected = [...projects].sort((a, b) => Date.parse(b[field]!) - Date.parse(a[field]!) || a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }) || String(a.id).localeCompare(String(b.id)));
    await expect(items).toHaveCount(expected.length);
    expect(await items.evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')))).toEqual(expected.map(project => `Abrir proyecto ${project.name}`));
    for (const project of projects) {
      const item = page.getByRole('button', { name: `Abrir proyecto ${project.name}`, exact: true });
      await expect(item.locator(`time[datetime="${project[field]}"]`)).toBeVisible();
    }
  }
  await page.reload();
  await expect(page.getByLabel('Ordenar por')).toHaveValue('commit_desc');
});
