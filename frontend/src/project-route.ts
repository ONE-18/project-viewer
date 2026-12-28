import type { Project } from './projects';

export function projectPath(project: Pick<Project, 'id' | 'name'>): string {
  // Preserve existing clean name URLs. Two segments cannot collide with legacy names.
  if (!/\s/u.test(project.name)) return `/projects/${encodeURIComponent(project.name)}`;
  const slug = project.name.normalize('NFKD').toLowerCase()
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'proyecto';
  return `/projects/${encodeURIComponent(project.id)}/${slug}`;
}
