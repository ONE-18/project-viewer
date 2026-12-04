import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import './styles.css';

type Session = { authenticated: boolean; auth_required: boolean };

async function api<T>(path: string): Promise<T> {
  const response = await fetch(`/api/${path}`, { credentials: 'same-origin' });
  if (!response.ok) throw new Error('No se ha podido conectar con el servidor.');
  return response.json() as Promise<T>;
}

function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [theme, setTheme] = useState(document.documentElement.dataset.theme || 'light');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function login(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setAuthError('');
    try {
      const response = await fetch('/api/login', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }),
      });
      if (!response.ok) {
        setAuthError(response.status === 401 ? 'Contraseña incorrecta. Inténtalo de nuevo.' : 'No se ha podido acceder. Inténtalo de nuevo.');
        return;
      }
      await load();
    } catch {
      setAuthError('No se ha podido conectar. Inténtalo de nuevo.');
    } finally {
      setPassword('');
      setSubmitting(false);
    }
  }

  async function logout() {
    setSubmitting(true);
    setAuthError('');
    try {
      const response = await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' });
      if (!response.ok) throw new Error();
      await load();
    } catch {
      setAuthError('No se ha podido cerrar la sesión. Inténtalo de nuevo.');
    } finally { setSubmitting(false); }
  }

  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('project-viewer-theme', next); } catch { /* El tema sigue funcionando sin almacenamiento. */ }
  }

  async function load() {
    setLoading(true);
    setError('');
    try {
      const nextSession = await api<Session>('session');
      if (typeof nextSession?.authenticated !== 'boolean' || typeof nextSession?.auth_required !== 'boolean') {
        throw new Error('Respuesta de sesión no válida.');
      }
      setSession(nextSession);
      if (!nextSession.auth_required || nextSession.authenticated) {
        const projects = await api<unknown[]>('projects');
        // Esta fase solo admite la colección vacía. No ocultar datos como si no existieran.
        if (!Array.isArray(projects) || projects.length !== 0) {
          throw new Error('Respuesta de proyectos no compatible con esta fase.');
        }
      }
    } catch {
      setError('No hemos podido cargar tus proyectos. Comprueba la conexión e inténtalo de nuevo.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  return (
    <div className="app-shell">
      <header className="site-header">
        <div className="brand"><span className="brand-mark" aria-hidden="true">P</span><h1>Project Viewer</h1></div>
        <div className="header-actions"><span className="personal-label">ESPACIO PERSONAL</span><button onClick={toggleTheme} aria-label={`Activar tema ${theme === 'dark' ? 'claro' : 'oscuro'}`}><span aria-hidden="true">{theme === 'dark' ? '☀' : '☾'}</span> Tema {theme === 'dark' ? 'claro' : 'oscuro'}</button>{session?.auth_required && session.authenticated && <button onClick={() => void logout()} disabled={submitting}>Cerrar sesión</button>}</div>
      </header>
      <main id="main">
        {authError && (!session?.auth_required || session.authenticated) && <p className="error-message" role="alert">{authError}</p>}
        {session?.auth_required && !session.authenticated && !loading && !error ? <section className="state-panel login-panel"><p className="eyebrow">ESPACIO PRIVADO</p><h2>Accede a tu espacio</h2><p>Introduce tu contraseña para ver tus proyectos.</p><form onSubmit={event => void login(event)}><label htmlFor="password">Contraseña</label><input id="password" type="password" autoComplete="current-password" required value={password} onChange={event => setPassword(event.target.value)} disabled={submitting} />{authError && <p className="error-message" role="alert">{authError}</p>}<button type="submit" disabled={submitting}>{submitting ? 'Accediendo…' : 'Entrar'}</button></form></section> : <>
        <div className="page-intro"><p className="eyebrow">TU ESPACIO DE TRABAJO</p><h2>Tus proyectos</h2><p>Una mirada clara a lo que estás construyendo.</p></div>
        {loading ? <div className="state-panel" role="status">Cargando tu espacio…</div>
          : error ? <div className="state-panel" role="alert"><h3>No se ha podido cargar</h3><p>{error}</p><button onClick={() => void load()}>Reintentar</button></div>
            : session && <section className="state-panel" aria-labelledby="empty-heading"><span className="empty-icon" aria-hidden="true">▱</span><p className="eyebrow">TODO EMPIEZA AQUÍ</p><h3 id="empty-heading">Todavía no hay proyectos</h3><p>Este espacio está listo, pero aún no tiene proyectos que mostrar.</p><div className="phase-note"><span className="status-dot" aria-hidden="true" /><p><strong>Fase a · La base está lista</strong><br />La incorporación de proyectos llegará en la fase b. Por ahora, no necesitas hacer nada.</p></div></section>}
        </>}
      </main>
      <footer>Project Viewer <span aria-hidden="true">·</span> Un espacio para tus ideas.</footer>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
