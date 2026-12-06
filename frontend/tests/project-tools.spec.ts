import { expect, test } from '@playwright/test';

for (const width of [320, 1440]) {
  test(`herramientas de proyectos ocultas hasta pulsar el botón de cabecera a ${width}px`, async ({ page }) => {
    await page.route('**/api/session', r => r.fulfill({ json: { authenticated: true, auth_required: false } }));
    await page.route('**/api/projects', r => r.fulfill({ json: [] }));
    await page.setViewportSize({ width, height: 850 });
    await page.goto('/');
    await expect(page.getByLabel('URL de GitHub')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Explorar mi GitHub' })).toBeHidden();
    const toggle = page.getByRole('banner').getByRole('button', { name: 'Añadir proyectos', exact: true });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByLabel('URL de GitHub')).toBeFocused();
    await expect(page.getByRole('button', { name: 'Explorar mi GitHub' })).toBeVisible();
    await toggle.click();
    await expect(page.getByLabel('URL de GitHub')).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.reload();
    await expect(page.getByLabel('URL de GitHub')).toBeHidden();
  });
}
