import { useEffect, useRef, useState } from 'react';
import { request, type Project } from './projects';
import { Preview, type Note } from './notes';
import './handoffs.css';
import { ProjectContext } from './project-context';

type GoalSnapshot = { id: number; project_id: number; title: string; description: string; status: string };
const textFields = [
  ['scope', 'Objetivo y alcance'], ['state', 'Estado comprobado (declarado)'],
  ['decisions', 'Decisiones y motivos'], ['blockers', 'Bloqueos'], ['pending', 'Pendientes'],
  ['next_step', 'Siguiente paso'], ['tests', 'Pruebas y resultados'],
  ['evidence', 'Evidencias y accesibilidad'], ['unverified', 'No comprobado'],
] as const;
const codeFields = [['repository', 'Repositorio declarado'], ['branch', 'Rama declarada'],
  ['sha', 'SHA completo declarado'], ['environment', 'Equipo y entorno']] as const;
const availability = { unknown: 'Desconocida', not_applicable: 'No aplicable (sin código)',
  uncommitted: 'Cambios sin commit', local_only: 'Commits solo locales', remote: 'Rama en remoto (declarado)' };
type Code = Record<typeof codeFields[number][0], string | null> & { availability: keyof typeof availability };
type Declared = Record<typeof textFields[number][0], string> & { author_declared: string; code: Code };
export type Handoff = { id: number; project_id: number; created_at: string; verification: 'server_record_only';
  declared: Declared; goal_id: number | null; goal_snapshot: GoalSnapshot | null;
  relevant_notes: { note_id: number | null; snapshot: Note }[] };
