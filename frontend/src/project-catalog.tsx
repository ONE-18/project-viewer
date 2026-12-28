import { useEffect, useState } from 'react';
import type { Project } from './projects';
import { projectPath } from './project-route';
import './project-catalog.css';

type Preferences = {
  view: 'list' | 'grid';
  query: string;
  account: string;
  status: 'all' | Project['sync_status'];
  sort: 'name_asc' | 'name_desc' | 'created_desc' | 'synced_desc' | 'repo_created_desc' | 'commit_desc';
};
const storageKey = 'project-viewer-catalog';
const defaults: Preferences = { view: 'list', query: '', account: 'all', status: 'all', sort: 'commit_desc' };
const statuses = { not_configured: 'Sin repositorio', pending: 'Pendiente', syncing: 'Sincronizando', ready: 'Sincronizado', error: 'Error' };
function restore(): Preferences {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { ...defaults };
    const saved = value as Record<string, unknown>;
    return {
      view: saved.view === 'grid' ? 'grid' : 'list',
      query: typeof saved.query === 'string' ? saved.query : '',
      account: typeof saved.account === 'string' && saved.account ? saved.account.toLowerCase() : 'all',
      status: ['all', 'not_configured', 'pending', 'syncing', 'ready', 'error'].includes(String(saved.status)) ? saved.status as Preferences['status'] : 'all',
      sort: ['name_asc', 'name_desc', 'created_desc', 'synced_desc', 'repo_created_desc', 'commit_desc'].includes(String(saved.sort)) ? saved.sort as Preferences['sort'] : defaults.sort,
    };
  } catch { return { ...defaults }; }
}
function owner(project: Project): string {
  try { return new URL(project.repo_url || '').pathname.split('/').filter(Boolean)[0] || ''; }
  catch { return ''; }
}
function timestamp(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}
function ProjectDate({ value, label, missing }: { value: string | null | undefined; label: string; missing: string }) {
  return <span>{label}: {timestamp(value) === null ? missing : <time dateTime={value!}>{new Date(value!).toLocaleString('es')}</time>}</span>;
}

