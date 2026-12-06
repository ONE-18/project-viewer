import { type Page } from '@playwright/test';

export async function openFirstProject(page: Page) {
  await page.getByRole('button', { name: /^Abrir proyecto / }).first().click();
}

export async function switchProject(page: Page, name: string) {
  await page.getByRole('button', { name: 'Volver a proyectos', exact: true }).click();
  await page.getByRole('button', { name: `Abrir proyecto ${name}`, exact: true }).click();
}
