import { useEffect, useState } from 'react';
import { formatProgress } from './format';
import { GoalCompletionCommit } from './goal-completion-commit';
import { request } from './projects';
import { Preview, type NoteContext } from './notes';

type Id = string | number;
export type Goal = { id: Id; project_id: Id; title: string; description: string; status: 'pending' | 'in_progress' | 'done'; target_date: string | null; milestone_id: Id | null; created_at?: string | null; completion_commit_sha?: string | null };
export type Milestone = { id: Id; project_id: Id; version: string; description: string; target_date: string | null; tag_name: string | null; total_goals: number; completed_goals: number; progress: number };
type OrderMode = 'created_desc' | 'created_asc' | 'title_asc' | 'title_desc' | 'manual';
type GoalOrder = { mode: OrderMode; goal_ids: number[]; revision: number };
const orderLabels: Record<OrderMode, string> = { created_desc: 'Creación: recientes primero', created_asc: 'Creación: antiguos primero', title_asc: 'Alfabético: A–Z', title_desc: 'Alfabético: Z–A', manual: 'Manual' };
type MilestoneOrderMode = 'created_asc' | 'date_asc' | 'date_desc' | 'version_asc' | 'version_desc' | 'manual';
type MilestoneOrder = { mode: MilestoneOrderMode; milestone_ids: number[]; revision: number };
const milestoneOrderLabels: Record<MilestoneOrderMode, string> = { created_asc: 'Creación: antiguos primero', date_asc: 'Fecha objetivo: próximas primero', date_desc: 'Fecha objetivo: lejanas primero', version_asc: 'Versión: ascendente', version_desc: 'Versión: descendente', manual: 'Manual' };
type GoalFields = Omit<Goal, 'id' | 'project_id' | 'created_at'>;
type MilestoneFields = Pick<Milestone, 'version' | 'description' | 'target_date' | 'tag_name'>;
const emptyMilestone: MilestoneFields = { version: '', description: '', target_date: null, tag_name: null };
const statuses = { pending: 'Pendientes', in_progress: 'En curso', done: 'Completados' };
const goalStatusLabels = { pending: 'Pendiente', in_progress: 'En curso', done: 'Completado' };
const emptyGoal: GoalFields = { title: '', description: '', status: 'pending', target_date: null, milestone_id: null, completion_commit_sha: null };
const sameId = (a: Id | null, b: Id | null) => String(a) === String(b);
const json = (method: string, body?: object): RequestInit => ({ method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });

function compareGoals(a: Goal, b: Goal) {
  const priority = { in_progress: 0, pending: 1, done: 2 };
  const status = priority[a.status] - priority[b.status];
  if (status) return status;
  const aTime = Date.parse(a.created_at ?? '');
  const bTime = Date.parse(b.created_at ?? '');
  if (Number.isFinite(aTime) && Number.isFinite(bTime)) return bTime - aTime || Number(b.id) - Number(a.id);
  if (Number.isFinite(aTime) !== Number.isFinite(bTime)) return Number.isFinite(aTime) ? -1 : 1;
  // Las fechas históricas desconocidas no se inventan; el ID conserva el orden de alta.
  return Number(b.id) - Number(a.id);
}

export type GoalsView = 'list' | 'kanban';

