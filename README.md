# Project Viewer

Panel personal self-hosted para visualizar proyectos cuyos repositorios permanecen en GitHub. No sustituye GitHub ni escribe en los repositorios remotos. Licencia MIT.

## Estado: MVP completo (fases a–d)

Implementado: un contenedor de aplicación con API FastAPI, SQLite con migraciones Alembic automáticas, frontend React/TypeScript, tema claro/oscuro y acceso opcional con contraseña. El Compose de desarrollo añade recarga de Python y un servicio Node que recompila el frontend al guardar cambios. Alta de repositorios GitHub, sincronización inicial/manual/periódica y grafo con ramas, merges, tags y detalle de commits. Objetivos por proyecto con lista/Kanban e hitos de versión con progreso calculado.

Incluye notas Markdown por proyecto con referencias opcionales a commits, ramas o hitos.

No hay proyectos ni métricas ficticias. Los repositorios se añaden por URL HTTPS de github.com. GitHub Enterprise, SSH y URLs con credenciales, parámetros o fragmentos no se admiten.

## Trazabilidad de pull requests integradas

El grafo conserva los commits y padres reales de Git. Cuando GitHub confirma una PR integrada y su `merge_commit_sha` coincide exactamente con un commit visible, aparece la etiqueta **PR #n: título**. Selecciona ese commit para ver la rama origen (incluso eliminada), rama destino, fecha de integración y enlace a GitHub. Se usa «PR integrada»: no se deduce squash/rebase/merge por el número de padres ni por el mensaje.

Además, una línea discontinua une el último commit de la PR (`head.sha` registrado por GitHub) con el commit resultante de su integración. Es una conexión informativa, no un padre Git añadido. Solo se dibuja si ambos commits están visibles, son distintos y no existe ya una relación Git directa; no se inventan commits ni se usa la punta actual de una rama que pudiera haber cambiado. Si el origen queda fuera del filtro o ventana, se muestra un aviso sin dibujar un extremo falso. La migración aditiva `0009` conserva el SHA de origen en la caché; las PR anteriores lo completan en la próxima sincronización.

La migración Alembic `0008` añade las tablas derivadas `pull_requests` y `pull_request_cache`, con claves foráneas por proyecto y borrado en cascada. No modifica proyectos, notas ni planificación. Esta caché no forma parte del JSON de copias de seguridad: se reconstruye al sincronizar. Tras arrancar, en la sincronización periódica y con «Sincronizar», se enumeran las PR cerradas y se conservan únicamente las que tienen `merged_at` y SHA válido. Las rutas autenticadas de grafo y detalle devuelven `pull_requests` y `pull_request_cache` (fecha de última consulta correcta, `stale` y aviso); leer el historial no consulta GitHub.

Para privados, el token configurado necesita **Contents: Read-only**, **Metadata: Read-only** y **Pull requests: Read-only** sobre los repositorios autorizados. No necesita escritura. Sin token se consultan públicos sujetos a los límites anónimos de GitHub. La enumeración completa se hace por repositorio, no por commit: hasta 100 páginas de 100 PR, 4 MiB por respuesta, timeout de hasta 15 segundos por petición y presupuesto de 60 segundos comprobado entre peticiones y bloques de lectura de hasta 64 KiB (una lectura en curso puede agotar su timeout). Nunca se siguen redirecciones ni URLs de paginación recibidas; las peticiones se construyen para `api.github.com` y los enlaces de PR deben corresponder al repositorio exacto.

Solo una enumeración íntegra válida reemplaza la caché en una transacción. Si GitHub falla, limita el acceso, devuelve datos inválidos o se supera un límite, se conserva íntegra la última caché y su fecha correcta; el historial indica **PR desactualizadas** con un aviso sin diagnósticos ni secretos del proveedor. Git puede terminar correctamente aunque falle la consulta de PR. Una enumeración correcta vacía sí elimina las asociaciones anteriores. Los repositorios grandes que superen el límite conservarán la caché previa hasta poder completar una enumeración.

Pruebas específicas (solo con datos sintéticos/aislados, nunca contra el volumen habitual):

```sh
uv run --no-sync python -m pytest tests/test_pull_requests.py tests/test_sync.py tests/test_migrations.py tests/test_projects.py -q
uv run --no-sync ruff check app tests migrations
# Frontend: npm ci y npm run build con Node 24.11.1;
# ejecutar tests/graph.spec.ts con la versión Playwright del package-lock.json.
```

## Proyectos sin repositorio

En **Añadir proyectos → Empieza con una idea**, indica un nombre y, opcionalmente, idea/alcance. Se guarda un proyecto local con `repo_url: null` y `sync_status: not_configured`, sin clonar ni consultar GitHub. Abre directamente Objetivos y permite usar hitos, notas generales y notas enlazadas a objetivos/hitos. No ofrece historial, ramas, sincronización ni enlaces Git; el catálogo puede filtrarlos con **Sin repositorio** y los excluye del progreso de sincronización. El resumen y su descarga incluyen la idea/alcance.

API compatible: `POST /api/projects` conserva `{"url":"https://github.com/cuenta/repo"}`; sin repositorio admite `{"name":"Mi idea","description":"Idea y alcance"}` (también `url: null`). Nombre recortado, 1–200 caracteres, sin controles ni `.`/`..`; descripción hasta 20 000 caracteres. Se rechazan con 409 los nombres que harían ambigua la ruta de un proyecto sin repositorio. Las importaciones omiten proyectos completos en conflicto, sin mezclar sus notas. La URL puede añadirse o cambiarse después en **Editar proyecto** (`PATCH /api/projects/{id}` con `repo_url`, solo sesión humana). Al cambiarla se descartan la copia Git local y la caché de PR y se sincroniza de nuevo; responde 409 si hay una sincronización en curso o la URL ya pertenece a otro proyecto. No se puede quitar.

Copias JSON v1: incluyen descripción y URL nula; las anteriores sin descripción siguen admitiéndose. Para ideas se usa el nombre exacto como identidad al importar: repetir una importación no duplica el proyecto y una colisión no sobrescribe datos existentes.

