# Project Viewer

Panel personal self-hosted para visualizar proyectos cuyos repositorios permanecen en GitHub. No sustituye GitHub ni escribe en los repositorios remotos. Licencia MIT.

## Estado: fase (b)

Implementado: un contenedor, API FastAPI, SQLite con migraciones Alembic automáticas, frontend React/TypeScript, tema claro/oscuro y acceso opcional con contraseña. Alta de repositorios GitHub, sincronización inicial/manual/periódica y grafo con ramas, merges, tags y detalle de commits.

Pendiente, por fases:

- (c) Objetivos, lista/Kanban e hitos de versión.
- (d) Notas Markdown y enlaces.

No hay proyectos ni métricas ficticias. Los repositorios se añaden por URL HTTPS de github.com. GitHub Enterprise, SSH y URLs con credenciales, parámetros o fragmentos no se admiten.

## Ejecutar

Requisitos: Docker Engine y Docker Compose v2 o posterior.

```sh
cd ~/Projects/project-viewer
docker compose up -d --build
curl --fail http://127.0.0.1:8080/api/health
```

Abrir http://127.0.0.1:8080. Por defecto no requiere contraseña y solo publica en localhost. El proceso del contenedor escucha en `0.0.0.0:8000` para que funcione el mapeo de puertos; el host publica únicamente `127.0.0.1:8080`.

```sh
docker compose ps
docker compose logs --tail=100 app
docker compose down
```

`down` conserva el volumen. NO usar `down -v` salvo que se quiera borrar toda la información.

## Configuración

No hace falta `.env` para arrancar. Para personalizar:

```sh
cp .env.example .env
chmod 600 .env
```

Editar localmente `.env` y volver a ejecutar `docker compose up -d`:

| Variable | Predeterminado | Uso |
|---|---|---|
| APP_PORT | 8080 | Puerto de publicación en localhost |
| APP_PASSWORD_HASH | vacío | Sin autenticación si está vacío; hash scrypt si se activa |
| COOKIE_SECURE | false | Usar true únicamente con HTTPS |
| GITHUB_TOKEN | vacío | Token de solo lectura para repositorios privados |
| SYNC_INTERVAL_SECONDS | 900 | Intervalo de sincronización; mínimo 10 segundos |

El directorio interno de datos es `/data`. SQLite reside en `/data/project-viewer.sqlite3`; `/data/repos` almacena los repositorios bare, sin directorio de trabajo. Ambos están en el volumen nombrado `project_data` (Compose añade el prefijo de proyecto). El historial completo se descarga: vigilar el espacio disponible para repositorios grandes.

### Repositorios públicos y privados

Pega una URL como `https://github.com/octocat/Hello-World` en el formulario de proyectos. El alta devuelve inmediatamente el proyecto y encola la descarga. La interfaz consulta su estado y permite sincronizar manualmente. También se sincroniza al arrancar y cada `SYNC_INTERVAL_SECONDS`.

Para repos privados, configura localmente `GITHUB_TOKEN` en `.env` y recrea con `docker compose up -d`. Preferir un fine-grained personal access token restringido a los repositorios elegidos, permiso Contents de lectura, sin escritura; una organización puede exigir autorización adicional. Hay un token global para este único usuario, no se solicita ni guarda en la interfaz o SQLite. Git recibe el token mediante un mecanismo askpass, no mediante la URL ni argumentos de proceso. No se ejecutan hooks del repositorio, ni checkout, submódulos o Git LFS. No se escribe nada en GitHub.

Las sincronizaciones usan una cola acotada y un trabajador para no lanzar múltiples descargas simultáneas; solicitudes repetidas del mismo proyecto se agrupan. Un fallo conserva el último historial descargado y muestra un error genérico sin salida Git ni credenciales. Se puede volver a intentar. Un cambio de URL por renombrado con redirección puede requerir usar la URL GitHub actual.

### Contraseña opcional

Una vez construida la imagen, generar el hash mediante un diálogo local (la contraseña no aparece en los argumentos ni en el historial):

```sh
docker compose run --rm --no-deps app python -m app.security
```

Guardar solo el hash en `.env`, entre comillas SIMPLES para preservar los símbolos `$`:

```dotenv
APP_PASSWORD_HASH='scrypt$...$...'
```

