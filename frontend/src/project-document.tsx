import { useEffect, useState } from 'react';
import { formatProgress } from './format';
import { GoalCompletionCommit, completionCommitMarkdown } from './goal-completion-commit';
import { request, type Project } from './projects';
import { NoteContent, type Note } from './notes';
import type { Goal, Milestone } from './planning';
import './project-document.css';

type Data = { goals: Goal[]; milestones: Milestone[]; notes: Note[] };
const statuses = { pending: 'Pendiente', in_progress: 'En curso', done: 'Hecho' };
const sameId = (a: string | number | null, b: string | number | null) => String(a) === String(b);
const line = (text: string) => text.replace(/[\r\n]+/g, ' ').replace(/[\\`*_{}\[\]<>#+|~]/g, '\\$&');
const date = (value: string) => new Date(value).toLocaleString('es');

export function ProjectDocument({ project }: { project: Project }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    setData(null); setError('');
    const base = `projects/${encodeURIComponent(project.id)}`;
    void Promise.all([
      request<Goal[]>(`${base}/goals`, { signal: abort.signal }),
      request<Milestone[]>(`${base}/milestones`, { signal: abort.signal }),
      request<Note[]>(`${base}/notes`, { signal: abort.signal }),
    ]).then(([goals, milestones, notes]) => {
      if (!abort.signal.aborted) setData({ goals, milestones, notes: notes.filter(note => note.link_type !== 'commit') });
    }).catch(e => { if (!abort.signal.aborted) setError(e.message); });
    return () => abort.abort();
  }, [project.id, retry]);
  if (error) return <div role="alert"><p>{error}</p><button onClick={() => setRetry(value => value + 1)}>Reintentar resumen</button></div>;
  if (!data) return <p role="status">Cargando resumen…</p>;
  const { goals, milestones, notes } = data;
  const linked = (kind: Note['link_type'], id: string | number | null) => notes.filter(note => note.link_type === kind && sameId(note.link_target, id));
  const visibleGoals = goals.filter(goal => linked('goal', goal.id).length > 0);
  const visibleMilestones = milestones.filter(m => linked('milestone', m.id).length > 0 || visibleGoals.some(goal => sameId(goal.milestone_id, m.id)));
  const unassigned = visibleGoals.filter(goal => goal.milestone_id === null || !milestones.some(m => sameId(m.id, goal.milestone_id)));
  const general = notes.filter(note => note.link_type === null);
  const branches = notes.filter(note => note.link_type === 'branch');
  const orphaned = notes.filter(note => (note.link_type === 'goal' && !goals.some(goal => sameId(goal.id, note.link_target))) || (note.link_type === 'milestone' && !milestones.some(m => sameId(m.id, note.link_target))));
  function noteView(note: Note) {
    return <section className="document-note" key={note.id} aria-label={`Nota ${note.title}`}><h5>{note.title}</h5><p className="notice">Creada: <time dateTime={note.created_at}>{date(note.created_at)}</time> · Editada: <time dateTime={note.updated_at}>{date(note.updated_at)}</time></p><NoteContent content={note.content} /></section>;
  }
  function goalView(goal: Goal) {
    return <section className="document-goal" key={goal.id} aria-label={`Objetivo ${goal.title}`}><h4>{goal.title}</h4><GoalCompletionCommit sha={goal.completion_commit_sha} repoUrl={project.repo_url} /><p>Estado: {statuses[goal.status]}{goal.target_date ? ` · Fecha objetivo: ${goal.target_date}` : ''}</p><p className="planning-description">{goal.description}</p>{linked('goal', goal.id).map(noteView)}</section>;
  }
  function download() {
    const parts = [`# ${line(project.name)}`, project.repo_url || 'Sin repositorio', project.description || ''];
    const appendNotes = (items: Note[], level: number) => items.forEach(note => parts.push(`${'#'.repeat(level)} ${line(note.title)}`, `Creada: ${note.created_at} · Editada: ${note.updated_at}`, note.content));
    const appendGoal = (goal: Goal, level: number) => {
      parts.push(`${'#'.repeat(level)} ${line(goal.title)}`, `Estado: ${statuses[goal.status]}${goal.target_date ? ` · Fecha objetivo: ${goal.target_date}` : ''}`, goal.description);
      const commit = completionCommitMarkdown(goal.completion_commit_sha, project.repo_url);
      if (commit) parts.push(commit);
      appendNotes(linked('goal', goal.id), level + 1);
    };
    if (!notes.length) parts.push('No hay notas para mostrar.');
    if (visibleMilestones.length) parts.push('## Hitos');
    visibleMilestones.forEach(m => {
      parts.push(`### ${line(m.version)}`, m.description, `Progreso: ${m.completed_goals} de ${m.total_goals} objetivos completados · ${formatProgress(m.progress)}%`, `Fecha objetivo: ${m.target_date || 'Sin fecha'} · Tag: ${line(m.tag_name || 'Sin tag')}`);
      appendNotes(linked('milestone', m.id), 4);
      const children = visibleGoals.filter(goal => sameId(goal.milestone_id, m.id));
      children.forEach(goal => appendGoal(goal, 4));
    });
    if (unassigned.length) parts.push('## Objetivos sin hito');
    unassigned.forEach(goal => appendGoal(goal, 3));
    if (general.length) parts.push('## Notas generales');
    appendNotes(general, 3);
    if (branches.length) { parts.push('## Notas de ramas'); branches.forEach(note => { parts.push(`Rama: ${line(note.link_target || '')}`); appendNotes([note], 3); }); }
    if (orphaned.length) { parts.push('## Referencias no disponibles'); orphaned.forEach(note => { parts.push(`Referencia conservada: ${note.link_type} ${line(note.link_target || '')}`); appendNotes([note], 3); }); }
    const url = URL.createObjectURL(new Blob([parts.join('\n\n') + '\n'], { type: 'text/markdown;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url; anchor.download = `proyecto-${String(project.id).replace(/[^a-zA-Z0-9-]/g, '-')}.md`; anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <section className="project-document"><div className="planning-actions"><h3>Resumen del proyecto</h3><button onClick={download}>Descargar Markdown</button><button onClick={() => setRetry(value => value + 1)}>Actualizar resumen</button></div><p className="notice">Vista de lectura. Solo muestra elementos con notas, excepto las vinculadas a commits. Conserva los hitos que contienen objetivos con notas. Edita el contenido desde Objetivos, Hitos o Notas.</p>
    <article aria-label="Resumen del proyecto"><h1>{project.name}</h1><p>{project.repo_url || 'Sin repositorio'}</p>{project.description && <p className="planning-description">{project.description}</p>}
      {!notes.length && <p>No hay notas para mostrar.</p>}
      {visibleMilestones.length > 0 && <h2>Hitos</h2>}{visibleMilestones.map(m => <section className="document-milestone" aria-label={`Hito ${m.version}`} key={m.id}><h3>{m.version}</h3><p className="planning-description">{m.description}</p><p>Fecha objetivo: {m.target_date || 'Sin fecha'} · Tag: {m.tag_name || 'Sin tag'}</p><p>{m.completed_goals} de {m.total_goals} objetivos completados · {formatProgress(m.progress)}%</p>{linked('milestone', m.id).map(noteView)}{visibleGoals.filter(goal => sameId(goal.milestone_id, m.id)).map(goalView)}</section>)}
      {unassigned.length > 0 && <section aria-label="Objetivos sin hito"><h2>Objetivos sin hito</h2>{unassigned.map(goalView)}</section>}
      {general.length > 0 && <section aria-label="Notas generales"><h2>Notas generales</h2>{general.map(noteView)}</section>}
      {branches.length > 0 && <section aria-label="Notas de ramas"><h2>Notas de ramas</h2>{branches.map(note => <div key={note.id}><p>Rama: {note.link_target}</p>{noteView(note)}</div>)}</section>}
      {orphaned.length > 0 && <section aria-label="Referencias no disponibles"><h2>Referencias no disponibles</h2>{orphaned.map(note => <div key={note.id}><p>Referencia conservada: {note.link_type} {note.link_target}</p>{noteView(note)}</div>)}</section>}
    </article>
  </section>;
}
