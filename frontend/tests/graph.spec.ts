import { expect, test, type Page } from '@playwright/test';
import { openFirstProject, switchProject } from './navigation';

const project = { id: 'p1', name: 'equipo/repo', repo_url: 'https://github.com/equipo/repo', default_branch: 'main', last_synced_at: '2026-01-01T12:00:00Z', sync_status: 'ready', sync_error: null };
const commit = (sha: string, parents: string[], message: string, refs: string[] = []) => ({ sha, parents, message, refs, author: 'Ana', email: 'ana@example.test', date: '2026-01-01T12:00:00Z' });
const graph = { commits: [commit('aaaaaaa', ['bbbbbbb', 'ccccccc'], 'Merge real', ['main']), commit('bbbbbbb', ['ddddddd'], 'Cambio principal'), commit('ccccccc', ['ddddddd'], 'Cambio lateral', ['feature']), commit('ddddddd', ['eeeeeee'], 'Base')], branches: ['main', 'feature'], tags: [{ name: 'v1.0', sha: 'aaaaaaa' }], truncated: true };
const integratedPR = { number: 7, title: 'Mejora integrada desde una rama eliminada', head_ref: 'feature/deleted', base_ref: 'main', merged_at: '2026-01-02T03:04:05Z', url: 'https://github.com/equipo/repo/pull/7' };

