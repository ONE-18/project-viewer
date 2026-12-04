# Project Viewer

Panel personal self-hosted para visualizar proyectos cuyos repositorios permanecen en GitHub. No sustituye GitHub ni escribe en los repositorios remotos. Licencia MIT.

## Estado: fase (a)

Implementado: un contenedor, API FastAPI, SQLite con migraciones Alembic automáticas, frontend React/TypeScript, panel vacío real, tema claro/oscuro y acceso opcional con contraseña.

Pendiente, por fases:

- (b) Alta de repositorios GitHub, clonación bare, sincronización y grafo con ramas/tags/detalle.
- (c) Objetivos, lista/Kanban e hitos de versión.
- (d) Notas Markdown y enlaces.

Todavía no se pueden añadir repositorios. No hay proyectos ni métricas ficticias. `GITHUB_TOKEN` queda preparado para la fase (b), pero aún no se utiliza.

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
| GITHUB_TOKEN | vacío | Reservado para repos privados desde la fase (b) |

El directorio interno de datos es `/data`. SQLite reside en `/data/project-viewer.sqlite3`; `/data/repos` almacenará los clones. Ambos están en el volumen nombrado `project_data` (Compose añade el prefijo de proyecto).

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

1. Comprobar que aparece el panel y explica que aún no hay proyectos.
2. Cambiar de tema, recargar y comprobar que se conserva.
3. Reducir a tamaño móvil; no debe haber desplazamiento horizontal.
4. Opcionalmente activar contraseña, probar una incorrecta, entrar y cerrar sesión.

API:

```sh
curl --fail http://127.0.0.1:8080/api/health
curl --fail http://127.0.0.1:8080/api/session
curl --fail http://127.0.0.1:8080/api/projects
```

Sin contraseña, los proyectos devuelven `[]`; con contraseña, ese recurso devuelve 401 sin sesión. `/api/health` es público y comprueba acceso a SQLite; `/docs` documenta la API.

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

Comprobación adicional dentro de la imagen (desde la raíz del proyecto):

```sh
docker compose run --rm --no-deps -e PYTHONPATH=/app -v "$PWD/tests:/checks:ro" app python /checks/container_smoke.py
```

`frontend/tests/auth-integration.spec.ts` permite comprobar el acceso real contra un segundo contenedor aislado: requiere `PLAYWRIGHT_AUTH_URL` y un hash de la contraseña pública de prueba `integration-test-only`. No usar esa contraseña para datos personales. Sin esa variable, únicamente esa prueba se omite; `auth.spec.ts` valida por separado el contrato de interfaz mediante respuestas interceptadas.

### Validación de la entrega (equipo omarchy)

- Imagen construida con Docker Compose y servicio healthy en localhost:8080.
- Cinco pruebas de backend y Ruff correctos, sin advertencias de pytest.
- Diez pruebas Playwright correctas: panel contra la API real, tema persistente, anchos de 320/375/768/1440 px, errores simulados y acceso/cierre de sesión contra otro contenedor con contraseña de prueba.
- Smoke dentro de la imagen: UID 10001, volumen escribible, SQLite con migraciones y frontend/API servidos juntos.
- Servicio reiniciado y API de proyectos comprobada de nuevo; contenedor de autenticación de prueba eliminado.
- Funciones (b), (c) y (d) aún pendientes. No se ha conectado un remoto Git ni utilizado ningún token de GitHub.

## Estructura y decisiones

- `app/`: configuración, API, modelos y seguridad.
- `migrations/`: evolución del esquema SQLite.
- `frontend/`: React, TypeScript, Vite y pruebas Playwright.
- `tests/`: pruebas API y seguridad.
- `requirements.lock` y `frontend/package-lock.json`: dependencias fijadas.
- `Dockerfile`: compilación multietapa; Node solo para construir, Python y Git en ejecución.

Un único proceso Uvicorn sirve API y estáticos. No hay Redis, PostgreSQL ni workers externos. Los datos de Git se leerán de clones bare sin duplicar el historial en SQLite. Los procesos de sincronización llegarán en la fase (b).

Las imágenes base tienen etiquetas de versión, no digest inmutable; sus parches del sistema pueden cambiar al reconstruir. Revisar y actualizar dependencias periódicamente.

## Copia de seguridad

Detener la aplicación antes de copiar TODO el contenido del volumen de datos (incluidos los archivos SQLite WAL si existiesen). Copiar también la configuración por un canal privado, separada del código. Restaurar con la aplicación detenida y conservar permisos de escritura para UID 10001. No copiar solo el archivo principal de SQLite mientras la aplicación escribe.