La migración `0012` hace nullable `repo_url` y añade descripción vacía a proyectos anteriores. Reconstruye la tabla padre conservando IDs, índices y referencias: `app.database.upgrade_database` desactiva FK **antes** de `BEGIN IMMEDIATE`, ejecuta Alembic en una transacción explícita, comprueba `foreign_key_check`/`integrity_check` antes de confirmar y restablece FK incluso al fallar. No ejecutar esta revisión mediante una conexión externa con FK activas dentro de una transacción. El downgrade se niega si quedan ideas sin repositorio; no inventa URLs ni elimina proyectos.

## Filtrar tareas por hito

En Tareas, **Filtrar por hito** muestra todos, los que no tienen hito o los de uno concreto, en Lista y Kanban. Se guarda en la URL (`?milestone=ID|none`); un hito inexistente no filtra. Cada hito tiene **Ver tareas**. En orden Manual, Subir/Bajar intercambian con la siguiente tarea visible. Una tarea nueva toma el hito filtrado.

## Orden de hitos

En Hitos, **Orden de hitos** permite ordenar por creación (predeterminado), fecha objetivo (sin fecha al final), versión (numérico: v2 antes que v10) o Manual con Subir/Bajar. Se guarda por proyecto, se incluye en las copias JSON y también ordena los desplegables de hito en Tareas. API con sesión humana: `GET/PUT /api/projects/{id}/milestone-order` (`mode`, `revision`, `milestone_ids` solo en Manual).

## Borrar proyectos

Dentro del proyecto, **Eliminar proyecto** pide confirmación y borra de forma irreversible el proyecto con sus tareas, hitos, notas, relevos y la copia Git local. No modifica el repositorio de GitHub. API: `DELETE /api/projects/{id}` (204), solo con sesión humana; los tokens de agente no pueden borrar. Responde 409 mientras el proyecto se sincroniza. Para recuperar datos borrados hace falta una copia de seguridad previa.

## Enlaces a proyectos

El catálogo está en `/`. Los nombres sin espacios conservan `/projects/{nombre}` con `encodeURIComponent`. Los nombres con espacios usan `/projects/{id}/{slug}`: el slug tiene minúsculas ASCII y guiones (o `proyecto` si queda vacío), y el ID evita colisiones sin cambiar el nombre almacenado ni migrar datos. Por ejemplo, «Mi proyecto» con ID 7 usa `/projects/7/mi-proyecto`. Los enlaces heredados por nombre exacto siguen abriendo el proyecto y se normalizan mediante replace conservando query y fragmento. Los enlaces admiten nueva pestaña, recarga y Atrás/Adelante; iniciar sesión conserva el destino. Un nombre heredado inexistente, inválido o ambiguo, o un ID de ruta inválido/inexistente, muestra un error sin elegir otro proyecto. Un enlace con ID y slug antiguo se corrige al nombre vigente; no se guardan alias históricos de nombres tras renombrar. La pestaña se refleja en `?tab=history|goals|milestones|notes|document|handoffs` (Historial, Tareas, Hitos, Notas, Resumen y Relevos). Los enlaces directos, recarga y Atrás/Adelante restauran la selección, también después del login. Sin parámetro se abre Historial, u Tareas en proyectos sin repositorio. Pestañas desconocidas/vacías, duplicadas o Historial en un proyecto sin repositorio se normalizan mediante replaceState al valor permitido, sin crear otra entrada de historial. Cambiar pestaña conserva otros parámetros y el fragmento; abrir otro proyecto vuelve a su pestaña predeterminada. La vista de Tareas deriva de `view=list|kanban`: se restaura con enlaces directos, recarga y Atrás/Adelante. Sin `view` se usa Lista sin reescribir los enlaces limpios; los valores explícitos vacíos/desconocidos se normalizan a `list` mediante replaceState. En duplicados se interpreta el primer valor (igual que `tab`), y se conserva una sola entrada normalizada. Elegir vista escribe también `tab=goals`; reseleccionar la vista actual no duplica el historial. La vista se conserva al visitar otras pestañas del mismo proyecto, junto a parámetros ajenos y fragmento; abrir otro proyecto empieza con Lista. El contexto temporal de Añadir nota no se serializa ni se restaura con Atrás/Adelante. La API sigue usando sus identificadores numéricos. Solo el espacio `/projects` recibe el HTML de la SPA; API y archivos ausentes conservan sus 404.

## Relevos para continuar en otro equipo

La pestaña **Relevos** permite guardar contexto estructurado por proyecto, con objetivo
opcional y notas relevantes seleccionadas explícitamente. Muestra el último y conserva
el historial inmutable de contenido; fecha UTC del servidor, autor y estado Git declarados,
pruebas/evidencias y desconocidos explícitos. Guardar no cambia objetivos ni concede permisos.
Funciona también sin repositorio y no transfiere código local.

API de lectura/alta con Bearer y sesión humana, migración aditiva `0013`, snapshots de
referencias resistentes a borrado/reutilización de IDs y copias JSON v1 compatibles con
formatos anteriores. Contrato completo, límites, decisión frente a reutilizar notas y
lectura para agentes en [docs/handoffs.md](docs/handoffs.md). Incluye **Copiar contexto para continuar**, vista previa, copia y descarga Markdown con
fallback si falla el portapapeles. `GET /api/projects/P/context` ofrece a agentes autorizados
la misma instantánea/Markdown: último relevo, objetivo actual y snapshot, solo notas
explícitas, procedencia, fechas y carencias. No transfiere código ni concede permisos;
contrasta rama/SHA/cambios locales antes de continuar. Exportar no cambia datos.

## Notas Markdown

Puedes iniciar una nota ya enlazada mediante «Añadir nota» en el detalle de un commit seleccionado o en la tarjeta de un objetivo/hito (también en Kanban). Se abre la pestaña Notas con tipo y destino preseleccionados: solo falta escribir título/contenido y guardar. Abrir o cancelar el formulario no crea ninguna nota. Las nuevas notas manuales siguen disponibles sin enlace inicial.

