# Frontend de Project Viewer

React + TypeScript + Vite. Interfaz en español, sin recursos externos ni datos de ejemplo.

## Compilación

```sh
npm ci
npm run build
```

La salida está en `dist/`, para servirla desde FastAPI en `/`. Todas las peticiones usan `/api` en el mismo origen y las cookies de sesión; no se guardan contraseñas ni tokens en el navegador. Solo se persiste la preferencia de tema en `localStorage`.

Para desarrollo, `npm run dev` redirige `/api` a `http://127.0.0.1:18080`.

## Pruebas

Con el backend sin autenticación sirviendo la compilación:

```sh
npx playwright install chromium
npm test
# Otro origen:
PLAYWRIGHT_BASE_URL=http://127.0.0.1:18080 npm test
```

`dashboard.spec.ts` comprueba la API real por defecto. Espera la colección vacía de la fase a. Incluye pruebas de tema persistente, anchos 320/375/768/1440 y recuperación ante errores mediante interceptación controlada. `auth.spec.ts` siempre intercepta la API para probar el contrato de login/logout sin credenciales reales.

Para trabajar sin backend, iniciar `npm run dev -- --port 18081` y ejecutar:

```sh
PLAYWRIGHT_BASE_URL=http://localhost:18081 PLAYWRIGHT_MOCK_API=1 npm test
```

Este último modo verifica el frontend con respuestas simuladas exclusivamente en las pruebas; **no sustituye** la validación integrada con FastAPI.
