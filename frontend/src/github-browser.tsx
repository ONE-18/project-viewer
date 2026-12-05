import { useEffect, useState } from 'react';
import { ApiError, request, type Project } from './projects';

type GitHubRepository = { id: number; full_name: string; description: string | null; private: boolean; archived: boolean; default_branch: string | null; url: string; added: boolean };
type RepositoryPage = { repositories: GitHubRepository[]; page: number; has_more: boolean };

export function GitHubBrowser({ projects, onAdded }: { projects: Project[]; onAdded: (project: Project) => void }) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [privateOnly, setPrivateOnly] = useState(true);
  const [affiliation, setAffiliation] = useState('owner');
  const [name, setName] = useState('');
  const [data, setData] = useState<RepositoryPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [adding, setAdding] = useState<number | null>(null);
  const [added, setAdded] = useState<number[]>([]);
  const [addError, setAddError] = useState('');
  async function add(repo: GitHubRepository) {
    setAdding(repo.id); setAddError('');
    try {
      const next = await request<Project>('projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: repo.url }) });
      setAdded(previous => [...previous, repo.id]);
      onAdded(next);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setAdded(previous => [...previous, repo.id]);
        setAddError(`Este repositorio ya está añadido. ${e.message}`);
      } else setAddError(e instanceof Error ? e.message : 'No se ha podido añadir el repositorio.');
    } finally { setAdding(null); }
  }
  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    setLoading(true); setData(null); setError('');
    void request<RepositoryPage>(`github/repos?${new URLSearchParams({ page: String(page), private_only: String(privateOnly), affiliation })}`, { signal: abort.signal })
      .then(next => { if (!abort.signal.aborted) setData(next); })
      .catch(e => { if (!abort.signal.aborted) setError(e instanceof Error ? e.message : 'No se ha podido conectar con GitHub.'); })
      .finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [open, page, privateOnly, affiliation, retry]);
  const repositories = data?.repositories.filter(repo => repo.full_name.toLocaleLowerCase().includes(name.trim().toLocaleLowerCase())) ?? [];
  return <div className="github-discovery">
    <button aria-expanded={open} aria-controls="github-browser" onClick={() => setOpen(value => !value)}>Explorar mi GitHub</button>
    {open && <section id="github-browser" className="github-browser" aria-label="Repositorios de GitHub">
      <h3>Repositorios de GitHub</h3>
      <p className="notice">Explorar no descarga ni añade repositorios. Elige cuáles añadir.</p>
      <div className="github-filters">
        <label className="github-private"><input type="checkbox" checked={privateOnly} onChange={event => { setPrivateOnly(event.target.checked); setPage(1); }} />Solo privados</label>
        <label>Alcance<select value={affiliation} onChange={event => { setAffiliation(event.target.value); setPage(1); }}><option value="owner">Mis repositorios</option><option value="owner,collaborator,organization_member">Todos los accesibles</option></select></label>
        <label>Filtrar nombre en esta página<input type="search" value={name} onChange={event => setName(event.target.value)} /></label>
      </div>
      {addError && <p role="alert" className="error-message">{addError}</p>}
      {loading ? <p role="status">Cargando repositorios…</p> : error ? <div role="alert" className="error-message"><p>{error}</p><button onClick={() => setRetry(value => value + 1)}>Reintentar</button></div> : data && <>
        {!data.repositories.length ? <p role="status">No hay repositorios para estos filtros.</p> : !repositories.length ? <p role="status">Ningún nombre coincide en esta página.</p> : <ul className="github-repositories">{repositories.map(repo => {
          const isAdded = repo.added || added.includes(repo.id) || projects.some(project => project.repo_url === repo.url);
          return <li key={repo.id}><div><h4>{repo.full_name}</h4>{repo.description && <p>{repo.description}</p>}<p className="notice">{repo.private ? 'Privado' : 'Público'}{repo.archived ? ' · Archivado' : ''}{repo.default_branch ? ` · Rama: ${repo.default_branch}` : ''}</p></div><button disabled={isAdded || adding !== null} onClick={() => void add(repo)}>{isAdded ? 'Ya añadido' : adding === repo.id ? 'Añadiendo…' : 'Añadir'}</button></li>;
        })}</ul>}
        <nav className="github-pagination" aria-label="Páginas de repositorios"><button disabled={page <= 1} onClick={() => setPage(value => value - 1)}>Anterior</button><span>Página {data.page}</span><button disabled={!data.has_more} onClick={() => setPage(value => value + 1)}>Siguiente</button></nav>
      </>}
    </section>}
  </div>;
}
