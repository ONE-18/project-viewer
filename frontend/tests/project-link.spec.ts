import { expect, test } from '@playwright/test';
import { openFirstProject, switchProject } from './navigation';

test('la URL del proyecto es un enlace al repositorio en otra pestaña', async ({ page }) => {
  const url = 'https://github.com/example/repo.git';
  await page.route('**/api/session', r => r.fulfill({ json: { authenticated: true, auth_required: false } }));
  await page.route('**/api/projects', r => r.fulfill({ json: [{ id: 1, name: 'repo', repo_url: url, sync_status: 'error', sync_error: 'Offline' }] }));
  await page.goto('/');
  await openFirstProject(page);
  const link = page.getByRole('link', { name: url, exact: true });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute('href', url);
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
});