function empty(): Declared {
  return { author_declared: '', scope: '', next_step: '', state: 'Desconocido', decisions: 'Desconocido',
    blockers: 'Desconocido', pending: 'Desconocido', tests: 'Desconocido', evidence: 'Desconocido',
    unverified: 'Desconocido', code: { repository: null, branch: null, sha: null, environment: null, availability: 'unknown' } };
}
function HandoffRecord({ handoff }: { handoff: Handoff }) {
  const d = handoff.declared;
  return <article className="planning-card handoff-record">
    <h4>Relevo #{handoff.id}</h4>
    <p>Registro del servidor: proyecto #{handoff.project_id} · <time dateTime={handoff.created_at}>{new Date(handoff.created_at).toLocaleString('es')}</time></p>
    <p>Autor declarado: {d.author_declared} — no es identidad autenticada.</p>
    <p className="notice">Solo el registro, la fecha y la pertenencia al guardar son hechos del servidor. Todo el contenido y las pruebas son declaraciones; la aplicación no verifica Git ni ejecuta comandos.</p>
    {textFields.map(([key, label]) => <section key={key}><h5>{label} · declarado</h5><Preview content={d[key]} /></section>)}
    <h5>Código · declarado, sin verificación Git</h5>
    <dl>{codeFields.map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{d.code[key] || (d.code.availability === 'not_applicable' ? 'No aplicable / no indicado' : 'Desconocido')}</dd></div>)}</dl>
    <p>Disponibilidad: {availability[d.code.availability]}</p>
    <p className="notice">El código local no se transfiere con este relevo. Contrasta rama, SHA y cambios locales antes de modificarlo; confirma la accesibilidad de las evidencias en el equipo receptor.</p>
    <section aria-label="Objetivo del relevo"><h5>Objetivo vinculado al guardar</h5>{handoff.goal_snapshot ? <>
      <p>Snapshot de origen: proyecto #{handoff.goal_snapshot.project_id} · objetivo #{handoff.goal_snapshot.id}: {handoff.goal_snapshot.title}</p>
      <p>Vínculo actual: {handoff.goal_id === null ? 'No disponible (eliminado o no importado)' : `#${handoff.goal_id}`} · Estado al guardar: {handoff.goal_snapshot.status}</p>
      <Preview content={handoff.goal_snapshot.description} />
    </> : <p>Sin objetivo vinculado.</p>}</section>
    <section aria-label="Notas referenciadas"><h5>Notas relevantes seleccionadas · snapshots al guardar</h5>{!handoff.relevant_notes.length ? <p>Sin notas referenciadas.</p> : handoff.relevant_notes.map((ref, index) => <details key={index} open><summary>Nota de origen #{ref.snapshot.id}: {ref.snapshot.title}</summary><p>Proyecto de origen #{ref.snapshot.project_id} · Vínculo actual: {ref.note_id === null ? 'No disponible (eliminada o no importada)' : `#${ref.note_id}`}</p><Preview content={ref.snapshot.content} /></details>)}</section>
  </article>;
}

export function Handoffs({ project }: { project: Project }) {
  const base = `projects/${encodeURIComponent(project.id)}/handoffs`;
  const [history, setHistory] = useState<Handoff[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [editing, setEditing] = useState(false);
  const [fields, setFields] = useState<Declared>(empty);
  const [goalId, setGoalId] = useState('');
  const [noteIds, setNoteIds] = useState<number[]>([]);
  const [goals, setGoals] = useState<GoalSnapshot[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [referencesLoading, setReferencesLoading] = useState(false);
  const [referencesError, setReferencesError] = useState('');
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const [saveError, setSaveError] = useState('');
  useEffect(() => {
    const abort = new AbortController();
    setLoading(true); setError('');
    void request<Handoff[]>(base, { signal: abort.signal }).then(rows => { if (!abort.signal.aborted) setHistory(rows); })
      .catch(e => { if (!abort.signal.aborted) setError(e.message); })
      .finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [base, retry]);
  useEffect(() => {
    if (!editing) return;
    const abort = new AbortController();
    setReferencesLoading(true); setReferencesError('');
    void Promise.all([request<GoalSnapshot[]>(`projects/${encodeURIComponent(project.id)}/goals`, { signal: abort.signal }),
      request<Note[]>(`projects/${encodeURIComponent(project.id)}/notes`, { signal: abort.signal })])
      .then(([g, n]) => { if (!abort.signal.aborted) { setGoals(g); setNotes(n); } })
      .catch(e => { if (!abort.signal.aborted) setReferencesError(e.message); })
      .finally(() => { if (!abort.signal.aborted) setReferencesLoading(false); });
    return () => abort.abort();
  }, [project.id, editing]);
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (working.current) return;
    working.current = true; setBusy(true); setSaveError('');
    try {
      const saved = await request<Handoff>(base, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...fields, goal_id: goalId ? Number(goalId) : null, relevant_note_ids: noteIds }) });
      // Read back exactly what was created; refresh uses deterministic server ordering.
      await request<Handoff>(`${base}/${saved.id}`);
      setEditing(false); setRetry(value => value + 1);
    } catch (e) { setSaveError(`${(e as Error).message} Si el resultado es incierto, consulta Actualizar relevos antes de repetir el guardado.`); }
    finally { working.current = false; setBusy(false); }
  }
  return <section className="handoffs" aria-label="Relevos del proyecto">
    <div className="planning-actions"><h3>Relevos</h3><button disabled={busy} onClick={() => { setFields(empty()); setGoalId(''); setNoteIds([]); setSaveError(''); setEditing(true); }}>Nuevo relevo</button><button disabled={busy} onClick={() => setRetry(value => value + 1)}>Actualizar relevos</button></div>
    <ProjectContext key={project.id} project={project} />
    <p>Contexto secuencial, no permisos: guardar no cambia objetivos, no acepta entregas ni autoriza ejecución, push, merge o despliegue. No incluyas secretos ni transcripciones completas.</p>
    {saveError && <p role="alert" className="error-message">{saveError}</p>}
    {editing && <form className="planning-form" aria-label="Formulario de relevo" onSubmit={event => void save(event)}>
      <fieldset disabled={busy}><legend>Contenido declarado por el autor</legend>
        <p>Indica «Desconocido» o «No aplicable» en textos cuando corresponda. Los campos de código vacíos se guardan como desconocidos; para proyectos sin código elige No aplicable. Ninguna declaración implica comprobación del servidor.</p>
        <label>Autor declarado<input required maxLength={200} value={fields.author_declared} onChange={e => setFields({ ...fields, author_declared: e.target.value })} /></label>
        {textFields.map(([key, label]) => <label key={key}>{label}<textarea required maxLength={20000} value={fields[key]} onChange={e => setFields({ ...fields, [key]: e.target.value })} /></label>)}
        {codeFields.map(([key, label]) => <label key={key}>{label}<input maxLength={key === 'sha' ? 40 : key === 'branch' ? 255 : key === 'repository' ? 500 : 2000} pattern={key === 'sha' ? '[0-9a-f]{40}' : undefined} value={fields.code[key] || ''} onChange={e => setFields({ ...fields, code: { ...fields.code, [key]: e.target.value || null } })} /></label>)}
        <label>Disponibilidad del código<select value={fields.code.availability} onChange={e => setFields({ ...fields, code: { ...fields.code, availability: e.target.value as Code['availability'] } })}>{Object.entries(availability).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        {referencesLoading && <p role="status">Cargando referencias…</p>}
        {referencesError && <p role="alert">No se pudieron cargar las referencias: {referencesError}. Cancela y abre de nuevo el formulario para reintentar.</p>}
        <label>Objetivo vinculado<select disabled={referencesLoading || !!referencesError} value={goalId} onChange={e => setGoalId(e.target.value)}><option value="">Sin objetivo</option>{goals.map(goal => <option key={goal.id} value={goal.id}>#{goal.id}: {goal.title}</option>)}</select></label>
        <fieldset disabled={referencesLoading || !!referencesError}><legend>Notas relevantes (selección explícita, máximo 100)</legend>{notes.map(note => <label className="handoff-note-choice" key={note.id}><input type="checkbox" checked={noteIds.includes(note.id)} disabled={!noteIds.includes(note.id) && noteIds.length >= 100} onChange={e => setNoteIds(previous => e.target.checked ? [...previous, note.id] : previous.filter(id => id !== note.id))} />Nota #{note.id}: {note.title}</label>)}{!notes.length && !referencesLoading && <p>Sin notas disponibles.</p>}</fieldset>
        <div className="planning-actions"><button type="submit" disabled={referencesLoading || !!referencesError}>Guardar relevo</button><button type="button" onClick={() => setEditing(false)}>Cancelar</button></div>
      </fieldset>
    </form>}
    {loading ? <p role="status">Cargando relevos…</p> : error ? <p role="alert" className="error-message">{error}</p> : !history.length ? <p>Todavía no hay relevos.</p> : <>
      <section aria-label="Último relevo"><h3>Último relevo</h3><HandoffRecord handoff={history[0]} /></section>
      {history.length > 1 && <details><summary>Historial de relevos</summary><section aria-label="Historial de relevos">{history.slice(1).map(handoff => <HandoffRecord key={handoff.id} handoff={handoff} />)}</section></details>}
    </>}
  </section>;
}
