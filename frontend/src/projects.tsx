import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Planning } from './planning';
import { Handoffs } from './handoffs';
import { Notes, type NoteContext } from './notes';
import { GitHubBrowser } from './github-browser';
import { ProjectCatalog } from './project-catalog';
import { BranchPicker } from './branch-picker';
import { ProjectDocument } from './project-document';
import { ProjectEditor } from './project-editor';
import { projectPath } from './project-route';

export type Project = { description?: string; created_at?: string; repo_created_at?: string | null; last_commit_at?: string | null; id: string | number; name: string; repo_url: string | null; default_branch: string | null; last_synced_at: string | null; sync_status: 'not_configured' | 'pending' | 'syncing' | 'ready' | 'error'; sync_error: string | null };
type ProjectTab = 'history' | 'goals' | 'milestones' | 'notes' | 'document' | 'handoffs';
type AccountPreview = { confirmation_id: string; account: string; total: number; to_add: number; already_added: number; private_count: number; repositories: { url: string; full_name: string; private: boolean; added: boolean }[] };
type AccountImport = { created: number; skipped: number; projects: Project[] };
type PullRequest = { number: number; title: string; url: string; head_ref: string; base_ref: string; head_sha?: string | null; merged_at: string };
type PullRequestCache = { updated_at: string | null; stale: boolean; error: string | null };
type Commit = { sha: string; parents: string[]; author: string; email: string; date: string; message: string; refs: string[]; pull_requests?: PullRequest[] };
type Graph = { commits: Commit[]; branches: string[]; tags: { name: string; sha: string }[]; truncated: boolean; pull_request_cache?: PullRequestCache };
type Detail = Omit<Commit, 'refs'> & { files: { path: string; status: string; additions: number | null; deletions: number | null }[]; files_truncated: boolean };
export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api/${path}`, { ...options, credentials: 'same-origin' });
  if (!response.ok) {
    let message = 'No se ha podido conectar con el servidor.';
    try {
      const body = await response.json();
      if (typeof body.detail === 'string') message = body.detail;
      else if (Array.isArray(body.detail)) {
        const details = body.detail.map((item: unknown) => typeof item === 'string' ? item : item && typeof item === 'object' && 'msg' in item && typeof item.msg === 'string' ? item.msg : '').filter(Boolean);
        if (details.length) message = details.join(' · ');
      }
    } catch { /* No todas las respuestas de error son JSON. */ }
    throw new ApiError(response.status, message);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}
const segment = encodeURIComponent;
const date = (value: string) => { const parsed = new Date(value); return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString('es'); };

// Cada padre ocupa un carril pendiente hasta encontrar su commit. Los carriles
// se liberan solo al consumir el nodo: las aristas nunca dependen de la fila vecina.
function layout(commits: Commit[]) {
  const lanes: (string | null)[] = [];
  return commits.map(commit => {
    let lane = lanes.indexOf(commit.sha);
    if (lane < 0) { lane = lanes.indexOf(null); if (lane < 0) lane = lanes.length; }
    lanes[lane] = null;
    commit.parents.forEach((parent, index) => {
      if (lanes.includes(parent)) return;
      let slot = index === 0 && lanes[lane] === null ? lane : lanes.indexOf(null);
      if (slot < 0) slot = lanes.length;
      lanes[slot] = parent;
    });
    return { commit, lane };
  });
}

function CommitGraph({ graph, selected, onSelect }: { graph: Graph; selected: string; onSelect: (sha: string) => void }) {
  const nodes = layout(graph.commits);
  const positions = new Map(nodes.map((node, row) => [node.commit.sha, { x: 22 + node.lane * 22, y: row * 100 + 50 }]));
  const width = Math.max(66, ...nodes.map(n => 44 + n.lane * 22));
  const prLinks = nodes.flatMap(({ commit }) => (commit.pull_requests || []).flatMap(pr => {
    if (!pr.head_sha || pr.head_sha === commit.sha || commit.parents.includes(pr.head_sha)) return [];
    const head = positions.get(pr.head_sha);
    return head ? [{ pr, head, merge: positions.get(commit.sha)!, mergeSha: commit.sha }] : [];
  }));
  const missingPRHead = nodes.some(({ commit }) => commit.pull_requests?.some(pr => pr.head_sha && !positions.has(pr.head_sha)));
  return <>
    {graph.pull_request_cache && <p className="notice" role="status">{graph.pull_request_cache.stale ? (graph.pull_request_cache.error || 'PR desactualizadas; se conserva la última caché disponible.') : 'PR actualizadas'}{graph.pull_request_cache.updated_at && <> · Última consulta correcta: <time dateTime={graph.pull_request_cache.updated_at}>{date(graph.pull_request_cache.updated_at)}</time></>}</p>}
    {graph.truncated && <p className="notice">Historial truncado: puede haber padres fuera de la ventana de 100 commits.</p>}
    {!!prLinks.length && <p className="notice">Línea discontinua: integración de PR.</p>}
    {missingPRHead && <p className="notice">Algunas conexiones de PR no se muestran porque su commit de origen no está en el historial visible.</p>}
    {!nodes.length ? <p role="status">Esta rama no tiene commits disponibles.</p> : <div className="history">
      <svg role="img" aria-label="Grafo de commits" width={width} height={nodes.length * 100} viewBox={`0 0 ${width} ${nodes.length * 100}`}>
        <title>Parentesco Git y conexiones informativas de PR integradas</title>
        {nodes.flatMap(({ commit }) => commit.parents.map(parent => {
          const start = positions.get(commit.sha)!;
          const end = positions.get(parent);
          const y = end?.y ?? nodes.length * 100 - 4;
          const x = end?.x ?? start.x;
          return <path key={`${commit.sha}-${parent}`} data-child={commit.sha} data-parent={parent} data-outside={String(!end)} d={`M ${start.x} ${start.y} C ${start.x} ${(start.y + y) / 2}, ${x} ${(start.y + y) / 2}, ${x} ${y}`} strokeDasharray={end ? undefined : '4 4'} className={`graph-edge lane-${(nodes.find(n => n.commit.sha === parent)?.lane ?? 0) % 5}`}><title>{commit.sha} → {parent}{!end ? ' (fuera de la ventana)' : ''}</title></path>;
        }))}
        {prLinks.map(({ pr, head, merge, mergeSha }) => {
          const midY = (head.y + merge.y) / 2;
          return <path key={`pr-${mergeSha}-${pr.number}`} className="pr-edge" data-pr-number={pr.number} data-pr-head={pr.head_sha} data-pr-merge={mergeSha} d={`M ${head.x} ${head.y} C ${head.x} ${midY}, ${merge.x} ${midY}, ${merge.x} ${merge.y}`}><title>Integración de PR #{pr.number}: {pr.head_ref} → {pr.base_ref} (no es parentesco Git)</title></path>;
        })}
        {nodes.map(({ commit, lane }) => <circle key={commit.sha} data-commit={commit.sha} cx={positions.get(commit.sha)!.x} cy={positions.get(commit.sha)!.y} r={commit.parents.length > 1 ? 7 : 5} className={`graph-node lane-${lane % 5}`} />)}
      </svg>
      <ol className="commit-list">{nodes.map(({ commit }) => <li key={commit.sha}>
        <button className="commit-button" aria-pressed={selected === commit.sha} onClick={() => onSelect(commit.sha)}><span className="commit-title">{commit.message.split('\n')[0]}</span><code>{commit.sha.slice(0, 7)}</code><span className="commit-meta">{commit.author} · <time dateTime={commit.date}>{date(commit.date)}</time></span></button>
        <div className="refs">{(commit.pull_requests || []).map(pr => <span className="ref pull-request" key={pr.number} title={`PR #${pr.number}: ${pr.title}`}>PR #{pr.number}: {pr.title}</span>)}{commit.refs.filter(ref => !ref.startsWith('tag: ')).map(ref => <span className="ref branch" key={ref}>Rama: {ref}</span>)}{graph.tags.filter(tag => tag.sha === commit.sha).map(tag => <span className="ref tag" key={tag.name}>Etiqueta: {tag.name}</span>)}</div>
      </li>)}</ol>
    </div>}
    {!graph.truncated && graph.commits.some(c => c.parents.some(p => !positions.has(p))) && <p className="notice">Hay padres fuera de la ventana del historial.</p>}
  </>;
}

