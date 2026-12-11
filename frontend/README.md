# Frontend de Project Viewer

React + TypeScript + Vite. Interfaz en español, sin recursos externos ni datos de ejemplo.

## Compilación

```sh
npm ci
npm run build
```

La salida está en `dist/`, para servirla desde FastAPI en `/`. Todas las peticiones usan `/api` en el mismo origen y las cookies de sesión; no se guardan contraseñas ni tokens en el navegador. Solo se persiste la preferencia de tema en `localStorage`.

Para desarrollo aislado con Vite, `npm run dev -- --host 0.0.0.0` redirige `/api` a `http://127.0.0.1:18080`; configura el backend para publicar ese puerto. Para el flujo completo con `docker compose -f docker-compose.dev.yml up` y recarga automática de los archivos estáticos, consulta el README de la raíz.

## Pruebas

Con el backend sin autenticación sirviendo la compilación:

```sh
npx playwright install chromium
npm test
# Otro origen:
PLAYWRIGHT_BASE_URL=http://127.0.0.1:18080 npm test
```

`dashboard.spec.ts` comprueba la API real por defecto y espera una base limpia (colección vacía), con formulario de alta disponible. No añade proyectos ni sincroniza. Incluye tema persistente, anchos 320/375/768/1440 y recuperación ante errores. El test de respuesta malformada y el de recuperación interceptan solo su escenario.

`auth.spec.ts`, `graph.spec.ts` y `sync.spec.ts` interceptan la API de forma aislada, sin credenciales ni repositorios reales. Cubren merges con dos padres, geometría de aristas, carriles, ramas, tags, padres fuera de ventana, detalle y estadísticas desconocidas, selección de proyecto, errores y reintentos, alta, polling y 409 concurrente. Los datos fixture solo existen en `tests/`.

Para trabajar sin backend, iniciar `npm run dev -- --port 18081` y ejecutar:

```sh
PLAYWRIGHT_BASE_URL=http://localhost:18081 PLAYWRIGHT_MOCK_API=1 npm test
```

Este último modo verifica el frontend con respuestas simuladas exclusivamente en las pruebas; **no sustituye** la validación integrada con FastAPI.

### Integración Git opcional, de solo lectura

El padre prepara fuera de esta suite un proyecto real ya sincronizado (`ready`) en una instancia sin autenticación. La prueba no hace POST, no crea ni sincroniza proyectos y no exige una base vacía:

```sh
PLAYWRIGHT_BASE_URL=http://127.0.0.1:18080 \
PLAYWRIGHT_REAL_PROJECT_ID=identificador-existente \
npx playwright test tests/git-integration.spec.ts
```

No ejecutar toda la suite contra esa base poblada: `dashboard.spec.ts` comprueba expresamente una base limpia. La integración de contraseña sigue siendo opcional mediante `PLAYWRIGHT_AUTH_URL`, en un contenedor aislado de pruebas.

## Fase b y contrato de API

- Selector de proyecto y filtro por rama (vacío = todas), máximo 100 commits. Las aristas SVG unen cada SHA con sus padres reales; los padres ausentes se representan con líneas discontinuas, sin inventar nodos. Tags y ramas tienen estilos y textos distintos.
- Panel con SHA, autor, correo, fecha, mensaje completo, padres y archivos/status/additions/deletions. Las estadísticas `null` no se convierten a cero; los truncamientos se indican.
- Alta `POST /api/projects` con `{url}`: la UI admite solo HTTPS en `github.com`, sin credenciales, parámetros ni fragmentos. La validación de seguridad definitiva corresponde al servidor.
- Sincronización manual `POST /api/projects/{id}/sync`; mientras cualquier proyecto esté `pending` o `syncing`, se consulta `GET /api/projects/{id}` cada 2 segundos hasta `ready` o `error`. En `ready` se recarga el grafo. El 409 del grafo inicia el mismo ciclo de espera. Un error permite reintentar; los fallos de red del polling se muestran y se vuelven a intentar.
- Lecturas: `GET /api/projects`, `GET /api/projects/{id}/graph?limit=100[&branch=...]` y `GET /api/projects/{id}/commits/{sha}`. Mismo origen, `credentials: same-origin`; el contrato de sesión/login/logout no cambia.
- Sin dependencias nuevas ni datos de demostración en producción. Selectores etiquetados, botones de commit operables con teclado, estados anunciados y tema claro/oscuro persistente.

### Verificación local de esta implementación

Se observaron fallos RED antes de implementar grafo/detalle, alta/sync/polling/409 y estilos SVG. Tras implementar: `npm run build` correcto y suite aislada con 20 pruebas correctas, 2 integraciones opcionales omitidas. Se probaron ambos temas en 320/375/768/1440 px. La API de `127.0.0.1:18080` no estaba escuchando durante esta verificación; la suite contra API real y las dos integraciones quedan para el padre.