export function Planning({ projectId, tab, view, setView, milestoneFilter, setMilestoneFilter, onAddNote, hasRepository = true, repoUrl }: { projectId: Id; tab: 'goals' | 'milestones'; view: GoalsView; setView: (view: GoalsView) => void; milestoneFilter: string; setMilestoneFilter: (milestone: string) => void; onAddNote: (context: NoteContext) => void; hasRepository?: boolean; repoUrl?: string | null }) {
  const [goals, setGoals] = useState<Goal[]>([]);
  const [order, setOrder] = useState<GoalOrder>({ mode: 'created_desc', goal_ids: [], revision: 0 });
  const [milestones, setMilestones] = useState<Milestone[]>([]);
  const [milestoneOrder, setMilestoneOrder] = useState<MilestoneOrder>({ mode: 'created_asc', milestone_ids: [], revision: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [editingGoal, setEditingGoal] = useState<Goal | 'new' | null>(null);
  const [goalFields, setGoalFields] = useState<GoalFields>(emptyGoal);
  const [editingMilestone, setEditingMilestone] = useState<Milestone | 'new' | null>(null);
  const [milestoneFields, setMilestoneFields] = useState<MilestoneFields>(emptyMilestone);
  const [tags, setTags] = useState<{ name: string; sha: string }[]>([]);
  const [tagsLoading, setTagsLoading] = useState(false);
  const [tagsError, setTagsError] = useState('');
  const [tagsRetry, setTagsRetry] = useState(0);
  const base = `projects/${encodeURIComponent(projectId)}`;
  async function refresh(signal?: AbortSignal) {
    const [g, m, o, mo] = await Promise.all([request<Goal[]>(`${base}/goals`, { signal }), request<Milestone[]>(`${base}/milestones`, { signal }), request<GoalOrder>(`${base}/goal-order`, { signal }), request<MilestoneOrder>(`${base}/milestone-order`, { signal })]);
    if (!signal?.aborted) { setGoals(g); setMilestones(m); setOrder(o); setMilestoneOrder(mo); }
  }
  useEffect(() => {
    const abort = new AbortController();
    setLoading(true); setError(''); setActionError('');
    void refresh(abort.signal).catch(e => { if (!abort.signal.aborted) setError(e.message); }).finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [projectId, retry]);
  useEffect(() => { setEditingGoal(null); setEditingMilestone(null); setActionError(''); }, [tab]);
  useEffect(() => {
    if (tab !== 'milestones' || !hasRepository) return;
    const abort = new AbortController();
    setTagsLoading(true); setTagsError('');
    void request<{ name: string; sha: string }[]>(`${base}/tags`, { signal: abort.signal }).then(next => { if (!abort.signal.aborted) setTags(next); }).catch(e => { if (!abort.signal.aborted) setTagsError(e.message); }).finally(() => { if (!abort.signal.aborted) setTagsLoading(false); });
    return () => abort.abort();
  }, [projectId, tab, tagsRetry, hasRepository]);
  function editMilestone(milestone: Milestone | 'new') {
    setEditingMilestone(milestone); setActionError('');
    setMilestoneFields(milestone === 'new' ? { ...emptyMilestone } : { version: milestone.version, description: milestone.description, target_date: milestone.target_date, tag_name: milestone.tag_name });
  }
  function saveMilestone(event: React.FormEvent) {
    event.preventDefault();
    if (!editingMilestone) return;
    const fields = { ...milestoneFields, version: milestoneFields.version.trim() };
    if (!fields.version) { setActionError('La versión es obligatoria.'); return; }
    const body = editingMilestone === 'new' ? fields : Object.fromEntries(Object.entries(fields).filter(([key, value]) => value !== editingMilestone[key as keyof MilestoneFields]));
    void mutate(editingMilestone === 'new' ? 'milestones' : `milestones/${encodeURIComponent(editingMilestone.id)}`, editingMilestone === 'new' ? 'POST' : 'PATCH', body, () => setEditingMilestone(null));
  }
  async function mutate(path: string, method: string, body?: object, onSuccess?: () => void) {
    setBusy(true); setActionError('');
    try { await request(`${base}/${path}`, json(method, body)); await refresh(); onSuccess?.(); }
    catch (e) { setActionError((e as Error).message); }
    finally { setBusy(false); }
  }
  function editGoal(goal: Goal | 'new') {
    setEditingGoal(goal); setActionError(''); setGoalFields(goal === 'new' ? { ...emptyGoal, milestone_id: milestones.find(m => sameId(m.id, filter))?.id ?? null } : { title: goal.title, description: goal.description, status: goal.status, target_date: goal.target_date, milestone_id: goal.milestone_id, completion_commit_sha: goal.completion_commit_sha ?? null });
  }
  function saveGoal(event: React.FormEvent) {
    event.preventDefault();
    if (!editingGoal) return;
    const fields = { ...goalFields, title: goalFields.title.trim() };
    // Hidden draft values must not assign or clear a historical reference.
    if (fields.status !== 'done') fields.completion_commit_sha = editingGoal === 'new' ? null : editingGoal.completion_commit_sha ?? null;
    if (!fields.title) { setActionError('El título es obligatorio.'); return; }
    const body = editingGoal === 'new' ? fields : Object.fromEntries(Object.entries(fields).filter(([key, value]) => key === 'milestone_id' ? !sameId(value as Id | null, editingGoal.milestone_id) : value !== editingGoal[key as keyof GoalFields]));
    void mutate(editingGoal === 'new' ? 'goals' : `goals/${encodeURIComponent(editingGoal.id)}`, editingGoal === 'new' ? 'POST' : 'PATCH', body, () => setEditingGoal(null));
  }
  function moveGoal(goal: Goal, direction: -1 | 1) {
    // The neighbor is the next visible task; the saved order keeps every hidden one.
    const siblings = visibleGoals.filter(g => g.status === goal.status);
    const index = siblings.findIndex(g => sameId(g.id, goal.id));
    const neighbor = siblings[index + direction];
    if (!neighbor) return;
    const ids = orderedGoals.map(g => Number(g.id));
    const a = ids.indexOf(Number(goal.id));
    const b = ids.indexOf(Number(neighbor.id));
    [ids[a], ids[b]] = [ids[b], ids[a]];
    void mutate('goal-order', 'PUT', { mode: 'manual', revision: order.revision, goal_ids: ids });
  }
  function moveMilestone(index: number, direction: -1 | 1) {
    const ids = orderedMilestones.map(m => Number(m.id));
    [ids[index], ids[index + direction]] = [ids[index + direction], ids[index]];
    void mutate('milestone-order', 'PUT', { mode: 'manual', revision: milestoneOrder.revision, milestone_ids: ids });
  }
  function goalCard(goal: Goal) {
    const siblings = visibleGoals.filter(g => g.status === goal.status);
    const index = siblings.findIndex(g => sameId(g.id, goal.id));
    const description = goal.description.trim() ? <details className="goal-description"><summary>Descripción</summary><Preview content={goal.description} /></details> : null;
    return <article className={`planning-card goal-card goal-card-${goal.status}`} key={goal.id}><p className="notice">Tarea #{goal.id}</p><span className="goal-status-badge">{goalStatusLabels[goal.status]}</span><h4>{goal.title}</h4><GoalCompletionCommit sha={goal.completion_commit_sha} repoUrl={repoUrl} />{description}{goal.target_date && <p>Fecha objetivo: <time dateTime={goal.target_date}>{goal.target_date}</time></p>}<p>Hito: {milestones.find(m => sameId(m.id, goal.milestone_id))?.version || 'Sin hito'}</p><label>Estado<select aria-label={`Estado de la tarea`} disabled={busy} value={goal.status} onChange={e => void mutate(`goals/${encodeURIComponent(goal.id)}`, 'PATCH', { status: e.target.value })}>{Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><div className="planning-actions">{order.mode === 'manual' && <><button aria-label={`Subir tarea #${goal.id}`} disabled={busy || index === 0} onClick={() => moveGoal(goal, -1)}>Subir</button><button aria-label={`Bajar tarea #${goal.id}`} disabled={busy || index === siblings.length - 1} onClick={() => moveGoal(goal, 1)}>Bajar</button></>}<button disabled={busy} onClick={() => onAddNote({ link_type: 'goal', link_target: String(goal.id) })}>Añadir nota</button><button disabled={busy} onClick={() => editGoal(goal)}>Editar tarea</button><button disabled={busy} onClick={() => { if (window.confirm(`¿Eliminar la tarea «${goal.title}»?`)) void mutate(`goals/${encodeURIComponent(goal.id)}`, 'DELETE'); }}>Eliminar tarea</button></div></article>;
  }
  if (loading) return <p role="status">Cargando planificación…</p>;
  if (error) return <div role="alert"><p>{error}</p><button onClick={() => setRetry(r => r + 1)}>Reintentar planificación</button></div>;
  const ranks = new Map(order.goal_ids.map((id, i) => [String(id), i]));
  const orderedGoals = [...goals].sort((a, b) => {
    const priority = { in_progress: 0, pending: 1, done: 2 };
    return priority[a.status] - priority[b.status] || (ranks.get(String(a.id)) ?? ranks.size) - (ranks.get(String(b.id)) ?? ranks.size) || compareGoals(a, b);
  });
  const milestoneRanks = new Map((milestoneOrder.milestone_ids ?? []).map((id, i) => [String(id), i]));
  const orderedMilestones = [...milestones].sort((a, b) => (milestoneRanks.get(String(a.id)) ?? milestoneRanks.size) - (milestoneRanks.get(String(b.id)) ?? milestoneRanks.size));
  // A milestone that no longer exists filters nothing.
  const filter = milestoneFilter === 'none' || milestones.some(m => sameId(m.id, milestoneFilter)) ? milestoneFilter : '';
  const visibleGoals = orderedGoals.filter(g => !filter || (filter === 'none' ? g.milestone_id === null : sameId(g.milestone_id, filter)));
  return <section className="planning" aria-label={tab === 'goals' ? 'Tareas del proyecto' : 'Hitos del proyecto'} aria-busy={busy}>
    {actionError && <p className="error-message" role="alert">{actionError} Puedes volver a intentarlo. <button disabled={busy} onClick={() => setRetry(r => r + 1)}>Actualizar planificación</button></p>}
    {busy && <p role="status">Guardando planificación…</p>}
    {tab === 'goals' ? <><div className="planning-actions"><h3>Tareas</h3><button disabled={busy} onClick={() => editGoal('new')}>Nueva tarea</button><div role="group" aria-label="Vista de tareas"><button aria-pressed={view === 'list'} onClick={() => setView('list')}>Lista</button><button aria-pressed={view === 'kanban'} onClick={() => setView('kanban')}>Kanban</button></div></div>
    <div className="planning-order"><div className="planning-order-controls"><label>Filtrar por hito<select aria-label="Filtrar por hito" value={filter} onChange={e => setMilestoneFilter(e.target.value)}><option value="">Todos los hitos</option><option value="none">Sin hito</option>{orderedMilestones.map(m => <option key={m.id} value={m.id}>{m.version}</option>)}</select></label><label>Orden de tareas<select aria-label="Orden de tareas" aria-describedby="goal-order-help" disabled={busy} value={order.mode} onChange={e => void mutate('goal-order', 'PUT', { mode: e.target.value, revision: order.revision })}>{Object.entries(orderLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label></div><p id="goal-order-help" className="notice">{view === 'kanban' ? 'Columnas: Pendientes → En curso → Completados.' : 'Siempre En curso → Pendientes → Completados.'} Elegir un orden automático borra la disposición manual anterior; Manual parte del orden que ves. Se guarda para este proyecto.</p></div>
    {editingGoal && <form className="planning-form" aria-label="Formulario de tarea" onSubmit={saveGoal}><label>Título<input autoFocus required maxLength={200} value={goalFields.title} onChange={e => setGoalFields({ ...goalFields, title: e.target.value })} /></label><label>Descripción<textarea maxLength={20000} value={goalFields.description} onChange={e => setGoalFields({ ...goalFields, description: e.target.value })} /></label><label>Estado<select aria-label="Estado" value={goalFields.status} onChange={e => setGoalFields({ ...goalFields, status: e.target.value as Goal['status'] })}>{Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>{goalFields.status === 'done' && <><label>Commit final (opcional)<input aria-describedby="goal-commit-help" pattern="[0-9a-f]{40}" value={goalFields.completion_commit_sha ?? ''} onChange={e => setGoalFields({ ...goalFields, completion_commit_sha: e.target.value === '' ? null : e.target.value })} /></label><p id="goal-commit-help" className="notice">Referencia declarada; no verificada en Git. SHA completo de 40 caracteres hexadecimales en minúsculas, sin espacios ni URL. No cambia el estado ni acepta la tarea. Vacío elimina la referencia.</p></>}<label>Fecha objetivo<input type="date" value={goalFields.target_date || ''} onChange={e => setGoalFields({ ...goalFields, target_date: e.target.value || null })} /></label><label>Hito<select aria-label="Hito" value={goalFields.milestone_id ?? ''} onChange={e => setGoalFields({ ...goalFields, milestone_id: milestones.find(m => sameId(m.id, e.target.value))?.id ?? null })}><option value="">Sin hito</option>{orderedMilestones.map(m => <option key={m.id} value={m.id}>{m.version}</option>)}</select></label><div className="planning-actions"><button disabled={busy} type="submit">Guardar tarea</button><button disabled={busy} type="button" onClick={() => setEditingGoal(null)}>Cancelar</button></div></form>}
    {!goals.length ? <p>Todavía no hay tareas.</p> : !visibleGoals.length ? <p role="status">No hay tareas con este filtro.</p> : view === 'list' ? <div className="goal-list">{visibleGoals.map(goalCard)}</div> : <div className="kanban">{(['pending', 'in_progress', 'done'] as const).map(status => <section className="kanban-column" key={status} aria-label={statuses[status]}><h4>{statuses[status]}</h4>{visibleGoals.filter(g => g.status === status).map(goalCard)}</section>)}</div>}</> : <>
      <div className="planning-actions"><h3>Hitos</h3><button disabled={busy} onClick={() => editMilestone('new')}>Nuevo hito</button></div>
      <div className="planning-order"><label>Orden de hitos<select aria-label="Orden de hitos" disabled={busy} value={milestoneOrder.mode} onChange={e => void mutate('milestone-order', 'PUT', { mode: e.target.value, revision: milestoneOrder.revision })}>{Object.entries(milestoneOrderLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label></div>
      {tagsLoading && <p role="status">Cargando tags…</p>}
      {tagsError && <div className="notice" role="alert"><p>Tags no disponibles: {tagsError}. Puedes guardar los metadatos sin asociar un tag.</p><button onClick={() => setTagsRetry(r => r + 1)}>Reintentar tags</button></div>}
      {editingMilestone && <form className="planning-form" aria-label="Formulario de hito" onSubmit={saveMilestone}>
        <label>Versión<input autoFocus required maxLength={200} value={milestoneFields.version} onChange={e => setMilestoneFields({ ...milestoneFields, version: e.target.value })} /></label>
        <label htmlFor="milestone-description">Descripción</label><textarea id="milestone-description" maxLength={20000} value={milestoneFields.description} onChange={e => setMilestoneFields({ ...milestoneFields, description: e.target.value })} />
        <label>Fecha objetivo<input type="date" value={milestoneFields.target_date || ''} onChange={e => setMilestoneFields({ ...milestoneFields, target_date: e.target.value || null })} /></label>
        {hasRepository && <label>Tag existente<select aria-label="Tag existente" value={milestoneFields.tag_name || ''} onChange={e => setMilestoneFields({ ...milestoneFields, tag_name: e.target.value || null })}><option value="">Sin tag</option>{milestoneFields.tag_name && !tags.some(t => t.name === milestoneFields.tag_name) && <option value={milestoneFields.tag_name}>{milestoneFields.tag_name} (actual)</option>}{tags.map(tag => <option key={tag.name} value={tag.name}>{tag.name}</option>)}</select></label>}
        <div className="planning-actions"><button disabled={busy} type="submit">Guardar hito</button><button disabled={busy} type="button" onClick={() => setEditingMilestone(null)}>Cancelar</button></div>
      </form>}
      {!milestones.length ? <p>Todavía no hay hitos.</p> : <div className="goal-list">{orderedMilestones.map((m, index) => <article className="planning-card" key={m.id}><h4>{m.version}</h4><p className="planning-description">{m.description}</p>{m.target_date && <p>Fecha objetivo: <time dateTime={m.target_date}>{m.target_date}</time></p>}<p>Tag: {m.tag_name || 'Sin tag'}</p><progress aria-label={`Progreso de ${m.version}`} max={100} value={m.progress} /><p>{m.completed_goals} de {m.total_goals} tareas completadas · {formatProgress(m.progress)}%</p><div className="planning-actions">{milestoneOrder.mode === 'manual' && <><button aria-label={`Subir hito ${m.version}`} disabled={busy || index === 0} onClick={() => moveMilestone(index, -1)}>Subir</button><button aria-label={`Bajar hito ${m.version}`} disabled={busy || index === orderedMilestones.length - 1} onClick={() => moveMilestone(index, 1)}>Bajar</button></>}<button onClick={() => setMilestoneFilter(String(m.id))}>Ver tareas</button><button disabled={busy} onClick={() => onAddNote({ link_type: 'milestone', link_target: String(m.id) })}>Añadir nota</button><button disabled={busy} onClick={() => editMilestone(m)}>Editar hito</button><button disabled={busy} onClick={() => { if (window.confirm(`¿Eliminar el hito «${m.version}»? Sus tareas se conservarán sin hito.`)) void mutate(`milestones/${encodeURIComponent(m.id)}`, 'DELETE'); }}>Eliminar hito</button></div></article>)}</div>}
    </>}
  </section>;
}