export function Projects({ projects: initialProjects, showTools }: { projects: Project[]; showTools: boolean }) {
  const [projects, setProjects] = useState(initialProjects);
  const [route, setRoute] = useState(() => ({ path: window.location.pathname, search: window.location.search }));
  const { path } = route;
  useEffect(() => {
    const changed = () => { setNoteContext(null); setRoute({ path: window.location.pathname, search: window.location.search }); };
    window.addEventListener('popstate', changed);
    return () => window.removeEventListener('popstate', changed);
  }, []);
  function navigate(next: string, replace = false) {
    const target = new URL(next, window.location.origin);
    const href = target.pathname + target.search + target.hash;
    if (window.location.pathname + window.location.search + window.location.hash !== href) {
      if (replace) window.history.replaceState(null, '', href);
      else window.history.pushState(null, '', href);
    }
    setRoute({ path: target.pathname, search: target.search });
  }
  let routeError = '';
  let name: string | null = null;
  let routeId: string | null = null;
  if (path !== '/') {
    try {
      const canonical = /^\/projects\/([1-9][0-9]*)\/([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(path);
      if (canonical) routeId = canonical[1];
      else {
        const match = /^\/projects\/([^/]+)$/.exec(path);
        if (!match) throw new Error();
        name = decodeURIComponent(match[1]);
        if (!name || /[\u0000-\u001f\u007f]/.test(name)) throw new Error();
      }
    } catch { routeError = 'Nombre de proyecto o URL no válido.'; }
  }
  const matches = routeId !== null ? projects.filter(p => String(p.id) === routeId) : name === null ? [] : projects.filter(p => p.name === name);
  if (!routeError && (name !== null || routeId !== null) && matches.length !== 1) routeError = matches.length > 1 ? 'Nombre de proyecto ambiguo: hay varios proyectos con ese nombre.' : 'No se ha encontrado el proyecto.';
  const project = !routeError && matches.length === 1 ? matches[0] : undefined;
  useEffect(() => {
    document.title = project ? `${project.name} - PV` : 'Project Viewer';
    return () => { document.title = 'Project Viewer'; };
  }, [project?.name]);
  const [branch, setBranch] = useState<string[]>([]);
  const [graph, setGraph] = useState<Graph | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [sha, setSha] = useState('');
  const [detail, setDetail] = useState<Detail | null>(null);
  const [detailError, setDetailError] = useState('');
  const [url, setUrl] = useState('');
  const [ideaName, setIdeaName] = useState('');
  const [ideaDescription, setIdeaDescription] = useState('');
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState(false);
  const [bulkError, setBulkError] = useState('');
  const bulkRequest = useRef(false);
  const [accountPreview, setAccountPreview] = useState<AccountPreview | null>(null);
  const [importResult, setImportResult] = useState<AccountImport | null>(null);
  const importing = useRef(false);
  const [pollRetry, setPollRetry] = useState(0);
  const [branches, setBranches] = useState<string[]>([]);
  const tabParams = new URLSearchParams(route.search);
  const requestedTab = tabParams.get('tab');
  const defaultTab: ProjectTab = project?.repo_url === null ? 'goals' : 'history';
  const tab: ProjectTab = requestedTab && ['history', 'goals', 'milestones', 'notes', 'document', 'handoffs'].includes(requestedTab)
    && !(requestedTab === 'history' && project?.repo_url === null) ? requestedTab as ProjectTab : defaultTab;
  const view = tabParams.get('view') === 'kanban' ? 'kanban' : 'list';
  function setView(next: 'list' | 'kanban') {
    if (next === view) return;
    const params = new URLSearchParams(route.search);
    params.set('tab', 'goals');
    params.set('view', next);
    navigate(`${path}?${params.toString()}${window.location.hash}`);
  }
  const milestoneFilter = tabParams.get('milestone') ?? '';
  function setMilestoneFilter(next: string) {
    const params = new URLSearchParams(route.search);
    params.set('tab', 'goals');
    if (next) params.set('milestone', next); else params.delete('milestone');
    navigate(`${path}?${params.toString()}${window.location.hash}`);
  }
  function setTab(next: ProjectTab) {
    const params = new URLSearchParams(route.search);
    params.set('tab', next);
    navigate(`${path}?${params.toString()}${window.location.hash}`);
  }
  useEffect(() => {
    const params = new URLSearchParams(route.search);
    if (!project) return;
    // Normalize the project path and both controls together to avoid stale URL overwrites.
    let changed = false;
    if (params.has('tab') && (params.get('tab') !== tab || params.getAll('tab').length !== 1)) {
      params.set('tab', tab); changed = true;
    }
    if (params.has('view') && (params.get('view') !== view || params.getAll('view').length !== 1)) {
      params.set('view', view); changed = true;
    }
    const canonicalPath = projectPath(project);
    if (changed || canonicalPath !== path) {
      const search = params.toString();
      navigate(`${canonicalPath}${search ? `?${search}` : ''}${window.location.hash}`, true);
    }
  }, [path, route.search, project?.id, project?.name, tab, view]);
  const [noteContext, setNoteContext] = useState<(NoteContext & { projectId: string | number }) | null>(null);
  useLayoutEffect(() => {
    setNoteContext(null); setBranch(previous => previous.length ? [] : previous); setBranches([]); setGraph(null);
    setSha(''); setDetail(null); setError(''); setDetailError('');
  }, [project?.id, project?.repo_url]);
  function addContextNote(context: NoteContext) {
    if (!project) return;
    setNoteContext({ ...context, projectId: project.id });
    setTab('notes');
  }
  useEffect(() => {
    if (showTools) document.getElementById('repo-url')?.focus();
    else setAccountPreview(null);
  }, [showTools]);
  function update(next: Project) {
    setProjects(previous => previous.some(p => p.id === next.id) ? previous.map(p => p.id === next.id ? next : p) : [...previous, next]);
  }
  function added(next: Project) {
    update(next); navigate(projectPath(next)); setActionError('');
  }
  function openProject(next: Project) {
    navigate(projectPath(next));
  }
  useEffect(() => {
    const pending = projects.filter(p => p.sync_status === 'pending' || p.sync_status === 'syncing');
    if (!pending.length) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      void Promise.all(pending.map(p => request<Project>(`projects/${segment(p.id)}`, { signal: abort.signal }))).then(results => {
        if (!abort.signal.aborted) { results.forEach(update); setActionError(''); }
      }).catch(e => { if (!abort.signal.aborted) { setActionError(e.message); setPollRetry(r => r + 1); } });
    }, 2000);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [projects, pollRetry]);
  async function add(event: React.FormEvent) {
    event.preventDefault();
    if (busy || importing.current) return;
    setActionError(''); setAccountPreview(null); setImportResult(null);
    let account = false;
    try {
      const parsed = new URL(url);
      if (!/^https:\/\/github\.com\//i.test(url) || /[?#\\\s]/.test(url) || parsed.protocol !== 'https:' || parsed.hostname !== 'github.com' || parsed.port || parsed.username || parsed.password || !/^\/[A-Za-z0-9-]+(?:\/[A-Za-z0-9_.-]+)?\/?$/.test(parsed.pathname) || parsed.search || parsed.hash) throw new Error();
      account = /^\/[^/]+\/?$/.test(parsed.pathname);
    } catch { setActionError('Introduce una URL https://github.com/propietario o https://github.com/propietario/repositorio válida.'); return; }
    importing.current = true; setBusy(true);
    try {
      if (account) {
        setAccountPreview(await request<AccountPreview>('github/account-preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) }));
        return;
      }
      const next = await request<Project>('projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) });
      added(next); setUrl('');
    } catch (e) { setActionError((e as Error).message); }
    finally { importing.current = false; setBusy(false); }
  }
  async function addIdea(event: React.FormEvent) {
    event.preventDefault();
    if (busy || importing.current) return;
    setBusy(true); setActionError(''); importing.current = true;
    try {
      const next = await request<Project>('projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: ideaName.trim(), description: ideaDescription }) });
      added(next); setIdeaName(''); setIdeaDescription('');
    } catch (e) { setActionError((e as Error).message); }
    finally { setBusy(false); importing.current = false; }
  }
  async function confirmAccount() {
    if (!accountPreview || !accountPreview.to_add || busy || importing.current) return;
    importing.current = true; setBusy(true); setActionError('');
    try {
      const result = await request<AccountImport>('github/account-import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmation_id: accountPreview.confirmation_id }) });
      result.projects.forEach(update);
      if (result.projects[0]) added(result.projects[0]);
      setImportResult(result); setAccountPreview(null); setUrl('');
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setAccountPreview(null);
        setActionError('La confirmación ha caducado o ya no es válida. Debes volver a analizar la cuenta.');
      } else setActionError((e as Error).message);
    }
    finally { importing.current = false; setBusy(false); }
  }
  async function syncAll() {
    if (busy || bulkRequest.current || projects.some(p => p.sync_status === 'pending' || p.sync_status === 'syncing')) return;
    bulkRequest.current = true; setBusy(true); setBulkError('');
    try {
      const results = await request<Project[]>('projects/sync', { method: 'POST' });
      results.forEach(update);
    } catch (e) { setBulkError((e as Error).message); }
    finally { bulkRequest.current = false; setBusy(false); }
  }
  async function sync() {
    if (!project) return;
    setBusy(true); setActionError('');
    try { update(await request<Project>(`projects/${segment(project.id)}/sync`, { method: 'POST' })); }
    catch (e) { setActionError((e as Error).message); }
    finally { setBusy(false); }
  }
  // Downloaded history stays readable while it is being updated, or if the update failed.
  const hasHistory = !!project?.repo_url && (project.sync_status === 'ready' || !!project.last_synced_at);
  useEffect(() => {
    if (!project || !hasHistory) return;
    const abort = new AbortController();
    setGraph(null); setError(''); setSha(''); setDetail(null);
    const graphParams = new URLSearchParams({ limit: '100' });
    branch.forEach(name => graphParams.append('branch', name));
    void request<Graph>(`projects/${segment(project.id)}/graph?${graphParams}`, { signal: abort.signal }).then(next => { setGraph(next); setBranches(next.branches); }).catch(e => {
      if (abort.signal.aborted) return;
      if (e instanceof ApiError && e.status === 409 && !project.last_synced_at) update({ ...project, sync_status: 'syncing' });
      else setError(e.message);
    });
    return () => abort.abort();
  }, [project?.id, project?.repo_url, hasHistory, project?.last_synced_at, branch, retry]);
  useEffect(() => {
    setDetail(null); setDetailError('');
    if (!sha || !project) return;
    const abort = new AbortController();
    void request<Detail>(`projects/${segment(project.id)}/commits/${segment(sha)}`, { signal: abort.signal }).then(setDetail).catch(e => { if (!abort.signal.aborted) setDetailError(e.message); });
    return () => abort.abort();
  }, [project?.id, sha]);
  const active = project?.sync_status === 'pending' || project?.sync_status === 'syncing';
  const primaryBranches: string[] = branches.filter(b => b === 'main' || b === 'master').sort((a, b) => {
    if (a === project?.default_branch) return -1;
    if (b === project?.default_branch) return 1;
    return a.localeCompare(b);
  });
  return <>
    {path === '/' && <div className="page-intro"><p className="eyebrow">TU ESPACIO DE TRABAJO</p><h2>Tus proyectos</h2><p>Una mirada clara a lo que estás construyendo.</p></div>}
    <section id="project-tools" aria-label="Añadir proyectos" hidden={!showTools}>
    <form className="planning-form" aria-label="Proyecto sin repositorio" onSubmit={event => void addIdea(event)}><h3>Empieza con una idea</h3><label>Nombre del proyecto<input required maxLength={200} value={ideaName} onChange={event => setIdeaName(event.target.value)} disabled={busy} /></label><label>Idea y alcance<textarea maxLength={20000} value={ideaDescription} onChange={event => setIdeaDescription(event.target.value)} disabled={busy} /></label><button type="submit" disabled={busy || !ideaName.trim()}>Crear sin repositorio</button></form>
    <form className="add-project" onSubmit={event => void add(event)}><label htmlFor="repo-url">URL de GitHub</label><div><input id="repo-url" type="url" required placeholder="https://github.com/propietario/repositorio" value={url} onChange={event => { setUrl(event.target.value); setAccountPreview(null); setImportResult(null); setActionError(''); }} disabled={busy} /><button type="submit" disabled={busy}>Añadir proyecto</button></div></form>
    {accountPreview && <section className="state-panel" aria-labelledby="account-import-heading">
      <h3 id="account-import-heading">Confirmar importación de cuenta</h3>
      <p>Cuenta: {accountPreview.account}</p>
      <p>Total: {accountPreview.total} · Por añadir: {accountPreview.to_add} · Ya añadidos: {accountPreview.already_added} · Privados: {accountPreview.private_count}</p>
      <p>Solo se incluyen los repositorios visibles para el token configurado en el servidor. Las descargas se pondrán en cola al confirmar.</p>
      <ul>{accountPreview.repositories.map(repo => <li key={repo.url}><span>{repo.full_name}</span> · {repo.private ? 'Privado' : 'Público'}{repo.added ? ' · Ya añadido' : ''}</li>)}</ul>
      <button disabled={busy || accountPreview.to_add === 0} onClick={() => void confirmAccount()}>Confirmar importación</button>
      <button disabled={busy} onClick={() => setAccountPreview(null)}>Cancelar</button>
    </section>}
    {importResult && <p role="status">Importación completada. Creados: {importResult.created} · Omitidos: {importResult.skipped}. Descargas en cola.</p>}
    <GitHubBrowser projects={projects} onAdded={added} />
    </section>
    {actionError && <p className="error-message" role="alert">{actionError}</p>}
    {bulkError && <p className="error-message" role="alert">{bulkError}</p>}
    {routeError && <div role="alert"><p>{routeError}</p><button onClick={() => navigate('/')}>Volver a proyectos</button></div>}
    {!project && projects.length > 0 ? <ProjectCatalog projects={projects} onSelect={openProject} onSync={() => void syncAll()} busy={busy} /> : !project ? <section className="state-panel" aria-labelledby="empty-heading"><span className="empty-icon" aria-hidden="true">▱</span><p className="eyebrow">TODO EMPIEZA AQUÍ</p><h3 id="empty-heading">Todavía no hay proyectos</h3><p>Añade un repositorio de GitHub para explorar su historial.</p></section> : <section className="project-workspace" aria-label="Historial del proyecto">
    <div className="project-toolbar"><button onClick={() => navigate('/')}>Volver a proyectos</button><h3>{project.name}</h3>{project.repo_url && <><BranchPicker key={String(project.id)} branches={[...primaryBranches, ...branches.filter(b => !primaryBranches.includes(b))]} selected={branch} disabled={!hasHistory} onChange={setBranch} /><button disabled={busy || active} onClick={() => void sync()}>Sincronizar</button></>}</div>
    <ProjectEditor key={String(project.id)} project={project} onDeleted={() => {
      setProjects(previous => previous.filter(p => p.id !== project.id));
      // Replace: Back must not return to the deleted project.
      if (window.location.pathname === path) navigate('/', true);
    }} onSaved={next => {
      update(next);
      if (next.name !== project.name && window.location.pathname === path) {
        navigate(`${projectPath(next)}${window.location.search}${window.location.hash}`, true);
      }
    }} />
    {project.repo_url ? <p className="project-url"><a href={project.repo_url} target="_blank" rel="noopener noreferrer">{project.repo_url}</a></p> : <p className="notice">Sin repositorio. Puedes definir la idea, las tareas, los hitos y las notas sin Git.</p>}
    {project.description && <p className="planning-description">{project.description}</p>}
    {project.last_synced_at && <p className="sync-date">Última sincronización: <time dateTime={project.last_synced_at}>{date(project.last_synced_at)}</time></p>}
    <div role="tablist" aria-label="Secciones del proyecto">{([['history', 'Historial'], ['goals', 'Tareas'], ['milestones', 'Hitos'], ['notes', 'Notas'], ['document', 'Resumen'], ['handoffs', 'Relevos']] as const).filter(([value]) => value !== 'history' || project.repo_url !== null).map(([value, label]) => <button key={value} id={`tab-${value}`} role="tab" aria-selected={tab === value} aria-controls="project-panel" onClick={() => { setNoteContext(null); setTab(value); }}>{label}</button>)}</div>
    <div role="tabpanel" id="project-panel" aria-labelledby={`tab-${tab}`}>
    {tab === 'handoffs' ? <Handoffs key={String(project.id)} project={project} /> : tab === 'document' ? <ProjectDocument key={String(project.id)} project={project} /> : tab === 'notes' ? <Notes key={String(project.id)} projectId={project.id} hasRepository={project.repo_url !== null} initialContext={noteContext && String(noteContext.projectId) === String(project.id) ? noteContext : undefined} /> : tab !== 'history' ? <Planning key={String(project.id)} projectId={project.id} repoUrl={project.repo_url} hasRepository={project.repo_url !== null} tab={tab} view={view} setView={setView} milestoneFilter={milestoneFilter} setMilestoneFilter={setMilestoneFilter} onAddNote={addContextNote} /> : active && !hasHistory ? <p role="status">{project.sync_status === 'pending' ? 'Pendiente de sincronización…' : 'Sincronizando…'}</p> : project.sync_status === 'error' && !hasHistory ? <div role="alert"><p>{project.sync_error || 'No se ha podido sincronizar el proyecto.'}</p><button disabled={busy} onClick={() => void sync()}>Reintentar sincronización</button></div> : <>
    {active && <p role="status">{project.sync_status === 'pending' ? 'Pendiente de actualizar.' : 'Actualizando…'} Se muestra el historial ya descargado.</p>}
    {project.sync_status === 'error' && <div role="alert"><p>{project.sync_error || 'No se ha podido sincronizar el proyecto.'} Se muestra el historial descargado antes.</p><button disabled={busy} onClick={() => void sync()}>Reintentar sincronización</button></div>}
    {error ? <div role="alert"><p>{error}</p><button onClick={() => setRetry(r => r + 1)}>Reintentar grafo</button></div> : !graph ? <p role="status">Cargando historial…</p> : <div className="workspace-columns"><section className="graph-panel" aria-label="Historial de commits"><CommitGraph graph={graph} selected={sha} onSelect={setSha} /></section><section key={`${project.id}-${sha}`} className="detail-panel" aria-label="Detalle del commit" aria-live="polite" tabIndex={0}><h3>Detalle del commit</h3>{!sha ? <p>Selecciona un commit para ver sus cambios.</p> : detailError ? <div role="alert"><p>{detailError}</p><button onClick={() => { const old = sha; setSha(''); setTimeout(() => setSha(old), 0); }}>Reintentar detalle</button></div> : !detail ? <p role="status">Cargando detalle…</p> : <><button onClick={() => addContextNote({ link_type: 'commit', link_target: detail.sha })}>Añadir nota</button><code className="full-sha">{detail.sha}</code><p><a href={`${project.repo_url!.replace(/\/$/, '').replace(/\.git$/, '')}/commit/${encodeURIComponent(detail.sha)}`} target="_blank" rel="noopener noreferrer">Ver commit en GitHub</a></p><p>{detail.author} &lt;{detail.email}&gt;</p><time dateTime={detail.date}>{date(detail.date)}</time><pre className="commit-message">{detail.message}</pre>{!!detail.pull_requests?.length && <section aria-label="Pull requests integradas"><h4>PR integrada</h4>{detail.pull_requests.map(pr => <article key={pr.number}><a href={pr.url} target="_blank" rel="noopener noreferrer">PR #{pr.number}: {pr.title}</a><p><code>{pr.head_ref}</code> → <code>{pr.base_ref}</code></p><p>Integrada: <time dateTime={pr.merged_at}>{date(pr.merged_at)}</time></p></article>)}</section>}<h4>Padres</h4>{detail.parents.length ? <ul>{detail.parents.map(parent => <li key={parent}><code>{parent}</code></li>)}</ul> : <p>Commit raíz</p>}<h4>Archivos modificados</h4>{!detail.files.length && <p>Sin archivos modificados.</p>}<ul className="file-list">{detail.files.map(file => <li key={file.path}><span className="file-path">{file.path}</span><span>{file.status}</span><span>{file.additions === null && file.deletions === null ? 'Sin estadísticas' : <><span className="additions">{file.additions === null ? '?' : `+${file.additions}`}</span> / <span className="deletions">{file.deletions === null ? '?' : `−${file.deletions}`}</span></>}</span></li>)}</ul>{detail.files_truncated && <p className="notice">Lista de archivos truncada.</p>}</>}</section></div>}
    </>}
    </div>
  </section>}
  </>;
}
