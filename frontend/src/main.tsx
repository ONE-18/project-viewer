import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import './styles.css';
import { Projects, type Project } from './projects';
import { Backups } from './backups';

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
  const [projects, setProjects] = useState<Project[]>([]);
  const [showProjectTools, setShowProjectTools] = useState(false);
  const [showBackups, setShowBackups] = useState(false);
  const [projectsVersion, setProjectsVersion] = useState(0);

  async function imported() {
    setProjects(await api<Project[]>('projects'));
    setProjectsVersion(value => value + 1);
  }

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
    setShowBackups(false);
    setShowProjectTools(false);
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
        const projects = await api<Project[]>('projects');
        if (!Array.isArray(projects) || projects.some(p => !p.id || !p.name || !p.repo_url || !['pending', 'syncing', 'ready', 'error'].includes(p.sync_status))) {
          throw new Error('Respuesta de proyectos no válida.');
        }
        setProjects(projects);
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
        <div className="header-actions"><span className="personal-label">ESPACIO PERSONAL</span>{session?.authenticated && !loading && !error && <><button aria-expanded={showProjectTools} aria-controls="project-tools" onClick={() => setShowProjectTools(value => !value)}>Añadir proyectos</button><button aria-expanded={showBackups} aria-controls="backup-tools" onClick={() => setShowBackups(value => !value)}>Copias de seguridad</button></>}<button onClick={toggleTheme} aria-label={`Activar tema ${theme === 'dark' ? 'claro' : 'oscuro'}`}><span aria-hidden="true">{theme === 'dark' ? '☀' : '☾'}</span> Tema {theme === 'dark' ? 'claro' : 'oscuro'}</button>{session?.auth_required && session.authenticated && <button onClick={() => void logout()} disabled={submitting}>Cerrar sesión</button>}</div>
      </header>
      <main id="main">
        {authError && (!session?.auth_required || session.authenticated) && <p className="error-message" role="alert">{authError}</p>}
        {session?.auth_required && !session.authenticated && !loading && !error ? <section className="state-panel login-panel"><p className="eyebrow">ESPACIO PRIVADO</p><h2>Accede a tu espacio</h2><p>Introduce tu contraseña para ver tus proyectos.</p><form onSubmit={event => void login(event)}><label htmlFor="password">Contraseña</label><input id="password" type="password" autoComplete="current-password" required value={password} onChange={event => setPassword(event.target.value)} disabled={submitting} />{authError && <p className="error-message" role="alert">{authError}</p>}<button type="submit" disabled={submitting}>{submitting ? 'Accediendo…' : 'Entrar'}</button></form></section> : <>
        <div className="page-intro"><p className="eyebrow">TU ESPACIO DE TRABAJO</p><h2>Tus proyectos</h2><p>Una mirada clara a lo que estás construyendo.</p></div>
        {loading ? <div className="state-panel" role="status">Cargando tu espacio…</div>
          : error ? <div className="state-panel" role="alert"><h3>No se ha podido cargar</h3><p>{error}</p><button onClick={() => void load()}>Reintentar</button></div>
            : session && <>{showBackups && <Backups onImported={imported} />}<Projects key={projectsVersion} projects={projects} showTools={showProjectTools} /></>}
        </>}
      </main>
      <footer>Project Viewer <span aria-hidden="true">·</span> Un espacio para tus ideas.</footer>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
