import { useEffect, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { request } from './projects';

export type Note = { id: number; project_id: number; title: string; content: string; created_at: string; updated_at: string; link_type: 'commit' | 'branch' | 'milestone' | 'goal' | null; link_target: string | null };
type Fields = Pick<Note, 'title' | 'content' | 'link_type' | 'link_target'>;
export type NoteContext = { link_type: 'commit' | 'goal' | 'milestone'; link_target: string };
type Milestone = { id: number; version: string };
const empty: Fields = { title: '', content: '', link_type: null, link_target: null };
const linkNames = { commit: 'Commit', branch: 'Rama', milestone: 'Hito', goal: 'Objetivo' };
const date = (value: string) => new Date(value).toLocaleString('es');
export function Preview({ content }: { content: string }) {
  return <div className="note-markdown"><Markdown skipHtml remarkPlugins={[remarkGfm]} components={{ table: ({ children }) => <div className="markdown-table" role="region" aria-label="Tabla Markdown" tabIndex={0}><table>{children}</table></div>, img: ({ alt }) => <span className="notice">[Imagen bloqueada{alt ? `: ${alt}` : ''}]</span>, a: ({ href, children }) => href ? <a href={href} rel="noreferrer noopener">{children}</a> : <span>{children}</span> }}>{content}</Markdown></div>;
}

export function NoteContent({ content }: { content: string }) {
  return content.trim() ? <details className="note-content" open><summary>Contenido de la nota</summary><Preview content={content} /></details> : null;
}

export function Notes({ projectId, initialContext, hasRepository = true }: { projectId: string | number; initialContext?: NoteContext; hasRepository?: boolean }) {
  const base = `projects/${encodeURIComponent(projectId)}/notes`;
  const [notes, setNotes] = useState<Note[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [editing, setEditing] = useState<Note | 'new' | null>(initialContext ? 'new' : null);
  const [fields, setFields] = useState<Fields>(() => ({ ...empty, ...(initialContext ? { link_type: initialContext.link_type, link_target: initialContext.link_target } : {}) }));
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [milestones, setMilestones] = useState<Milestone[]>([]);
  const [milestoneLoading, setMilestoneLoading] = useState(false);
  const [milestoneError, setMilestoneError] = useState('');
  const [milestoneRetry, setMilestoneRetry] = useState(0);
  const [goals, setGoals] = useState<{ id: number; title: string }[]>([]);
  const [goalError, setGoalError] = useState('');
  const [goalRetry, setGoalRetry] = useState(0);
  useEffect(() => {
    if (!editing || fields.link_type !== 'goal') return;
    const abort = new AbortController();
    setGoalError('');
    void request<{ id: number; title: string }[]>(`projects/${encodeURIComponent(projectId)}/goals`, { signal: abort.signal })
      .then(next => { if (!abort.signal.aborted) setGoals(next); })
      .catch(e => { if (!abort.signal.aborted) setGoalError(e.message); });
    return () => abort.abort();
  }, [projectId, editing, fields.link_type, goalRetry]);
  useEffect(() => {
    const abort = new AbortController();
    setLoading(true); setError('');
    void request<Note[]>(base, { signal: abort.signal }).then(next => { if (!abort.signal.aborted) setNotes(next); }).catch(e => { if (!abort.signal.aborted) setError(e.message); }).finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [base, retry]);
  useEffect(() => {
    if (!editing || fields.link_type !== 'milestone') return;
    const abort = new AbortController();
    setMilestoneLoading(true); setMilestoneError('');
    void request<Milestone[]>(`projects/${encodeURIComponent(projectId)}/milestones`, { signal: abort.signal }).then(next => { if (!abort.signal.aborted) setMilestones(next); }).catch(e => { if (!abort.signal.aborted) setMilestoneError(e.message); }).finally(() => { if (!abort.signal.aborted) setMilestoneLoading(false); });
    return () => abort.abort();
  }, [projectId, editing, fields.link_type, milestoneRetry]);
  function edit(note: Note | 'new') {
    setEditing(note); setActionError('');
    setFields(note === 'new' ? { ...empty } : { title: note.title, content: note.content, link_type: note.link_type, link_target: note.link_target });
  }
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!editing || busy) return;
    const next: Fields = { ...fields, title: fields.title.trim(), link_target: fields.link_type ? fields.link_target : null };
    if (!next.title || next.title.length > 200 || next.content.length > 100000) { setActionError('El título es obligatorio (máximo 200 caracteres) y el contenido admite hasta 100000 caracteres.'); return; }
    if (next.link_type && !next.link_target?.trim()) { setActionError('Indica el destino del enlace.'); return; }
    if (next.link_type === 'commit' && !/^[a-fA-F0-9]{40}$/.test(next.link_target!)) { setActionError('Introduce el SHA completo de 40 caracteres hexadecimales.'); return; }
    const body = editing === 'new' ? next : Object.fromEntries(Object.entries(next).filter(([key, value]) => value !== editing[key as keyof Fields]));
    setBusy(true); setActionError('');
    try {
      const saved = await request<Note>(editing === 'new' ? base : `${base}/${editing.id}`, { method: editing === 'new' ? 'POST' : 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      setNotes(previous => editing === 'new' ? [saved, ...previous] : previous.map(n => n.id === saved.id ? saved : n));
      setEditing(null);
    } catch (e) { setActionError((e as Error).message); }
    finally { setBusy(false); }
  }
  async function remove(note: Note) {
    if (!window.confirm(`¿Eliminar la nota «${note.title}»?`)) return;
    setBusy(true); setActionError('');
    try { await request(`${base}/${note.id}`, { method: 'DELETE' }); setNotes(previous => previous.filter(n => n.id !== note.id)); if (editing !== 'new' && editing?.id === note.id) setEditing(null); }
    catch (e) { setActionError((e as Error).message); }
    finally { setBusy(false); }
  }
  if (loading) return <p role="status">Cargando notas…</p>;
  if (error) return <div role="alert"><p>{error}</p><button onClick={() => setRetry(r => r + 1)}>Reintentar notas</button></div>;
  return <section className="notes" aria-label="Notas del proyecto" aria-busy={busy}>
    <div className="planning-actions"><h3>Notas</h3><button disabled={busy} onClick={() => edit('new')}>Nueva nota</button></div>
    {actionError && <p className="error-message" role="alert">{actionError} Puedes volver a intentarlo.</p>}
    {busy && <p role="status">Guardando notas…</p>}
    {editing && <form className="planning-form note-form" aria-label="Formulario de nota" onSubmit={event => void save(event)}>
      <fieldset disabled={busy}>
        <label>Título<input autoFocus required maxLength={200} value={fields.title} onChange={e => setFields({ ...fields, title: e.target.value })} /></label>
        <label>Contenido Markdown<textarea maxLength={100000} value={fields.content} onChange={e => setFields({ ...fields, content: e.target.value })} /></label>
        <label>Tipo de enlace<select value={fields.link_type || ''} onChange={e => setFields({ ...fields, link_type: (e.target.value || null) as Note['link_type'], link_target: null })}><option value="">Sin enlace</option>{hasRepository && <><option value="commit">Commit</option><option value="branch">Rama</option></>}<option value="milestone">Hito</option><option value="goal">Objetivo</option></select></label>
        {fields.link_type === 'commit' && <label>SHA completo<input required value={fields.link_target || ''} onChange={e => setFields({ ...fields, link_target: e.target.value })} placeholder="40 caracteres hexadecimales" /></label>}
        {fields.link_type === 'branch' && <label>Rama existente<input required value={fields.link_target || ''} onChange={e => setFields({ ...fields, link_target: e.target.value })} /></label>}
        {fields.link_type === 'milestone' && <>
          {milestoneLoading && <p role="status">Cargando hitos…</p>}
          {milestoneError && <div role="alert"><p>{milestoneError}</p><button type="button" onClick={() => setMilestoneRetry(r => r + 1)}>Reintentar hitos</button></div>}
          <label>Hito<select aria-label="Hito" required value={fields.link_target || ''} onChange={e => setFields({ ...fields, link_target: e.target.value || null })}><option value="">Selecciona un hito</option>{fields.link_target && !milestones.some(m => String(m.id) === fields.link_target) && <option value={fields.link_target}>{fields.link_target} (referencia conservada)</option>}{milestones.map(m => <option key={m.id} value={String(m.id)}>{m.version}</option>)}</select></label>
        </>}
        {fields.link_type === 'goal' && <>
          {goalError && <div role="alert"><p>{goalError}</p><button type="button" onClick={() => setGoalRetry(r => r + 1)}>Reintentar objetivos</button></div>}
          <label>Objetivo<select aria-label="Objetivo" required value={fields.link_target || ''} onChange={e => setFields({ ...fields, link_target: e.target.value || null })}><option value="">Selecciona un objetivo</option>{fields.link_target && !goals.some(g => String(g.id) === fields.link_target) && <option value={fields.link_target}>{fields.link_target} (referencia conservada)</option>}{goals.map(g => <option key={g.id} value={String(g.id)}>{g.title}</option>)}</select></label>
        </>}
        <div className="planning-actions"><button type="submit">Guardar nota</button><button type="button" onClick={() => setEditing(null)}>Cancelar</button></div>
      </fieldset>
      <section aria-label="Vista previa"><h4>Vista previa</h4><Preview content={fields.content} /></section>
    </form>}
    {!notes.length ? <p>Todavía no hay notas.</p> : <div className="goal-list">{notes.map(note => <article className="planning-card note-card" key={note.id}>
      <h4>{note.title}</h4>
      <p className="notice">Creada: <time dateTime={note.created_at}>{date(note.created_at)}</time> · Editada: <time dateTime={note.updated_at}>{date(note.updated_at)}</time></p>
      {note.link_type && <p>{linkNames[note.link_type]}: <span>{note.link_target}</span></p>}
      <NoteContent content={note.content} />
      <div className="planning-actions"><button disabled={busy} onClick={() => edit(note)}>Editar nota</button><button disabled={busy} onClick={() => void remove(note)}>Eliminar nota</button></div>
    </article>)}</div>}
  </section>;
}