Verificación de notas contextuales: 52 pruebas de navegador correctas, más integración real desde los tres orígenes contra API y Git en contenedor desechable. Sin migración ni cambios de datos existentes.

También se pueden vincular notas a objetivos: Notas → Nueva nota (o Editar nota) → Tipo de enlace: Objetivo → seleccionar un objetivo del proyecto. Funciona sin Git. Se valida que el objetivo pertenezca al mismo proyecto; si se elimina posteriormente, la nota conserva la referencia y se puede seguir editando o quitar el enlace.

Verificado para esta ampliación: 128 pruebas backend, 49 de navegador y una integración de escritura real adicional con recarga/persistencia. Migración a esquema `0006` aplicada con copia previa en `/data/pre-goal-notes.sqlite3`; proyectos, objetivos, hitos y notas comparados íntegramente y conservados. Contenedor habitual healthy, pruebas de escritura realizadas solo en contenedor desechable eliminado después.

La pestaña Notas permite crear, editar, previsualizar y borrar notas locales, con título y fechas de creación/edición. El contenido se conserva como Markdown en SQLite. Las imágenes incrustadas no se cargan y el HTML arbitrario no se ejecuta; tampoco se permiten enlaces JavaScript. Los enlaces web normales requieren una acción explícita del usuario.

Cada nota puede tener una referencia opcional a un commit (SHA completo de 40 caracteres), una rama existente o un hito del mismo proyecto. La referencia se comprueba al asociarla; si después desaparece de Git o se borra el hito, la nota y el texto de la referencia se conservan. Se puede editar el contenido sin volver a validar una referencia sin cambios, o quitar el enlace. No se escribe en GitHub. Las notas sin referencia funcionan aunque Git no esté disponible.

Título obligatorio, hasta 200 caracteres; contenido hasta 100 000 caracteres. API: `GET/POST /api/projects/{id}/notes` y `PATCH/DELETE /api/projects/{id}/notes/{note_id}`. `PATCH` es parcial; enviar `link_type: null` elimina la referencia. Las rutas respetan la autenticación y aíslan cada proyecto.

## Objetivos e hitos

Dentro de cada proyecto, la planificación es local y no crea issues, releases ni tags en GitHub. Se puede trabajar en objetivos e hitos aunque falle la sincronización de Git.

- Objetivos: título, descripción, estado pendiente/en curso/hecho, fecha objetivo opcional e hito opcional.
- **Commit final (opcional)**: referencia declarada `completion_commit_sha`, SHA completo de 40 caracteres hexadecimales minúsculos o `null`. La UI solo permite editarla en objetivos completados (`status: done`); alta y PATCH con SHA no nulo requieren ese estado efectivo (también se permite enviar estado y SHA juntos). Disponible en lectura; se rechazan URLs, abreviaturas, mayúsculas y espacios sin normalizarlos. No se consulta Git ni se exige sincronización: puede referenciar un commit más reciente que la caché. Guardar la referencia no completa ni acepta el objetivo; reabrir o editar otros campos la conserva. `null` explícito (vaciar el campo en la UI) la elimina.
- Lista, Kanban y los objetivos visibles del Resumen/descarga Markdown muestran la referencia como **declarada, no verificada en Git**. Solo se crea enlace externo seguro al commit cuando la URL del repositorio GitHub del proyecto es válida; sin repositorio se muestra el SHA como texto. No se amplía qué elementos incluye el Resumen.
- Migración aditiva `0014` desde `0013`: campo nullable sin backfill, sin inferir HEAD ni fechas. Copias JSON v1 y snapshots de objetivos en relevos conservan el SHA; las copias/snapshots antiguos sin ese campo siguen siendo importables como desconocido/null. El paquete de contexto incluye la referencia actual y la histórica de su snapshot por separado. Un lector antiguo estricto no acepta necesariamente copias nuevas. La vista Kanban permite cambiar el estado mediante controles accesibles; no requiere arrastrar tarjetas.
- Por defecto, Lista ordena primero En curso, después Pendientes y al final Completados. Dentro de cada estado se muestran primero los más recientes por fecha de creación UTC; Kanban aplica ese mismo orden dentro de cada columna; sus columnas siguen En curso, Pendientes y Completados. Las altas y los cambios de estado reordenan las tarjetas tras guardar, sin alterar su fecha de creación.
- Los nuevos objetivos reciben `created_at` del servidor (solo lectura). Los objetivos históricos sin fecha conservan `null`: no se inventa una fecha de migración. Dentro de cada estado, las fechas desconocidas quedan después de las conocidas y se ordenan por ID descendente, que también resuelve empates. Las copias nuevas conservan la fecha y las antiguas siguen admitiéndose sin ella.
- Las descripciones de objetivos se muestran plegadas en Lista y Kanban. «Descripción» permite abrirlas y cerrarlas de forma independiente, también con Enter/Espacio. El texto se conserva completo para editarlo; los objetivos sin descripción no muestran el desplegable. El plegado es local a la vista y no se guarda en el servidor.
- Hitos: versión (por ejemplo `v1.0`), descripción, fecha opcional y vínculo opcional a un tag ya descargado de Git.
- El progreso del hito es el porcentaje de sus objetivos hechos. Sin objetivos, es 0 %. Cambiar estados, reasignar o borrar objetivos recalcula el progreso.
- Eliminar un hito conserva sus objetivos, que quedan sin hito. Las eliminaciones se confirman en la interfaz.
- Las versiones son únicas dentro de cada proyecto, distinguiendo mayúsculas/minúsculas. Objetivos e hitos de distintos proyectos no se pueden vincular.
- El selector de tags requiere una sincronización Git correcta. No es necesario elegir tag para guardar un hito. Si un tag desaparece después de Git, el texto del vínculo se conserva: no se elimina la planificación.
- Fechas sin hora en formato `YYYY-MM-DD`; título y versión hasta 200 caracteres, descripciones hasta 20 000. Se rechazan títulos/versiones vacíos o estados desconocidos.