export function ProjectCatalog({ projects, onSelect, onSync, busy }: { projects: Project[]; onSelect: (project: Project) => void; onSync: () => void; busy: boolean }) {
  const [preferences, setPreferences] = useState<Preferences>(restore);
  const repositoryCount = projects.filter(project => project.repo_url !== null).length;
  const pendingCount = projects.filter(project => project.sync_status === 'pending' || project.sync_status === 'syncing').length;
  const completedCount = repositoryCount - pendingCount;
  const errorCount = projects.filter(project => project.sync_status === 'error').length;
  const percent = repositoryCount ? Math.floor(completedCount / repositoryCount * 100) : 0;
  const syncing = projects.filter(project => project.sync_status === 'syncing');
  const { view, query, account, status, sort } = preferences;
  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(preferences)); }
    catch { /* El catálogo sigue disponible cuando el navegador bloquea el almacenamiento. */ }
  }, [preferences]);
  function change<K extends keyof Preferences>(key: K, value: Preferences[K]) {
    setPreferences(previous => ({ ...previous, [key]: value }));
  }
  const accounts = new Map<string, string>();
  projects.forEach(project => {
    const name = owner(project);
    if (name && !accounts.has(name.toLowerCase())) accounts.set(name.toLowerCase(), name);
  });
  const queryText = query.trim().toLocaleLowerCase('es');
  const visible = projects.filter(project => {
    const accountName = owner(project).toLowerCase();
    return (account === 'all' || accountName === account) && (status === 'all' || project.sync_status === status)
      && `${project.name} ${accountName} ${project.repo_url}`.toLocaleLowerCase('es').includes(queryText);
  }).sort((a, b) => {
    const nameOrder = a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }) || String(a.id).localeCompare(String(b.id));
    if (sort === 'name_asc') return nameOrder;
    if (sort === 'name_desc') return -nameOrder;
    const dateOf = (project: Project) => timestamp(sort === 'repo_created_desc' ? project.repo_created_at : sort === 'commit_desc' ? project.last_commit_at : sort === 'synced_desc' ? project.last_synced_at : project.created_at);
    const first = dateOf(a), second = dateOf(b);
    if (first === null) return second === null ? nameOrder : 1;
    if (second === null) return -1;
    return second - first || nameOrder;
  });
  return <section className="project-catalog" aria-label="Catálogo de proyectos">
    <div className="catalog-filters">
      <label className="catalog-search">Buscar proyectos<input type="search" value={query} onChange={event => change('query', event.target.value)} placeholder="Nombre o cuenta" /></label>
      <label>Cuenta<select aria-label="Cuenta" value={account} onChange={event => change('account', event.target.value)}>
        <option value="all">Todas las cuentas</option>
        {account !== 'all' && !accounts.has(account) && <option value={account}>{account} (sin proyectos)</option>}
        {[...accounts].sort((a, b) => a[0].localeCompare(b[0], 'es')).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </select></label>
      <label>Estado de sincronización<select value={status} onChange={event => change('status', event.target.value as Preferences['status'])}>
        <option value="all">Todos los estados</option>{Object.entries(statuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>Ordenar por<select value={sort} onChange={event => change('sort', event.target.value as Preferences['sort'])}>
        <option value="name_asc">Nombre: A–Z</option><option value="name_desc">Nombre: Z–A</option><option value="created_desc">Incorporación más reciente</option><option value="synced_desc">Sincronización más reciente</option>
        <option value="repo_created_desc">Creación en GitHub más reciente</option><option value="commit_desc">Último commit más reciente</option>
      </select></label>
    </div>
    <div className="catalog-toolbar">
      <p role="status" aria-label="Resultados del catálogo" aria-live="polite">{visible.length} de {projects.length} proyectos</p>
      <button type="button" disabled={busy || pendingCount > 0 || !repositoryCount} onClick={onSync} title="Sincroniza los proyectos con repositorio, incluidos los ocultos por los filtros">Sincronizar todos</button>
      <button type="button" onClick={() => setPreferences(previous => ({ ...previous, query: '', account: 'all', status: 'all' }))}>Limpiar filtros</button>
      <div role="group" aria-label="Vista del catálogo">
        <button type="button" aria-pressed={view === 'list'} onClick={() => change('view', 'list')}>Lista</button>
        <button type="button" aria-pressed={view === 'grid'} onClick={() => change('view', 'grid')}>Cuadrícula</button>
      </div>
    </div>
    {repositoryCount > 0 && <div className="catalog-sync-progress">
      <p role="status" aria-label="Sincronización global" aria-live="polite">{pendingCount > 0 ? 'Sincronizando' : errorCount ? 'Finalizada con errores' : 'Sincronización completada'}: {completedCount} de {repositoryCount} proyectos finalizados · {percent}% · Correctos: {completedCount - errorCount} · Errores: {errorCount}. {pendingCount > 0 && `${pendingCount} pendientes o sincronizándose.`}</p>
      <progress aria-label="Progreso de sincronización" aria-valuetext={`${completedCount} de ${repositoryCount} proyectos finalizados (${percent}%), ${errorCount} errores`} value={completedCount} max={repositoryCount} />
      {syncing.length > 0 && <p className="catalog-sync-current">En curso: {syncing.map(project => project.name).join(', ')}</p>}
    </div>}
    {!visible.length ? <div className="catalog-empty"><h3>{projects.length ? 'No hay coincidencias' : 'Todavía no hay proyectos'}</h3><p>{projects.length ? 'Prueba otra búsqueda o limpia los filtros.' : 'Añade un repositorio de GitHub para empezar.'}</p></div> : <ul className={`catalog-items catalog-${view}`}>
      {visible.map(project => <li key={project.id}><a href={projectPath(project)} className="catalog-project" aria-label={`Abrir proyecto ${project.name}`} onClick={event => { if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { event.preventDefault(); onSelect(project); } }}>
        <span className="catalog-identity"><span className="catalog-account">{project.repo_url === null ? 'Sin repositorio' : owner(project) || 'Cuenta no disponible'}</span><strong>{project.name}</strong></span>
        <span className={`catalog-status catalog-status-${project.sync_status}`}>{statuses[project.sync_status]}</span>
        <span className="catalog-dates"><ProjectDate label="Creado en GitHub" value={project.repo_created_at} missing="Fecha de creación no disponible" /><ProjectDate label="Último commit" value={project.last_commit_at} missing="Sin commits o pendiente de sincronizar" /><ProjectDate label="Incorporado" value={project.created_at} missing="Fecha no disponible" /><ProjectDate label="Última sincronización" value={project.last_synced_at} missing="Sin fecha de sincronización" /></span>
      </a></li>)}
    </ul>}
  </section>;
}
