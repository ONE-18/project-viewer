import { useRef, useState } from 'react';
import { request, type Project } from './projects';

type Draft = { name: string; description: string; originalName: string; originalDescription: string };

export function ProjectEditor({ project, onSaved, onDeleted }: { project: Project; onSaved: (next: Project) => void; onDeleted: () => void }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const working = useRef(false);
  function edit() {
    setError('');
    setDraft({ name: project.name, description: project.description || '', originalName: project.name, originalDescription: project.description || '' });
  }
  async function remove() {
    if (working.current) return;
    const mirror = project.repo_url ? ' El repositorio de GitHub no se modifica.' : '';
    if (!window.confirm(`¿Eliminar el proyecto «${project.name}»? Se borrarán sus tareas, hitos, notas y relevos. No se puede deshacer.${mirror}`)) return;
    working.current = true; setBusy(true); setError('');
    try {
      await request<void>(`projects/${encodeURIComponent(project.id)}`, { method: 'DELETE' });
      onDeleted();
    } catch (e) { setError((e as Error).message); }
    finally { working.current = false; setBusy(false); }
  }
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!draft || working.current) return;
    const changes: { name?: string; description?: string } = {};
    const name = draft.name.trim();
    if (!name) { setError('Indica un nombre de proyecto válido.'); return; }
    if (name !== draft.originalName) changes.name = name;
    if (draft.description !== draft.originalDescription) changes.description = draft.description;
    if (!Object.keys(changes).length) { setDraft(null); return; }
    working.current = true; setBusy(true); setError('');
    try {
      const path = `projects/${encodeURIComponent(project.id)}`;
      await request<Project>(path, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(changes) });
      const verified = await request<Project>(path);
      if (String(verified.id) !== String(project.id)
        || (changes.name !== undefined && verified.name !== changes.name)
        || (changes.description !== undefined && verified.description !== changes.description)) {
        throw new Error('No se pudieron confirmar los cambios. Revisa el proyecto antes de reintentar.');
      }
      onSaved(verified);
      setDraft(null);
    } catch (e) { setError((e as Error).message); }
    finally { working.current = false; setBusy(false); }
  }
  return <div className="project-editor">
    {!draft ? <>
      <div className="planning-actions"><button disabled={busy} onClick={edit}>Editar proyecto</button><button disabled={busy} onClick={() => void remove()}>{busy ? 'Eliminando…' : 'Eliminar proyecto'}</button></div>
      {error && <p className="error-message" role="alert">{error}</p>}
    </> : <form className="planning-form" aria-label="Editar proyecto" onSubmit={event => void save(event)}>
      <h4>Editar proyecto</h4>
      <label>Nombre del proyecto<input autoFocus required maxLength={200} disabled={busy} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
      <p className="notice">Cambiar el nombre actualiza la URL del proyecto. Los enlaces antiguos por nombre pueden dejar de funcionar.</p>
      <label>Descripción del proyecto<textarea maxLength={20000} disabled={busy} value={draft.description} onChange={event => setDraft({ ...draft, description: event.target.value })} /></label>
      {error && <p className="error-message" role="alert">{error}</p>}
      <div className="planning-actions"><button type="submit" disabled={busy || !draft.name.trim()}>{busy ? 'Guardando…' : 'Guardar proyecto'}</button><button type="button" disabled={busy} onClick={() => { setDraft(null); setError(''); }}>Cancelar</button></div>
    </form>}
  </div>;
}
