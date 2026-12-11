import { useEffect, useState } from 'react';
import { request, type Project } from './projects';
import { Preview } from './notes';

type ContextPacket = { version: number; project: { id: number }; generated_at: string; markdown: string; missing: string[] };

// Keyed by project ID at the call site: switching unmounts and aborts pending reads.
export function ProjectContext({ project }: { project: Project }) {
  const [revision, setRevision] = useState(0);
  const [packet, setPacket] = useState<ContextPacket | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [copying, setCopying] = useState(false);
  useEffect(() => {
    if (!revision) return;
    const abort = new AbortController();
    setPacket(null); setLoading(true); setError(''); setStatus('');
    void request<ContextPacket>(`projects/${encodeURIComponent(project.id)}/context`, { signal: abort.signal })
      .then(value => {
        if (abort.signal.aborted) return;
        if (String(value.project?.id) !== String(project.id) || typeof value.markdown !== 'string'
          || !Array.isArray(value.missing) || value.version !== 1) throw new Error('Respuesta de contexto inválida o de otro proyecto.');
        setPacket(value);
      })
      .catch(e => { if (!abort.signal.aborted) setError((e as Error).message); })
      .finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [project.id, revision]);
  async function copy() {
    if (!packet || copying) return;
    if (!navigator.clipboard?.writeText) {
      setStatus('Portapapeles no disponible. Usa la vista previa o descarga el Markdown.'); return;
    }
    setCopying(true);
    try { await navigator.clipboard.writeText(packet.markdown); setStatus('Contexto copiado.'); }
    catch { setStatus('No se pudo copiar. Usa la vista previa o descarga el Markdown.'); }
    finally { setCopying(false); }
  }
  function download() {
    if (!packet) return;
    const url = URL.createObjectURL(new Blob([packet.markdown], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url; link.download = `proyecto-${packet.project.id}-contexto.md`;
    link.click(); URL.revokeObjectURL(url);
  }
  return <section className="project-context" aria-label="Contexto para continuar">
    <button disabled={loading || copying} onClick={() => { setPacket(null); setRevision(value => value + 1); }}>Copiar contexto para continuar</button>
    {!!revision && <>
      {loading && <p role="status">Cargando contexto…</p>}
      {error && <p role="alert" className="error-message">No se pudo cargar el contexto: {error} Pulsa de nuevo para reintentar.</p>}
      {packet && <>
        <p>Snapshot de lectura generado: <time dateTime={packet.generated_at}>{packet.generated_at}</time>. Copia y descarga conservan esta misma vista, sin recargar datos.</p>
        <p className="notice">Revisa las carencias y el contenido antes de compartir. No incluyas secretos en los campos guardados. Exportar no cambia el proyecto ni concede permisos.</p>
        <div className="planning-actions"><button disabled={copying} onClick={() => void copy()}>Copiar Markdown</button><button onClick={download}>Descargar contexto Markdown</button></div>
        {status && <p role="status">{status}</p>}
        <section aria-label="Vista previa del contexto"><h3>Vista previa del contexto</h3><Preview content={packet.markdown} /></section>
      </>}
    </>}
  </section>;
}