API: `GET/POST /api/projects/{id}/goals` y `/milestones`; `PATCH/DELETE` sobre el identificador del objetivo o hito correspondiente. `GET /api/projects/{id}/tags` lista los tags locales. `PATCH` modifica solo los campos enviados; `null` elimina fechas o enlaces opcionales. `DELETE` correcto devuelve 204, sin cuerpo. Todas estas rutas respetan la autenticación configurada.


### Orden de objetivos por proyecto

El selector **Orden de objetivos** ofrece creación ascendente/descendente, alfabético A–Z/Z–A y Manual. Lista y Kanban mantienen los grupos **En curso → Pendientes → Completados**. Las fechas desconocidas siguen siendo `null` y quedan después de las conocidas en ambos sentidos; los empates y fechas desconocidas se resuelven por ID en el sentido elegido. El orden alfabético no distingue mayúsculas/minúsculas y usa el ID para resolver empates.

**Manual** parte de la disposición automática visible; los botones **Subir/Bajar** permiten mover por teclado dentro del mismo estado, sin arrastrar. Activar cualquier modo automático borra la disposición manual persistida: volver a Manual no recupera la anterior. Los objetivos nuevos que aún no tienen posición aparecen al final de su estado. Los cambios de estado conservan la posición relativa almacenada, dentro de los grupos obligatorios.

El modo y la disposición se guardan en SQLite por proyecto (migración aditiva `0011`), no solo en este navegador. `GET /api/projects/{id}/goal-order` devuelve `mode`, `revision` y `goal_ids`; `PUT` requiere `mode` y la última `revision`. Solo Manual admite `goal_ids`, que debe contener exactamente todos los objetivos del proyecto, sin duplicados: no se aceptan listas parciales procedentes de filtros ni objetivos ajenos. Los conflictos devuelven 409 sin sobrescribir el orden; **Actualizar planificación** permite recuperar la versión vigente. Las copias JSON incluyen el modo de orden y la disposición manual por proyecto. Al importar se remapean los IDs de los objetivos; los proyectos ya existentes se omiten sin cambiar su orden. Las copias antiguas sin esta información siguen admitiéndose y usan el orden predeterminado. La revisión de concurrencia comienza de nuevo en el proyecto importado; no se restaura desde la copia.

Prueba focalizada de interfaz/API real: `frontend/tests/goal-ordering.spec.ts`, con `PLAYWRIGHT_GOAL_ORDER_WRITE=1` y origen desechable explícito (nunca puerto 8080). Requiere dos proyectos de prueba `ordering-one`/`ordering-two` con IDs 1/2 y sin objetivos; no debe ejecutarse contra datos habituales.

## Ejecutar

El filtro de ramas conserva un desplegable compacto, cerrado por defecto, con casillas para seleccionar varias ramas sin Ctrl/⌘. Muestra el nombre de una rama o el número de seleccionadas; se cierra con Escape, al salir con Tab o al pulsar fuera. «Todas las ramas» es exclusiva y restablece el historial completo; main/master aparecen inmediatamente después. Al elegir varias se muestra la unión del historial alcanzable desde esas ramas, sin duplicar commits compartidos. API: repetir `branch`, por ejemplo `?branch=main&branch=feature%2Fx`; máximo 100 ramas existentes por petición. Verificado con 129 pruebas backend, 65 de navegador e integración API/Git real de la unión de dos ramas en instancia desechable.

La pantalla inicial es el catálogo de proyectos, con lista compacta y cuadrícula opcional, búsqueda por nombre/cuenta, filtros de cuenta y estado de sincronización, y orden por nombre, creación en GitHub, último commit, incorporación o última sincronización. Las fechas se ordenan de más reciente a más antigua; las desconocidas quedan al final y los empates se resuelven por nombre. Vista/filtros/orden se conservan en este navegador. Abre un proyecto para usar historial, objetivos, hitos y notas a todo el ancho; «Volver a proyectos» regresa al catálogo conservando los filtros. «Añadir proyectos» sigue en la cabecera.

«Creado en GitHub» procede de `created_at` de la API de GitHub, no del primer commit ni de la incorporación local. «Último commit» es la fecha de confirmación (committer) más reciente entre los commits alcanzables desde las ramas y tags sincronizados, no la fecha de push ni la última sincronización. Ambas fechas se completan al sincronizar; los repositorios existentes las recibirán en la próxima sincronización automática o manual. Un fallo de la consulta de metadatos de GitHub no impide descargar Git ni borra una fecha de creación conocida; los repositorios vacíos carecen de fecha de último commit. Para privados se utiliza el `GITHUB_TOKEN` configurado. No se hacen consultas de red al ordenar el catálogo.

En el catálogo, «Sincronizar todos» pone en cola todos los proyectos, también los ocultos por los filtros. Muestra el número de proyectos pendientes o en curso y actualiza estados y fechas sin recargar ni perder la búsqueda. El botón permanece deshabilitado mientras hay trabajos pendientes; cada error de repositorio se muestra en su estado y puede reintentarse al terminar el lote. La sincronización al arrancar, la periódica y «Sincronizar todos» solo descargan los repositorios con un push posterior al ya descargado (según `pushed_at` de GitHub), empezando por los más recientes; si GitHub no informa la fecha, se descargan. «Sincronizar» dentro de un proyecto descarga siempre (útil, por ejemplo, para cambios en PR sin push). El historial ya descargado sigue visible mientras se actualiza. API autenticada: `POST /api/projects/sync` devuelve HTTP 202 y la lista actual de proyectos; la cola persistida admite más de 32 proyectos, con un único trabajador Git.

La barra de sincronización del catálogo muestra proyectos finalizados/total y porcentaje global, independientemente de los filtros, junto con correctos, errores y el repositorio en curso. Se actualiza con el sondeo existente y permanece al terminar. Un error cuenta como trabajo finalizado, no como sincronización correcta: el 100% puede indicar «Finalizada con errores». Es progreso por proyectos, no por bytes u objetos Git; al recargar se reconstruye desde los estados persistidos.