test('PR integrada muestra badge y detalle sin inventar nodos y refresca caché', async ({ page }) => {
  await setup(page);
  let stale = true;
  const enriched = () => ({ ...graph, commits: graph.commits.map((c, i) => ({ ...c, pull_requests: i === 1 ? [integratedPR] : [] })), pull_request_cache: { stale, updated_at: '2026-01-02T12:00:00Z', error: stale ? 'PR desactualizadas: no se pudo consultar GitHub.' : null } });
  await page.route('**/api/projects/p1/graph?*', r => r.fulfill({ json: enriched() }));
  await page.route('**/api/projects/p1/commits/bbbbbbb', r => r.fulfill({ json: { ...graph.commits[1], pull_requests: [integratedPR], files: [], files_truncated: false } }));
  await page.route('**/api/projects/p1/sync', r => { stale = false; return r.fulfill({ json: { ...project, sync_status: 'pending' } }); });
  await page.route('**/api/projects/p1', r => r.fulfill({ json: stale ? project : { ...project, last_synced_at: '2026-01-02T12:00:00Z' } }));
  await page.setViewportSize({ width: 375, height: 850 });
  await page.goto('/');
  await openFirstProject(page);
  await expect(page.getByText('PR #7: ' + integratedPR.title, { exact: true })).toBeVisible();
  await expect(page.getByText(/PR desactualizadas/)).toBeVisible();
  await expect(page.locator('circle[data-commit]')).toHaveCount(4);
  await expect(page.locator('path[data-parent]')).toHaveCount(5);
  await page.getByRole('button', { name: /bbbbbbb/ }).click();
  const detail = page.getByRole('region', { name: 'Detalle del commit' });
  await expect(detail).toContainText('PR integrada');
  await expect(detail).toContainText('feature/deleted → main');
  await expect(detail.locator('time[datetime="2026-01-02T03:04:05Z"]')).toBeVisible();
  await expect(detail.getByRole('link', { name: /PR #7/ })).toHaveAttribute('href', integratedPR.url);
  await expect(detail.getByRole('link', { name: /PR #7/ })).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(page.getByText(/squash/i)).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const rows = await page.locator('.commit-list > li').evaluateAll(rows => rows.map(row => row.getBoundingClientRect().height));
  expect(rows.every(h => h === 100)).toBe(true);
  await page.screenshot({ path: process.env.PR_SCREENSHOT || '/tmp/pr-trace-mobile.png', fullPage: true });
  await page.getByRole('button', { name: 'Sincronizar', exact: true }).click();
  await expect(page.getByText(/PR actualizadas/)).toBeVisible();
  await expect(page.getByText('PR #7: ' + integratedPR.title, { exact: true })).toBeVisible();
  await expect(page.getByText(/PR desactualizadas/)).toHaveCount(0);
  await expect(detail).toContainText('Selecciona un commit');
});

for (const [head, expected] of [['ccccccc', 1], ['outside', 0], ['bbbbbbb', 0], ['ddddddd', 0], [null, 0]] as const) {
  test(`enlace visual PR conecta extremos exactos sin inventar nodos: ${head}`, async ({ page }) => {
    await setup(page);
    await page.route('**/api/projects/p1/graph?*', r => r.fulfill({ json: { ...graph, commits: graph.commits.map((c, i) => ({ ...c, pull_requests: i === 1 ? [{ ...integratedPR, head_sha: head }] : [] })) } }));
    await page.setViewportSize({ width: 375, height: 850 });
    await page.goto('/');
    await openFirstProject(page);
    const svg = page.getByRole('img', { name: 'Grafo de commits' });
    await expect(svg.locator('circle[data-commit]')).toHaveCount(4);
    await expect(svg.locator('path[data-parent]')).toHaveCount(5);
    const link = svg.locator('path[data-pr-number="7"]');
    await expect(link).toHaveCount(expected);
    if (expected) {
      await expect(link).toHaveAttribute('data-pr-head', head!);
      await expect(link).toHaveAttribute('data-pr-merge', 'bbbbbbb');
      expect(await link.evaluate(el => {
        const path = el as SVGPathElement;
        const svg = path.ownerSVGElement!;
        const head = svg.querySelector<SVGCircleElement>(`[data-commit="${path.dataset.prHead}"]`)!;
        const merge = svg.querySelector<SVGCircleElement>(`[data-commit="${path.dataset.prMerge}"]`)!;
        const a = path.getPointAtLength(0), b = path.getPointAtLength(path.getTotalLength());
        const midY = (head.cy.baseVal.value + merge.cy.baseVal.value) / 2;
        const expectedD = `M ${head.cx.baseVal.value} ${head.cy.baseVal.value} C ${head.cx.baseVal.value} ${midY}, ${merge.cx.baseVal.value} ${midY}, ${merge.cx.baseVal.value} ${merge.cy.baseVal.value}`;
        return path.getAttribute('d') === expectedD && Math.abs(a.x - head.cx.baseVal.value) < .1 && Math.abs(a.y - head.cy.baseVal.value) < .1 && Math.abs(b.x - merge.cx.baseVal.value) < .1 && Math.abs(b.y - merge.cy.baseVal.value) < .1 && getComputedStyle(path).strokeDasharray !== 'none';
      })).toBe(true);
      await expect(page.getByText('Línea discontinua: integración de PR.')).toBeVisible();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

for (const suffix of ['', '.git']) {
  test(`enlace GitHub del commit seleccionado con URL ${suffix || 'sin sufijo'}`, async ({ page }) => {
    await setup(page);
    await page.route('**/api/projects', r => r.fulfill({ json: [{ ...project, repo_url: project.repo_url + suffix }] }));
    for (const [short, full] of [['aaaaaaa', 'a'.repeat(40)], ['ccccccc', 'c'.repeat(40)]]) {
      await page.route(`**/api/projects/p1/commits/${short}`, r => r.fulfill({ json: { ...graph.commits[0], sha: full, files: [], files_truncated: false } }));
    }
    await page.goto('/');
    await openFirstProject(page);
    const detail = page.getByRole('region', { name: 'Detalle del commit' });
    await expect(detail.getByRole('link', { name: 'Ver commit en GitHub' })).toHaveCount(0);
    for (const [short, full] of [['aaaaaaa', 'a'.repeat(40)], ['ccccccc', 'c'.repeat(40)]]) {
      await page.getByRole('button', { name: new RegExp(short) }).click();
      const link = detail.getByRole('link', { name: 'Ver commit en GitHub' });
      await expect(link).toHaveAttribute('href', `https://github.com/equipo/repo/commit/${full}`);
      await expect(link).toHaveAttribute('target', '_blank');
      await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    }
  });
}

for (const width of [1440, 900, 375]) {
  test(`detalle acompaña al historial con contenido largo a ${width}px`, async ({ page }) => {
    await setup(page);
    const commits = Array.from({ length: 35 }, (_, i) => commit((i + 1).toString(16).padStart(40, '0'), [], `Commit ${i}`));
    await page.route('**/api/projects/p1/graph?*', r => r.fulfill({ json: { ...graph, commits, tags: [], truncated: false } }));
    await page.route('**/api/projects/p1/commits/*', r => r.fulfill({ json: {
      ...commits[0], sha: r.request().url().split('/').pop(), message: 'Mensaje extenso\n' + 'Texto del commit\n'.repeat(120),
      files: Array.from({ length: 120 }, (_, i) => ({ path: `src/archivo-${i}.ts`, status: 'modified', additions: 1, deletions: 0 })), files_truncated: false,
    } }));
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/');
    await openFirstProject(page);
    await page.locator('.commit-button').first().click();
    const detail = page.getByRole('region', { name: 'Detalle del commit' });
    await expect(detail).toContainText('Mensaje extenso');
    if (width > 900) {
      await page.evaluate(() => {
        const workspace = document.querySelector('.workspace-columns')!;
        window.scrollTo(0, workspace.getBoundingClientRect().top + scrollY + 700);
      });
      await expect.poll(() => detail.evaluate(el => Math.round(el.getBoundingClientRect().top))).toBe(16);
      const state = await detail.evaluate(el => ({ height: el.getBoundingClientRect().height, scrollable: el.scrollHeight > el.clientHeight, position: getComputedStyle(el).position }));
      expect(state.position).toBe('sticky');
      expect(state.height).toBeLessThanOrEqual(768);
      expect(state.scrollable).toBe(true);
      await expect(detail).toHaveAttribute('tabindex', '0');
      const outerY = await page.evaluate(() => scrollY);
      await detail.evaluate(el => { el.scrollTop = 500; });
      expect(await detail.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
      expect(await page.evaluate(() => scrollY)).toBe(outerY);
      await page.locator('.commit-button').nth(10).click();
      await expect(detail.locator('.full-sha')).toHaveText(commits[10].sha);
      await expect.poll(() => detail.evaluate(el => el.scrollTop)).toBe(0);
    } else {
      const state = await detail.evaluate(el => ({ position: getComputedStyle(el).position, maxHeight: getComputedStyle(el).maxHeight, overflowY: getComputedStyle(el).overflowY }));
      expect(state).toEqual({ position: 'static', maxHeight: 'none', overflowY: 'visible' });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
  });
}

async function setup(page: Page) {
  await page.route('**/api/session', r => r.fulfill({ json: { authenticated: true, auth_required: false } }));
  await page.route('**/api/projects', r => r.fulfill({ json: [project] }));
  await page.route('**/api/projects/p1/graph?*', r => r.fulfill({ json: new URL(r.request().url()).searchParams.get('branch') === 'feature' ? { ...graph, commits: [graph.commits[2], graph.commits[3]] } : graph }));
}

test('dibuja padres de merge en carriles distintos, etiquetas y límite sin inventar commits', async ({ page }) => {
  await setup(page);
  await page.goto('/');
  await openFirstProject(page);
  const svg = page.getByRole('img', { name: 'Grafo de commits' });
  await expect(svg).toBeVisible();
  await expect(svg.locator('[data-commit]')).toHaveCount(4);
  await expect(svg.locator('[data-child="aaaaaaa"][data-parent]')).toHaveCount(2);
  await expect(svg.locator('[data-child="ccccccc"][data-parent="ddddddd"]')).toHaveCount(1);
  const geometry = await svg.evaluate(svg => [...svg.querySelectorAll<SVGPathElement>('path[data-outside="false"]')].map(edge => {
    const child = svg.querySelector<SVGCircleElement>(`circle[data-commit="${edge.dataset.child}"]`)!;
    const parent = svg.querySelector<SVGCircleElement>(`circle[data-commit="${edge.dataset.parent}"]`)!;
    const start = edge.getPointAtLength(0), end = edge.getPointAtLength(edge.getTotalLength());
    return Math.abs(start.x - child.cx.baseVal.value) < .1 && Math.abs(start.y - child.cy.baseVal.value) < .1 && Math.abs(end.x - parent.cx.baseVal.value) < .1 && Math.abs(end.y - parent.cy.baseVal.value) < .1;
  }));
  expect(geometry.every(Boolean)).toBe(true);
  const b = await svg.locator('[data-commit="bbbbbbb"]').getAttribute('cx');
  const c = await svg.locator('[data-commit="ccccccc"]').getAttribute('cx');
  expect(b).not.toBe(c);
  await expect(svg.locator('[data-parent="eeeeeee"]')).toHaveAttribute('data-outside', 'true');
  await expect(page.getByText('Etiqueta: v1.0', { exact: true })).toBeVisible();
  await expect(page.getByText('Rama: main', { exact: true })).toBeVisible();
  await expect(page.getByText(/padres fuera de la ventana/i)).toBeVisible();
});

test('cambia rama y muestra detalle accesible de commit con archivos y valores desconocidos', async ({ page }) => {
  await setup(page);
  await page.route('**/api/projects/p1/commits/ccccccc', r => r.fulfill({ json: { ...graph.commits[2], message: 'Cambio lateral\n\nExplicación completa', files: [{ path: 'src/app.ts', status: 'modified', additions: 12, deletions: 3 }, { path: 'image.png', status: 'added', additions: null, deletions: null }], files_truncated: true } }));
  await page.goto('/');
  await openFirstProject(page);
  await page.getByRole('button', { name: 'Rama', exact: true }).click();
  await page.getByRole('checkbox', { name: 'feature', exact: true }).check();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: /aaaaaaa/ })).toHaveCount(0);
  await page.getByRole('button', { name: /ccccccc/ }).click();
  const detail = page.getByRole('region', { name: 'Detalle del commit' });
  await expect(detail).toContainText('Explicación completa');
  await expect(detail).toContainText('ana@example.test');
  await expect(detail).toContainText('src/app.ts');
  await expect(detail).toContainText('+12');
  await expect(detail).toContainText('−3');
  await expect(detail).toContainText('Sin estadísticas');
  await expect(detail).toContainText('Lista de archivos truncada');
});

for (const width of [320, 375, 768, 1440]) {
  test(`historial accesible y sin desbordamiento a ${width}px en ambos temas`, async ({ page }) => {
    await setup(page);
    await page.setViewportSize({ width, height: 850 });
    await page.goto('/');
  await openFirstProject(page);
    await expect(page.getByRole('img', { name: 'Grafo de commits' })).toBeVisible();
    for (const theme of ['oscuro', 'claro']) {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const edge = page.locator('.graph-edge').first();
      expect(await edge.evaluate(el => getComputedStyle(el).fill)).toBe('none');
      await page.getByRole('button', { name: `Activar tema ${theme}` }).click();
    }
    await page.getByRole('button', { name: /aaaaaaa/ }).focus();
    await expect(page.getByRole('button', { name: /aaaaaaa/ })).toBeFocused();
  });
}

test('el selector cambia proyecto y limpia la rama anterior', async ({ page }) => {
  await setup(page);
  await page.route('**/api/projects', r => r.fulfill({ json: [project, { ...project, id: 'p2', name: 'otro/repo' }] }));
  await page.route('**/api/projects/p2/graph?*', route => {
    expect(new URL(route.request().url()).searchParams.has('branch')).toBe(false);
    return route.fulfill({ json: { ...graph, commits: [commit('fffffff', [], 'Otro proyecto')], branches: ['develop'] } });
  });
  await page.goto('/');
  await openFirstProject(page);
  await page.getByRole('button', { name: 'Rama', exact: true }).click();
  await page.getByRole('checkbox', { name: 'feature', exact: true }).check();
  await page.keyboard.press('Escape');
  await switchProject(page, 'otro/repo');
  await expect(page.getByRole('button', { name: /fffffff/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /ccccccc/ })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Detalle del commit' })).toContainText('Selecciona un commit');
});

test('selecciona IDs numéricos SQLite y distingue tags', async ({ page }) => {
  await setup(page);
  await page.route('**/api/projects', r => r.fulfill({ json: [{ ...project, id: 1 }, { ...project, id: 2, name: 'segundo' }] }));
  for (const id of [1, 2]) {
    await page.route(`**/api/projects/${id}/graph?*`, r => r.fulfill({ json: { ...graph, tags: [{ name: 'v1.0', sha: id === 1 ? '1111111' : '2222222' }], commits: [commit(id === 1 ? '1111111' : '2222222', [], `Proyecto ${id}`, ['main', 'tag: v1.0'])] } }));
  }
  await page.goto('/');
  await openFirstProject(page);
  await switchProject(page, 'segundo');
  await expect(page.getByRole('button', { name: /2222222/ })).toBeVisible();
  await expect(page.getByText('Rama: tag: v1.0', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Etiqueta: v1.0', { exact: true })).toBeVisible();
});

test('se recupera de errores de grafo y detalle sin ocultarlos como vacíos', async ({ page }) => {
  await setup(page);
  let graphs = 0, details = 0;
  await page.route('**/api/projects/p1/graph?*', r => r.fulfill(++graphs === 1 ? { status: 503, json: { detail: 'Grafo temporalmente no disponible' } } : { json: graph }));
  await page.route('**/api/projects/p1/commits/aaaaaaa', r => r.fulfill(++details === 1 ? { status: 503, json: { detail: 'Detalle temporalmente no disponible' } } : { json: { ...graph.commits[0], files: [], files_truncated: false } }));
  await page.goto('/');
  await openFirstProject(page);
  await expect(page.getByRole('alert')).toContainText('Grafo temporalmente no disponible');
  await page.getByRole('button', { name: 'Reintentar grafo' }).click();
  await page.getByRole('button', { name: /aaaaaaa/ }).click();
  await expect(page.getByRole('alert')).toContainText('Detalle temporalmente no disponible');
  await page.getByRole('button', { name: 'Reintentar detalle' }).click();
  await expect(page.getByRole('region', { name: 'Detalle del commit' })).toContainText('Sin archivos modificados.');
});