No usar literalmente el ejemplo abreviado: un hash inválido impide el arranque. Recrear con `docker compose up -d`. La interfaz solicitará contraseña. Las sesiones caducan a las 24 horas, sobreviven a un reinicio y se revocan al cerrar sesión. Para invalidarlas todas, detener el servicio y borrar las filas de la tabla `sessions` mediante una herramienta SQLite de confianza. Cambiar el hash no revoca por sí solo las sesiones existentes.

Hay un límite global de diez intentos de acceso por minuto, en memoria (se reinicia al reiniciar el contenedor). Es protección básica para uso personal, no un servicio público endurecido.

No subir `.env` ni tokens a Git. Las variables del contenedor son visibles para quien tenga acceso al daemon de Docker y pueden aparecer al renderizar la configuración; no compartir `docker inspect` o `docker compose config` con secretos. El contenedor corre sin root, sin capacidades Linux y sin socket Docker.

### Acceso remoto

No se configura exposición LAN ni Internet. Para acceso remoto se recomienda un proxy HTTPS en el mismo equipo, manteniendo el puerto de la app en loopback, con contraseña y `COOKIE_SECURE=true`. Preservar Host y reenviar el esquema mediante una configuración de proxy explícita: el comando predeterminado desactiva la confianza en cabeceras proxy. Para un proxy propio, ajustar el comando Uvicorn con `--proxy-headers --forwarded-allow-ips=<IP-del-proxy>`; nunca confiar en cabeceras procedentes de cualquier cliente. El control de origen debe seguir comparando el origen público correcto.

En HTTP, contraseña y contenido viajan sin cifrar. No publicar sin autenticación en una red no confiable.

## Probar esta fase

En el navegador:

1. Añadir un repositorio público pequeño y esperar a que termine la sincronización.
2. Cambiar de tema, recargar y comprobar que se conserva.
3. Reducir a tamaño móvil; no debe haber desplazamiento horizontal.
4. Opcionalmente activar contraseña, probar una incorrecta, entrar y cerrar sesión.
5. Seleccionar una rama y un commit; comprobar autor, fecha, mensaje y archivos cambiados.
6. Comprobar tags y merges en un repositorio que los contenga; pulsar sincronizar y verificar que vuelve al estado listo.

API:

```sh
curl --fail http://127.0.0.1:8080/api/health
curl --fail http://127.0.0.1:8080/api/session
curl --fail http://127.0.0.1:8080/api/projects
```

Sin proyectos añadidos, la lista devuelve `[]`; con contraseña, ese recurso devuelve 401 sin sesión. `/api/health` es público y comprueba acceso a SQLite; `/docs` documenta la API.

Rutas principales: `POST /api/projects` con JSON `{"url":"https://github.com/owner/repo"}`, `GET /api/projects/{id}`, `POST /api/projects/{id}/sync`, `GET /api/projects/{id}/graph?limit=100&branch=main` y `GET /api/projects/{id}/commits/{sha}`. Omitir `branch` muestra todas las ramas. El grafo admite hasta 500 commits por petición y comunica si está truncado; el detalle limita la lista de archivos y señala el truncamiento. Las cifras de archivos binarios se presentan sin recuento de líneas. No hay diff de contenido en este MVP.

### Tests de backend

```sh
python3 -m venv .venv
.venv/bin/pip install -r requirements.lock
.venv/bin/pip install -e '.[dev]'
.venv/bin/python -m pytest -q
.venv/bin/ruff check app tests migrations
```

### Tests de navegador contra el contenedor

```sh
cd frontend
npm ci
npx playwright install chromium
PLAYWRIGHT_BASE_URL=http://127.0.0.1:8080 npm test
npm run build
```

La suite básica usa el modo sin contraseña. No instala ni requiere Node en el contenedor final.

Las pruebas de estado vacío requieren una instancia sin proyectos. Para una instancia ya poblada, ejecutar pruebas interceptadas con `PLAYWRIGHT_MOCK_API=1`, o utilizar un contenedor desechable. `PLAYWRIGHT_REAL_PROJECT_ID` activa una prueba de lectura sobre un proyecto ya sincronizado. `PLAYWRIGHT_LIVE_CREATE=1` activa `repository-live.spec.ts`, que CREA un proyecto público y sincroniza contra GitHub: usar exclusivamente con una instancia de pruebas desechable.