La pestaña «Resumen» reúne el proyecto en una única vista de lectura: hitos con descripción, fecha, tag y progreso; notas de cada hito; objetivos agrupados bajo su hito con estado, descripción, fecha y notas; objetivos sin hito y notas generales. Las notas de ramas aparecen en una sección adicional y las referencias a objetivos/hitos ya eliminados se conservan al final; las notas vinculadas a commits se excluyen. «Descargar Markdown» genera un único `.md` local, sin guardar duplicados en SQLite ni escribir en GitHub. «Actualizar resumen» vuelve a cargar los datos; al entrar de nuevo se obtiene la versión actual. Funciona sin sincronización Git y reutiliza el Markdown seguro de las notas (sin HTML ejecutable ni imágenes remotas); el archivo exportado conserva el Markdown original. Si alguna consulta falla, se ofrece reintentar en lugar de mostrar o descargar un documento parcial. La edición permanece en las pestañas Objetivos, Hitos y Notas.

El documento y su descarga omiten objetivos sin notas y secciones vacías, sin mensajes de relleno por sección. Un hito aparece únicamente si tiene notas propias o contiene un objetivo con notas (en este caso se conserva como contexto). «Objetivos sin hito» y «Notas generales» solo aparecen cuando tienen notas que mostrar. Si no hay ninguna nota relevante, se muestra un único aviso global. Este filtro no elimina ni modifica datos de planificación.

Requisitos: Docker Engine y Docker Compose v2 o posterior.

```sh
cd ~/Projects/project-viewer
mkdir -p backups
chmod 700 backups
# Linux con ACL: permite al UID 10001 del contenedor acceder sin abrir a otros usuarios.
setfacl -m u:10001:rwx,d:u:10001:rwx backups
docker compose up -d --build
curl --fail http://127.0.0.1:8080/api/health
```

Abrir http://127.0.0.1:8080. Por defecto no requiere contraseña y solo publica en localhost. El proceso del contenedor escucha en `0.0.0.0:8000` para que funcione el mapeo de puertos; el host publica únicamente `127.0.0.1:8080`.

### Desarrollo con recarga automática

El Compose normal conserva el despliegue de un solo contenedor. Para desarrollar con recarga de Python y compilación automática del frontend, usa únicamente el archivo de desarrollo:

```sh
docker compose -f docker-compose.dev.yml up
```

Abre http://127.0.0.1:8080. Los cambios de Python reinician Uvicorn; los cambios del frontend recompilan los archivos estáticos que sirve FastAPI, así que basta con recargar la página. El constructor instala las dependencias de Node al arrancar. Si cambian las dependencias del frontend, recréalo para ejecutar `npm ci` otra vez:

```sh
docker compose -f docker-compose.dev.yml up --force-recreate frontend-builder
```

Para detener el entorno de desarrollo y conservar los datos, usa los mismos archivos:

```sh
docker compose -f docker-compose.dev.yml down
```

Si cambian dependencias de Python o el `Dockerfile`, reconstruye la imagen en desarrollo con `docker compose -f docker-compose.dev.yml up --build`. El Compose normal se usa sin el archivo de desarrollo: `docker compose up`.

```sh
docker compose ps
docker compose logs --tail=100 app
docker compose down
```

`down` conserva el volumen. NO usar `down -v` salvo que se quiera borrar toda la información.

## Imagen automática con GitHub Actions

`.github/workflows/docker-image.yml` ejecuta las pruebas Python y Ruff y, si pasan, construye y publica la imagen en GitHub Container Registry en cada push a `main`. No requiere secretos personalizados: usa el `GITHUB_TOKEN` automático con permiso `packages: write`. Las políticas del repositorio u organización deben permitir publicar paquetes.

Para este repositorio se generan `ghcr.io/one-18/project-viewer:latest`, `ghcr.io/one-18/project-viewer:master` (compatibilidad) y `ghcr.io/one-18/project-viewer:sha-<SHA completo del commit>`. Las etiquetas `latest` y `master` cambian; para fijar una revisión usa la etiqueta SHA o el digest. La imagen se construye para `linux/amd64`. La visibilidad y el acceso de lectura del paquete se gestionan en GitHub Packages; no se cambian desde el workflow.

Publicar una imagen no actualiza el contenedor que ya está funcionando. El workflow solo se ejecutará cuando esté incluido en un push a `main`; añadirlo o hacer un commit local no publica nada. Para actualizar un despliegue con `latest`, hay que descargar la imagen nueva y recrear el servicio (en Portainer, volver a descargar la imagen al actualizar el stack).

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
| AGENT_TOKEN_HASHES | vacío | Hashes SHA256 en minúsculas separados por comas, sin espacios; acceso de agentes desactivado si está vacío |
| COOKIE_SECURE | false | Usar true únicamente con HTTPS |
| FORWARDED_ALLOW_IPS | 127.0.0.1 | IP del proxy de confianza vista por Uvicorn; no usar `*` |
| GITHUB_TOKEN | vacío | Token de solo lectura para repositorios privados |
| SYNC_INTERVAL_SECONDS | 900 | Intervalo de sincronización; mínimo 10 segundos |
| BACKUPS_PATH | ./backups | Carpeta del host montada en `/backups`; debe existir y permitir acceso al UID 10001 |

El directorio interno de datos es `/data`. SQLite reside en `/data/project-viewer.sqlite3`; `/data/repos` almacena los repositorios bare, sin directorio de trabajo. Ambos están en el volumen nombrado `project_data` (Compose añade el prefijo de proyecto). El historial completo se descarga: vigilar el espacio disponible para repositorios grandes.

### Exportación e importación en el servidor

Abre «Copias de seguridad» en la cabecera. El panel está oculto inicialmente. «Exportar copia» guarda un JSON versionado en `/backups` y muestra únicamente el nombre del archivo: no se descarga al navegador. Incluye todos los proyectos, hitos, objetivos y notas (también las de commits), pero no sesiones, contraseñas, tokens ni repositorios Git clonados. Estas copias contienen datos privados sin cifrar: protege la carpeta, el acceso al servidor y las copias externas.

Para importar una copia de otra instalación, un administrador debe colocar el archivo JSON en la carpeta del servidor montada como `/backups`, con permisos de lectura para UID 10001. No existe subida de archivos ni campo para rutas arbitrarias. Pulsa «Actualizar archivos», selecciona una copia, «Analizar importación», revisa los recuentos y confirma explícitamente. Cancelar no importa datos.

