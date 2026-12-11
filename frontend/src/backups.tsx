import { useEffect, useRef, useState } from 'react';
import { request } from './projects';
import './backups.css';

type Counts = { projects: number; milestones: number; goals: number; notes: number; handoffs?: number };
type BackupFile = { name: string; size: number; created_at: string };
type Preview = { confirmation_id: string; name: string; counts: Counts; to_add: Counts; skipped_projects: number };
type Result = { created: Counts; skipped_projects: number };
function CountsView({ counts }: { counts: Counts }) {
  return <p>Proyectos: {counts.projects} · Hitos: {counts.milestones} · Objetivos: {counts.goals} · Notas: {counts.notes} · Relevos: {counts.handoffs ?? 0}</p>;
}
export function Backups({ onImported }: { onImported: () => Promise<void> }) {
  const [files, setFiles] = useState<BackupFile[]>([]);
  const [name, setName] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  useEffect(() => {
    const abort = new AbortController();
    void request<{ files: BackupFile[] }>('backups', { signal: abort.signal }).then(next => { if (!abort.signal.aborted) setFiles(next.files); }).catch(e => { if (!abort.signal.aborted) setError(e.message); }).finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, []);
  async function refresh() { const next = await request<{ files: BackupFile[] }>('backups'); setFiles(next.files); }
  async function action(kind: 'export' | 'preview' | 'import' | 'refresh') {
    if (working.current) return;
    working.current = true; setBusy(true); setError(''); setMessage(''); setResult(null);
    const confirmation = preview?.confirmation_id;
    setPreview(null);
    try {
      const json = (body: object) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (kind === 'export') {
        const file = await request<BackupFile>('backups/export', { method: 'POST' });
        setMessage(`Copia guardada en /backups/${file.name}`);
        await refresh(); setName(file.name);
      } else if (kind === 'preview') {
        setPreview(await request<Preview>('backups/preview', json({ name })));
      } else if (kind === 'import' && confirmation) {
        const imported = await request<Result>('backups/import', json({ confirmation_id: confirmation }));
        setResult(imported);
        await onImported();
      } else if (kind === 'refresh') await refresh();
    } catch (e) { setError((e as Error).message); }
    finally { working.current = false; setBusy(false); setLoading(false); }
  }
  return <section id="backup-tools" className="state-panel backup-panel" aria-label="Copias de seguridad" aria-busy={busy || loading}>
    <h2>Copias de seguridad</h2>
    <p>Exporta todos los proyectos, hitos, objetivos, notas e historial de relevos. Los archivos permanecen en /backups del servidor; no se suben ni se descargan desde el navegador. No incluyen credenciales, sesiones ni repositorios clonados.</p>
    <p>La importación añade proyectos nuevos. Si un repositorio ya existe, se omite con todos sus hitos, objetivos, notas y relevos, sin fusionarlos ni sobrescribirlos. Los nuevos repositorios se sincronizarán desde GitHub.</p>
    {error && <p className="error-message" role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    {result && <div role="status"><p>Importación completada. Datos añadidos:</p><CountsView counts={result.created} /><p>Proyectos existentes omitidos: {result.skipped_projects}</p></div>}
    {(loading || busy) && <p role="status">{loading ? 'Leyendo /backups…' : 'Procesando copia…'}</p>}
    <div className="planning-actions"><button disabled={busy || loading} onClick={() => void action('export')}>Exportar copia</button><button disabled={busy || loading} onClick={() => void action('refresh')}>Actualizar archivos</button></div>
    <label className="backup-select">Archivo del servidor<select aria-label="Archivo del servidor" disabled={busy || loading} value={name} onChange={event => { setName(event.target.value); setPreview(null); setResult(null); setError(''); }}><option value="">Selecciona una copia de /backups</option>{files.map(file => <option key={file.name} value={file.name}>{file.name} · {file.size} bytes</option>)}</select></label>
    {!loading && !files.length && <p>No hay copias disponibles en /backups.</p>}
    <button disabled={busy || loading || !name} onClick={() => void action('preview')}>Analizar importación</button>
    {preview && <section aria-label="Confirmar importación de copia"><h3>Confirmar importación</h3><p>Archivo: {preview.name}</p><h4>Contenido de la copia</h4><CountsView counts={preview.counts} /><h4>Se añadirá</h4><CountsView counts={preview.to_add} /><p>Proyectos existentes omitidos: {preview.skipped_projects}</p><div className="planning-actions"><button disabled={busy || preview.to_add.projects === 0} onClick={() => void action('import')}>Confirmar importación</button><button disabled={busy} onClick={() => setPreview(null)}>Cancelar importación</button></div></section>}
  </section>;
}