Comprobación adicional dentro de la imagen (desde la raíz del proyecto):

```sh
docker compose run --rm --no-deps -e PYTHONPATH=/app -v "$PWD/tests:/checks:ro" app python /checks/container_smoke.py
```

`frontend/tests/auth-integration.spec.ts` permite comprobar el acceso real contra un segundo contenedor aislado: requiere `PLAYWRIGHT_AUTH_URL` y un hash de la contraseña pública de prueba `integration-test-only`. No usar esa contraseña para datos personales. Sin esa variable, únicamente esa prueba se omite; `auth.spec.ts` valida por separado el contrato de interfaz mediante respuestas interceptadas.

### Validación histórica de la fase (a), equipo omarchy

- Imagen construida con Docker Compose y servicio healthy en localhost:8080.
- Cinco pruebas de backend y Ruff correctos, sin advertencias de pytest.
- Diez pruebas Playwright correctas: panel contra la API real, tema persistente, anchos de 320/375/768/1440 px, errores simulados y acceso/cierre de sesión contra otro contenedor con contraseña de prueba.
- Smoke dentro de la imagen: UID 10001, volumen escribible, SQLite con migraciones y frontend/API servidos juntos.
- Servicio reiniciado y API de proyectos comprobada de nuevo; contenedor de autenticación de prueba eliminado.
- Funciones (b), (c) y (d) aún pendientes. No se ha conectado un remoto Git ni utilizado ningún token de GitHub.

### Validación de la fase (b), equipo omarchy

- 47 pruebas de backend correctas, incluidas Git real local con merges/tags, poda de refs, límites y bloqueo, autenticación de las nuevas rutas, temporizador de sincronización y migración desde la fase (a). Ruff y compilación TypeScript/Vite correctos.
- 21 pruebas de navegador correctas contra el contenedor; tres integraciones optativas se omiten en la ejecución ordinaria. Las tres también se ejecutaron por separado y pasaron en contenedores aislados: autenticación real, lectura de un proyecto real y alta/sincronización GitHub desde la interfaz.
- Descarga pública real de `octocat/Hello-World`: cinco commits, tres ramas y un merge; grafo y detalle comprobados en navegador. Alta real de `pallets/markupsafe`, tags y sincronización manual comprobados desde la interfaz.
- Imagen construida y smoke de UID 10001/SQLite/estáticos/volumen correcto. Servicio habitual actualizado y healthy en localhost:8080; conserva el volumen y está vacío, sin repositorios de prueba.
- Eliminados los contenedores desechables de prueba. No se ha probado un repositorio privado con token real: el mecanismo de credenciales se valida en pruebas aisladas, sin utilizar secretos del usuario.
- Pendientes (c) y (d). El repositorio de código sigue sin remoto ni push.

## Estructura y decisiones

- `app/`: configuración, API, modelos y seguridad.
- `migrations/`: evolución del esquema SQLite.
- `frontend/`: React, TypeScript, Vite y pruebas Playwright.
- `tests/`: pruebas API y seguridad.
- `requirements.lock` y `frontend/package-lock.json`: dependencias fijadas.
- `Dockerfile`: compilación multietapa; Node solo para construir, Python y Git en ejecución.

Un único proceso Uvicorn sirve API y estáticos. No hay Redis, PostgreSQL ni workers externos. Los datos de Git se leen de repositorios bare sin duplicar el historial en SQLite. Un trabajador interno ejecuta Git con tiempo de espera y bloqueo por repositorio. Mantener un único proceso Uvicorn: esta cola y los bloqueos son internos al proceso, no distribuidos.

Las imágenes base tienen etiquetas de versión, no digest inmutable; sus parches del sistema pueden cambiar al reconstruir. Revisar y actualizar dependencias periódicamente.

## Copia de seguridad

Detener la aplicación antes de copiar TODO el contenido del volumen de datos (incluidos los archivos SQLite WAL si existiesen). Copiar también la configuración por un canal privado, separada del código. Restaurar con la aplicación detenida y conservar permisos de escritura para UID 10001. No copiar solo el archivo principal de SQLite mientras la aplicación escribe.