La importación es aditiva: si la URL de un repositorio ya existe, se omite ese proyecto completo junto con sus hitos, objetivos y notas. No fusiona ni sobrescribe registros existentes. Los proyectos nuevos reciben identificadores locales nuevos, conservan las relaciones entre objetivos/hitos/notas y quedan pendientes de sincronización con GitHub. Las notas cuyo objetivo o hito ya no existe se conservan como notas generales, sin enlazarlas accidentalmente a un identificador ajeno. Una copia de hace tiempo no recuperará notas eliminadas de un proyecto que siga existiendo: este modo no es una restauración destructiva.

Compose monta `${BACKUPS_PATH:-./backups}` en `/backups`, fuera del volumen de datos. No crea la carpeta automáticamente para evitar que Docker la deje propiedad de root. No uses permisos 777. Si no dispones de ACL, configura propietario/grupo o permisos equivalentes para UID 10001 antes de iniciar. Las exportaciones son privadas al usuario del contenedor; usa acceso administrativo local para trasladarlas entre servidores. No se publican como archivos estáticos ni se devuelve su contenido por la API.

Las operaciones de copia usan la misma autenticación y protección de origen que el resto de la app. La lectura se restringe a archivos JSON regulares de `/backups`; se rechazan rutas externas, enlaces simbólicos y archivos demasiado grandes. El análisis valida el formato y las referencias antes de escribir; la confirmación caduca y deja de ser válida si cambia el archivo. La importación se realiza en una transacción, sin ejecutar instrucciones del archivo. Mantén contraseña o acceso de red restringido: sin autenticación cualquier cliente autorizado por la red puede iniciar estas operaciones.

### Repositorios públicos y privados

#### Explorar todos los repositorios de una cuenta

El formulario de alta y «Explorar mi GitHub» están ocultos por defecto. Se abren con «Añadir proyectos» en la cabecera, junto al cambio de tema y cierre de sesión; el mismo botón vuelve a ocultarlos. Al abrir se enfoca la URL. La vista normal conserva solo el trabajo del proyecto; al recargar el panel vuelve a estar cerrado. La confirmación de importación pendiente se descarta al ocultarlo.

También puedes pegar directamente `https://github.com/cuenta` en el formulario de alta. Al pulsar «Añadir proyecto» se analizan TODAS las páginas de repositorios de ese propietario, sin crear proyectos todavía. Aparece una confirmación con el listado, total, privados visibles, nuevos y ya añadidos. Solo «Confirmar importación» registra los nuevos y pone las descargas en cola; «Cancelar» no añade nada. Los duplicados se omiten. Una URL `https://github.com/cuenta/repositorio` mantiene el alta individual.

Se combinan los repositorios públicos de la cuenta indicada con los privados de ese mismo propietario accesibles al token. No se importan repositorios de otros propietarios por ser colaborador. Sin token solo se ven públicos; ningún token permite descubrir privados sin autorización. Una cuenta puede ser de usuario u organización. Si falla una página, no se ofrece una importación parcial. Para limitar recursos se enumeran como máximo 100 páginas por fuente (50 por página), con presupuesto de 120 segundos más la petición en curso; al alcanzar un límite se aborta sin crear proyectos.

La confirmación representa una instantánea, caduca a los diez minutos y solo sirve una vez. Se conserva en memoria (máximo ocho pendientes); reiniciar la aplicación requiere volver a analizar. Las nuevas altas posteriores al análisis no se incorporan sin una nueva confirmación. La importación no espera a descargar los clones: la cola los sincroniza progresivamente, incluidos los posteriores a los primeros 32. Esto puede consumir bastante disco/red; revisa el listado antes de confirmar.

Validación de importación por cuenta: 127 pruebas backend y 46 de navegador correctas (cinco integraciones anteriores omitidas en esa ejecución). Además se ejecutó la nueva integración real con `octocat` en un contenedor desechable: ocho repositorios públicos analizados, cancelación sin altas, confirmación con ocho altas y repetición con cero altas/ocho omitidos. Los privados y paginación se comprobaron mediante respuestas API simuladas, sin token real. Imagen construida, Ruff correcto e instancia habitual healthy; datos de proyectos/objetivos/hitos/notas comparados con copia previa y preservados. Copia SQLite preventiva en `/data/pre-account-import.sqlite3`; no hubo migración ni importación de prueba en la instancia habitual. Contenedor desechable eliminado.

El botón «Explorar mi GitHub» utiliza el token global configurado en el servidor para listar los repositorios de su cuenta. Por defecto muestra los privados propios; permite mostrar también públicos o ampliar a repositorios accesibles como colaborador y por organización. Los resultados se recorren con páginas de 50 repositorios; el filtro de nombre actúa sobre la página actual. No se presenta un total inventado ni se descarga nada al abrir la lista. Pulsa «Añadir» en los repositorios que quieras gestionar: solo esos se clonan y sincronizan; los ya añadidos se identifican.

Configuración recomendada para TODOS los privados propios:

1. En GitHub: Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token.
2. Resource owner: tu cuenta. Repository access: All repositories. Añadir permiso de repositorio Contents: Read-only; Metadata de lectura se incluye como requisito. Configurar una caducidad adecuada.
3. Guardar el valor únicamente en el `.env` local de esta aplicación, variable `GITHUB_TOKEN`, con permisos 600. No pegarlo en el chat, URLs ni formularios de la app.
4. Ejecutar `docker compose up -d --force-recreate app` para cargar el token y abrir «Explorar mi GitHub».

Un fine-grained token se limita a un único propietario (usuario u organización). «Todos los accesibles» significa todos los autorizados por ese token, no eludir esa restricción. Los repositorios de organizaciones pueden requerir aprobación o SSO; los escenarios de colaboración pueden tener limitaciones de tipo de token. No es necesario conceder escritura para repositorios propios. La aplicación no crea/modifica repositorios remotos.

El token se usa solo desde el backend, mediante Authorization para la API GitHub y askpass para Git. No se envía al navegador, no se guarda en SQLite y no se incluyen errores de GitHub en bruto. Las consultas tienen límite de tamaño/tiempo, no siguen redirecciones y no se permiten consultas simultáneas ilimitadas. El listado no confirma acceso Contents: el permiso de lectura del historial se comprueba al sincronizar el repositorio elegido.

Sin token, el explorador explica cómo configurarlo; el alta manual de repositorios públicos sigue disponible. Un listado vacío puede significar que no hay repositorios en ese filtro o que el token no tiene autorización suficiente. GitHub no permite descubrir privados de una cuenta ajena sin acceso.

API autenticada: `GET /api/github/repos?page=1&private_only=true&affiliation=owner`. `has_more` indica otra página, no un total. Alcance ampliado: `affiliation=owner,collaborator,organization_member`.

Referencias oficiales: https://docs.github.com/en/rest/repos/repos#list-repositories-for-the-authenticated-user y https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens .

Validación del explorador: 122 pruebas de backend y 39 de navegador correctas (cinco integraciones optativas omitidas). API GitHub simulada en tests para paginación, permisos, errores sin fuga del token e importación selectiva; compilación Docker/TypeScript y Ruff correctos. Instancia habitual actualizada y healthy sin migración de esquema, recuentos de datos conservados. No se ha leído ni usado un token real del usuario: queda pendiente validar el listado privado real tras configurarlo localmente.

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

### Acceso de agentes (lectura y escritura)

Funciona también con contraseña: cada agente envía una cabecera Authorization con esquema Bearer y su secreto en cada petición. El servidor conserva solo su hash SHA256, nunca el secreto. `AGENT_TOKEN_HASHES` admite varios hashes de 64 caracteres hexadecimales en minúsculas, separados por comas **sin espacios**; vacío desactiva este acceso. Una entrada mal formada impide el arranque sin mostrar su valor.

El token permite leer y escribir planificación y notas de todos los proyectos; no hay tokens separados de solo lectura ni permisos por proyecto. Se admiten únicamente estas rutas y métodos exactos:

| Método | Rutas |
|---|---|
| `GET` | `/api/projects`, `/api/projects/{id}`, `/api/projects/{id}/goals`, `/milestones`, `/notes` y `/goal-order` (estos cuatro sufijos bajo el mismo proyecto) |
| `POST` | `/api/projects/{id}/goals`, `/api/projects/{id}/milestones`, `/api/projects/{id}/notes` |
| `PATCH` | `/api/projects/{id}/goals/{goal_id}`, `/api/projects/{id}/milestones/{milestone_id}`, `/api/projects/{id}/notes/{note_id}` |
| `PUT` | `/api/projects/{id}/goal-order` |

Todos los IDs deben ser enteros positivos sin ceros iniciales. Se puede consultar el texto completo y crear/editar objetivos, hitos y notas, incluido el estado del objetivo, además de guardar su orden. El token no autoriza borrados, altas de proyectos, sincronización, copias de seguridad, GitHub, grafo, commits, tags, rutas codificadas ni variantes con barra final. Conserva las validaciones de los recursos y la protección de origen. Una credencial explícita inválida no recurre a la cookie ni al modo sin contraseña. El token no crea sesiones ni permite iniciar/cerrar sesión. `/api/session` sigue describiendo exclusivamente la sesión humana o el modo abierto, no valida el token de agente.

**Migración desde la configuración anterior:** sustituye `AGENT_READ_TOKEN_HASHES` por `AGENT_TOKEN_HASHES` en el stack o `.env`, conservando los mismos hashes, y recrea el contenedor. No necesitas generar secretos nuevos. La variable antigua deja de habilitar tokens: no se convierte silenciosamente en un alias. Al configurar los hashes en la variable nueva, los tokens correspondientes adquieren los permisos de escritura anteriores. El agente debe seguir solicitando autorización humana para las acciones que lo requieran; que la API permita cambiar un estado no equivale a aceptar automáticamente un objetivo.

Ejemplo de generación **para ejecutar localmente cuando se decida configurar un agente**, no durante las pruebas ni en un chat compartido:

```sh
python -c 'import hashlib,secrets; t=secrets.token_urlsafe(32); print("Secreto (solo para el agente):", t); print("Hash (para el servidor):", hashlib.sha256(t.encode()).hexdigest())'
```

Genera un secreto distinto por agente y entrégalo por un canal privado, guardado en su almacén de credenciales; no en código, URL, argumentos de órdenes ni registros. El ejemplo imprime el secreto: ejecútalo solo en una terminal privada, no grabada. Guarda únicamente los hashes en la configuración privada del servidor, variable `AGENT_TOKEN_HASHES`; no uses el hash como Bearer. No reutilices `GITHUB_TOKEN` ni una contraseña humana. Usa **HTTPS** para acceso remoto: el hash almacenado no protege el secreto ni los datos durante el transporte. No registres la cabecera `Authorization` en agentes o proxies.

Para rotar, añade el hash nuevo, recrea el contenedor con `docker compose up -d --force-recreate app`, cambia la credencial del agente y retira el hash anterior recreando otra vez. Para revocar un agente, elimina su hash y recrea; dejar la variable vacía revoca todos. No hay migración ni tokens en SQLite. Sin contraseña y sin cabecera de autorización se conserva el acceso abierto habitual: estos tokens no sustituyen la contraseña ni el control de red.

Pruebas aisladas: `uv run --no-sync python -m pytest tests/test_agent_read_access.py tests/test_auth.py -q`.

### Acceso remoto

No se configura exposición LAN ni Internet. Para acceso remoto se recomienda un proxy HTTPS, con contraseña y `COOKIE_SECURE=true`. El proxy debe preservar `Host` y enviar `X-Forwarded-Proto`. La imagen activa `--proxy-headers`, pero Uvicorn solo confía en las direcciones de `FORWARDED_ALLOW_IPS` (por defecto `127.0.0.1`); nunca usar `*`. Configurar la IP de origen del proxy tal como la ve el contenedor, no necesariamente su IP interna Docker. Por ejemplo, si el proxy llega desde `192.168.1.62`, establecer `FORWARDED_ALLOW_IPS=192.168.1.62` en el entorno del servicio (Compose o Portainer) y recrearlo. No requiere sustituir el comando de la imagen. Mantener el puerto en loopback si el proxy es local o restringir su acceso al proxy si está en otra máquina. El control de origen sigue comparando el origen público correcto; no se desactiva para resolver errores 403.

En HTTP, contraseña y contenido viajan sin cifrar. No publicar sin autenticación en una red no confiable.

## Probar esta fase

En el navegador:

1. Añadir un repositorio público pequeño y esperar a que termine la sincronización.
2. Cambiar de tema, recargar y comprobar que se conserva.
3. Reducir a tamaño móvil; no debe haber desplazamiento horizontal.
4. Opcionalmente activar contraseña, probar una incorrecta, entrar y cerrar sesión.
5. Seleccionar una rama y un commit; comprobar autor, fecha, mensaje y archivos cambiados.
6. Comprobar tags y merges en un repositorio que los contenga; pulsar sincronizar y verificar que vuelve al estado listo.
7. Crear un hito `v1.0` y dos objetivos vinculados. Marcar uno como hecho y comprobar progreso del 50 %; marcar el segundo y comprobar 100 %.
8. Alternar lista/Kanban y comprobar fechas y estados. Editar un objetivo y recargar: debe persistir.
9. Eliminar el hito tras confirmar y verificar que los objetivos siguen existiendo, sin hito.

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

### Validación de la fase (c), equipo omarchy

- 102 pruebas de backend correctas y Ruff sin errores. Incluyen validaciones, aislamiento por proyecto, progreso, vínculos a tags, desasociación, persistencia y migraciones desde fases anteriores.
- 30 pruebas de navegador correctas contra la imagen construida (cuatro integraciones optativas omitidas en la suite ordinaria). Además pasaron por separado la lectura de Git real y el CRUD de planificación real: crear/editar/borrar hito y objetivo, vínculo a tag existente, cambio de estado, progreso al 100 % y conservación del objetivo al borrar su hito.
- Compilación TypeScript/Vite y smoke de contenedor sin root correctos. Pruebas de escritura realizadas únicamente en instancia desechable, luego eliminada.
- Instancia habitual actualizada a esquema `0004` y healthy. Metadatos de proyectos comparados con copia SQLite anterior: conservados. Sin objetivos/hitos de prueba en datos del usuario y sin infracciones de claves foráneas.
- Copia preventiva realizada mediante SQLite backup en `/data/pre-phase-c.sqlite3`, dentro del mismo volumen de la aplicación. Es una copia previa a la migración, no sustituye un backup externo.
- Pendiente únicamente la fase (d), notas Markdown. Sin remoto Git ni push.

Integración de planificación opcional (solo contra instancia desechable con un proyecto ya añadido):

```sh
cd frontend
PLAYWRIGHT_BASE_URL=http://127.0.0.1:18080 PLAYWRIGHT_PLANNING_PROJECT_ID=1 PLAYWRIGHT_PLANNING_WRITE=1 npm test -- --grep 'CRUD real'
```

Esta prueba crea y borra sus propios objetivos/hitos; rechaza el puerto habitual 8080. El proyecto debe tener el repositorio sincronizado para comprobar también tags existentes.

### Validación de la fase (d), equipo omarchy

- 113 pruebas de backend correctas, Ruff y compilación TypeScript/Vite correctos. Imagen construida con `npm ci` sin vulnerabilidades reportadas por npm en esa ejecución.
- 34 pruebas de navegador correctas y cinco integraciones optativas omitidas en la suite ordinaria. Ejecutadas por separado y correctas: CRUD real de notas desde el navegador y lectura de Git real.
- Referencias a commit, rama e hito verificadas contra API y repositorio reales en contenedor desechable. Nota conservada y editable tras borrar su hito. HTML/JavaScript e imágenes remotas cubiertos por pruebas de navegador.
- Smoke del contenedor correcto. Instancia habitual healthy con esquema `0005`; proyectos, objetivos e hitos comparados íntegramente con la copia previa y conservados. Sin notas de prueba en datos del usuario; contenedor desechable eliminado.
- Copia previa en `/data/pre-phase-d.sqlite3`, dentro del volumen. No sustituye una copia externa. Al verificar la entrega, `origin` apunta a `https://github.com/ONE-18/project-viewer.git`; el agente no lo ha modificado ni ha realizado push. El MVP de las cuatro fases queda implementado; sigue pendiente la comprobación con un repositorio privado y token real del usuario.

Para probar notas: abrir el proyecto, pestaña Notas, crear una nota con `# Título` y `**negrita**`, comprobar la vista previa, guardar, editar y recargar. Probar el enlace opcional a una rama existente, SHA completo o hito. El borrado requiere confirmación.

Integración de escritura opcional, exclusivamente en instancia desechable:

```sh
cd frontend
PLAYWRIGHT_BASE_URL=http://127.0.0.1:18080 PLAYWRIGHT_NOTES_PROJECT_ID=1 PLAYWRIGHT_NOTES_WRITE=1 npm test -- --grep 'CRUD real de notas'
```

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

### Tablas Markdown (GFM)

Las notas, su vista previa y los demás contenidos que usan el renderizador Markdown compartido admiten tablas GitHub Flavored Markdown. Es necesaria una fila de separación entre encabezado y datos; `:---`, `---:` y `:---:` alinean las columnas a izquierda, derecha y centro. Para escribir una barra vertical dentro de una celda, escápala con una barra inversa. Los bloques de código se conservan como código, no se convierten en tablas.

```markdown
| Nombre | Cantidad |
| :--- | ---: |
| Elemento | 12 |
```

Las tablas anchas se desplazan horizontalmente dentro de su propio contenedor, que admite foco de teclado, sin ensanchar la página. El Markdown original no se modifica al visualizarlo ni editarlo. Se mantienen HTML arbitrario deshabilitado, filtrado de enlaces e imágenes remotas bloqueadas. El soporte GFM también reconoce sintaxis como tareas y tachado, sin habilitar HTML.
