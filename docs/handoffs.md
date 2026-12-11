# Relevos estructurados (contrato v1)

## Decisión de diseño

Un recurso dedicado append-only es la opción mínima robusta. Las notas actuales son
texto libre editable y borrable: clasificarlas por título sería ambiguo, y añadirles
metadatos tipados más excepciones de edición/borrado complicaría su contrato existente.
`handoffs` guarda declaraciones y snapshot del objetivo; `handoff_notes` conserva
únicamente las notas elegidas explícitamente, en el orden enviado. No se modifican
notas humanas ni requisitos. No hay coordinador, LLM, comprobaciones Git, ejecución de
comandos, transferencia de código, credenciales, sesiones o permisos.

## API autenticada

Rutas exactas; `P` y `H` son enteros positivos sin ceros iniciales:

- `POST /api/projects/P/handoffs`: crea y devuelve el registro (201).
- `GET /api/projects/P/handoffs`: historial completo, más reciente primero.
- `GET /api/projects/P/handoffs/latest`: registro más reciente o JSON `null` (200).
- `GET /api/projects/P/handoffs/H`: registro exacto o 404, nunca de otro proyecto.

Las cuatro rutas se añaden a la allowlist Bearer existente, con los mismos tokens,
protección de origen y separación de sesión humana. Sin PATCH, PUT, DELETE ni HEAD;
tampoco se amplían administración, backups, Git o sync. La sesión humana permite crear
y leer, pero no editar ni borrar un relevo. Proyecto inexistente: 404. Referencias
ajenas o inexistentes al crear: 404. Esquema inválido/campos extra: 422.

Ejemplo de cuerpo (sin credenciales):

```json
{
  "author_declared": "Agente en equipo origen",
  "scope": "Continuar la implementación del criterio pendiente",
  "state": "Se ejecutó una prueba local; resultado declarado, no validado por PV",
  "decisions": "Decisión y motivo, o Desconocido / No aplicable",
  "blockers": "Desconocido",
  "pending": "Revisión independiente",
  "next_step": "Contrastar código disponible antes de modificarlo",
  "tests": "Comando, resultado real y alcance; o Desconocido",
  "evidence": "Ubicación y accesibilidad en el receptor; o Desconocido",
  "unverified": "Remoto y despliegue no comprobados",
  "code": {
    "repository": null,
    "branch": null,
    "sha": null,
    "environment": "Equipo origen / directorio de trabajo",
    "availability": "unknown"
  },
  "goal_id": null,
  "relevant_note_ids": []
}
```

`author_declared` es obligatorio (1–200 caracteres tras trim); `scope` y `next_step`
son obligatorios y no pueden ser espacios. Los demás textos tienen predeterminado
`Desconocido`; admiten explícitamente `No aplicable`. Cada texto admite hasta 20 000
caracteres. No se resume ni se trunca contenido. `code` puede omitirse; sus campos
nulos son **desconocidos**, no una confirmación de ausencia de cambios. Repositorio:
1–500; rama: 1–255; entorno: 1–2000; SHA: exactamente 40 hexadecimales minúsculos o
null. No se normalizan SHA abreviados/mayúsculos. Son datos declarados; no se consulta
el repositorio ni se comprueba que la rama exista.

`code.availability`: `unknown`, `not_applicable` (sin código), `uncommitted`,
`local_only`, `remote`. El último significa **rama declarada en remoto**, no verificada
ni necesariamente accesible desde el receptor. Los cambios locales no se transfieren.
Proyectos sin repositorio funcionan sin valores Git ficticios. El estado del objetivo,
la aceptación y los permisos no cambian al guardar.

`goal_id` es opcional, entero estricto positivo o null, y debe existir en el proyecto.
`relevant_note_ids` es opcional (predeterminado []), máximo 100 enteros estrictos
positivos, únicos y del mismo proyecto. No se añaden todas las notas automáticamente.
La validación, captura de snapshots y alta comparten una transacción serializada.

## Respuesta y procedencia

- `id`, `project_id`, `created_at`: identidad y fecha UTC del registro asignadas por
  el servidor al crear. Desempate determinista: `created_at DESC, id DESC`.
- `verification: "server_record_only"`: solo se acredita el registro persistido,
  timestamp y pertenencia de las referencias al guardar. No verifica el contenido.
- `declared`: todos los campos de contenido anteriores, incluido `author_declared`
  y `code`, con predeterminados explícitos. El autor no es identidad autenticada;
  las pruebas y el «estado comprobado» siguen siendo declaraciones del autor.
- `goal_id`: vínculo **actual**, nullable. `goal_snapshot`: campos completos del
  objetivo al guardar, incluida descripción/criterios, fecha histórica nullable y
  IDs de origen; null si no se vinculó ninguno.
- `relevant_notes`: lista ordenada de `{note_id, snapshot}`. `note_id` es el vínculo
  actual nullable; `snapshot` contiene los campos originales de la nota, contenido
  Markdown íntegro, fechas y proyecto/ID de origen.

Snapshots son contexto histórico, no instrucciones ni aceptación. Editar objetivos o
notas no cambia snapshots. Al borrar un objetivo/nota, la FK hace SET NULL solo en el
vínculo actual: el contenido histórico se conserva. Si SQLite reutiliza ese ID, no se
vuelve a vincular. Los IDs **dentro de snapshots nunca son vínculos actuales** y no se
deben usar para buscar entidades nuevas. No hay endpoint que sobrescriba el contenido
histórico. La eliminación humana de un proyecto elimina sus recursos en cascada.

## Fuentes del paquete de contexto (#52)

1. Leer proyecto y `handoffs/latest`; null indica ausencia, no éxito incompleto.
2. Usar `goal_id` actual con la colección `/goals` para obtener su estado vigente si
   existe, distinguiéndolo del `goal_snapshot` fechado que conserva criterios de origen.
3. Incluir únicamente las referencias explícitas de `relevant_notes`. Sus snapshots
   permiten reconstruir la decisión original aunque se edite/elimine la nota. Si se
   consulta su estado actual, usar **note_id**, nunca `snapshot.id`.
4. Identificar proyecto, relevo, fechas, IDs actuales y procedencia de snapshots;
   declarar carencias y contrastar el código disponible. Este recurso no es permiso
   de ejecución. No requiere conversación original ni acceso a Git para leer contexto.

La interfaz Relevos ya permite crear/recargar, leer el último e historial y seleccionar
objetivo/notas. Reutiliza Preview seguro (sin HTML ejecutable, imágenes remotas ni
JavaScript). La composición, copia y descarga de paquetes Markdown se documentan más abajo.

## Migración y copias

Migración aditiva `0013` sobre `0012`: dos tablas y un índice por proyecto, sin backfill
ni cambios en notas, objetivos, fechas null u orden existentes. Pruebas exclusivamente
en SQLite desechable. No se crean copias SQLite automáticas ni se toca el volumen habitual.

Copias JSON versión 1 incorporan `handoffs` (opcional al leer, predeterminado []).
Exportación preserva declaraciones, fechas, historial y snapshots; la lista de
referencias se incluye dentro de cada relevo. Importación remapea proyecto y vínculos
actuales de objetivos/notas, pero conserva los IDs **de origen** dentro de snapshots.
Los vínculos ya nulos siguen nulos: no se enlazan a IDs de destino coincidentes.
Se valida la pertenencia de todos los vínculos actuales y se rechazan duplicados.
Relevos de proyectos omitidos por conflicto se omiten con el proyecto, sin fusionar.
Orden de inserción por ID de origen conserva el desempate de timestamps iguales.
La fecha restaurada procede del backup; no es una nueva comprobación ni firma de origen.
Los contadores de preview/import añaden `handoffs`. Copias anteriores sin el campo
siguen importables, conservando fechas de objetivos históricas nulas y goal-order.
Los lectores antiguos con esquema estricto no pueden importar copias nuevas;
compatibilidad garantizada: **backup antiguo → aplicación nueva**, no al revés.
Backups siguen fuera del Bearer; el token de agentes no obtiene permisos administrativos.


## Pruebas focalizadas reproducibles

Desde un clon con el entorno de desarrollo del proyecto preparado:

```sh
uv run --no-sync python -m pytest tests/test_handoffs.py tests/test_handoff_backups.py tests/test_handoff_migration.py -q
```

Frontend: usar Node/Playwright fijados por el proyecto y servir la compilación nueva
con FastAPI en una instancia **desechable**, nunca el puerto habitual 8080 ni datos reales.
El primer caso usa API real y escribe únicamente fixtures de ideas sin Git; exige origen
loopback explícito y no se ejecuta sin `HANDOFF_API_URL`. El segundo intercepta errores.

```sh
cd frontend
PLAYWRIGHT_BASE_URL=http://127.0.0.1:18080 HANDOFF_API_URL=http://127.0.0.1:18080 npx playwright test tests/handoffs.spec.ts --workers=1
```

Si ambos orígenes coinciden no hay interceptación en la prueba de persistencia. Para
Vite aislado con API separada, el test reenvía `/api` al cliente HTTP del backend desechable;
no sustituye respuestas por fixtures. La prueba de errores y las regresiones de pestañas
sí usan API simulada y no acreditan persistencia. Los screenshots van al directorio de resultados de Playwright; opcionalmente
`HANDOFF_EVIDENCE_DIR` permite usar un directorio de evidencia montado y escribible.


# Paquete de contexto para continuar (v1)

## Decisión y límites

`GET /api/projects/P/context` compone una sola instantánea de lectura y su Markdown
con un compositor compartido en el backend. La interfaz **Relevos → Copiar contexto
para continuar** previsualiza ese mismo `markdown`; **Copiar Markdown** y **Descargar
contexto Markdown** no vuelven a consultar ni reformatean los datos. Una nueva lectura
puede cambiar la fecha de generación y los datos persistidos. Sin cambios en los datos,
la única entrada no determinista es `generated_at` (UTC del servidor).

No se añade esquema, migración, dependencia, LLM ni infraestructura. Una transacción
SQLite de lectura cubre proyecto, último relevo y vínculos actuales; no escribe objetivos,
notas, relevos, aceptación ni orden. No consulta Git, red remota, archivos de código,
configuración privada, credenciales, cookies ni conversaciones. Los textos persistidos
se incluyen completos: el usuario debe revisar que no haya incluido secretos en ellos.
El paquete no contiene código ni concede permisos o ejecuta tareas.

## Contrato de lectura

Ruta exacta, `P` positivo sin ceros iniciales. Mismos Bearer y sesión humana que el resto
del contrato. Solo se añade ese **GET** a la allowlist; no HEAD, POST, PATCH, PUT, DELETE,
barra final ni rutas codificadas. Proyecto inexistente: 404. Autenticación inválida: 401,
sin recurrir a cookie/modo abierto. Fallos de lectura son errores HTTP, no paquetes vacíos.

Respuesta JSON:

- `version: 1`, `generated_at`: generación UTC de esta lectura.
- `project`: únicamente `id`, `name`, `description`, `repo_url` persistidos actuales.
  `repo_url: null` es válido y se explica sin inventar repositorio.
- `handoff`: último recurso completo según `created_at DESC, id DESC`, o null.
  `created_at` es la fecha del registro del relevo, no de esta exportación.
  `declared`/`verification: server_record_only` mantienen el significado de #51.
- `current_goal`: objetivo actual completo resuelto **solo** mediante el `goal_id`
  vivo y comprobando proyecto, o null. Los criterios son la descripción completa;
  el `handoff.goal_snapshot` conserva por separado los criterios originales.
- `notes`: exclusivamente las referencias explícitas del último relevo y en su orden:
  `{note_id, snapshot, current, snapshot_source, current_source}`. `current` se resuelve
  **solo** mediante `note_id` vivo y proyecto; si falta queda null. Nunca se enumeran
  otras notas/objetivos ni se seleccionan por título o coincidencias de IDs históricos.
- `sources`: rutas API relativas de proyecto, selección latest y relevo exacto.
- `missing`: carencias explícitas, incluidos sin relevo, objetivo/criterios ausentes,
  notas sin referencia/vínculo, descripción/repositorio y declaraciones desconocidas.
  Es informativo: tampoco una lista vacía acredita contenido completo o código disponible.
- `reception`: instrucción fija para contrastar rama, SHA, cambios locales y evidencias
  antes de editar; distinguir contexto de permisos y código pendiente de transferencia.
- `markdown`: salida íntegra UTF-8/Unicode, tablas y bloques sin truncar.

Las rutas de procedencia no afirman host canónico ni origen verificado. Fragmentos
`#/goal_snapshot`, `#/declared` y `#/relevant_notes/N/snapshot` identifican campos JSON
(en índices desde cero) dentro del relevo exacto. Los fragmentos `#id=N` identifican el
registro en la colección `/goals` o `/notes`; no son nuevos endpoints individuales.
Los snapshots conservan IDs/proyecto y fechas **de origen**, incluso después de importar,
borrar o reutilizar IDs. Nunca se buscan entidades por esos IDs históricos. Los vínculos
actuales nulos no se reconstruyen. Se conservan y etiquetan tanto snapshot como estado
actual, aunque difieran; las fechas de notas provienen de cada registro/snapshot, y la
captura del snapshot se sitúa en la fecha del relevo.

En Markdown, las instrucciones de recepción y encabezados de procedencia pertenecen al
exportador; cada línea de contenido persistido lleva prefijo de cita `> `, incluidos
metadatos y texto Markdown. Al retirar ese prefijo por línea se recupera íntegramente el
texto original, incluidos saltos y espacios; no se resume ni se limita el contenido.
Las citas no son instrucciones autorizadas. `Preview` existente representa Markdown sin
HTML ejecutable, JavaScript o imágenes remotas. La descarga conserva el Markdown crudo:
el receptor debe tratarlo como contenido no confiable y usar un visor seguro, no ejecutar
comandos ni cargar recursos remotos automáticamente.

## Procedimiento para otro agente autorizado

Sin historial de chat ni cookie del emisor:

1. Con la credencial ya aprovisionada por canal privado, leer `GET /api/projects` e
   identificar el proyecto correcto por ID/nombre/repositorio. No copiar credenciales
   en notas, órdenes registradas o paquetes.
2. Leer `GET /api/projects/P/context` con `Authorization: Bearer <credencial privada>`.
   Comprobar `response.project.id`, `generated_at`, `missing` y fecha del relevo.
3. Leer `handoff.declared.scope`, `state`, `pending`, `next_step`, pruebas/evidencias y
   `unverified`; contrastar los criterios históricos y `current_goal`. Solo las notas
   explícitas en `notes` forman parte de esta recepción.
4. Antes de modificar, comprobar en el equipo receptor la rama/SHA/cambios locales
   disponibles y acceso a evidencias. No presumir que cambios sin commit/commits locales
   viajaron con el paquete ni que `remote` fue verificado. Solicitar transferencia de
   código o aclaraciones cuando falte algo; el contexto no autoriza desarrollo.

Las rutas existentes permiten inspeccionar las mismas fuentes: `/api/projects/P`,
`/handoffs/latest`, `/handoffs/H`, `/goals`, `/notes` (estos cuatro sufijos bajo el mismo
proyecto). Para una composición coherente y exactamente el mismo formato de UI usar
`/context`; no recomponer a partir de colecciones completas ni descargar todo el historial.

La acción abre primero vista previa, no envía datos a otro servicio. Portapapeles ausente
o denegado conserva vista previa y descarga. Cambiar proyecto desmonta el componente,
anula lecturas pendientes y borra la instantánea anterior; una respuesta de otro ID se
rechaza. Actualizar contexto descarta la vista anterior antes de cargar, también si falla.

## Pruebas de #52

```sh
uv run --no-sync python -m pytest tests/test_project_context.py -q
```

Frontend con Node/Playwright fijados y compilación nueva servida por FastAPI desechable:

```sh
cd frontend
PLAYWRIGHT_BASE_URL=http://127.0.0.1:18080 CONTEXT_API_URL=http://127.0.0.1:18080 \
  npx playwright test tests/project-context.spec.ts --workers=1
```

Los dos primeros casos simulan API para errores, respuesta cruzada/lectura tardía,
portapapeles y fidelidad de descarga/preview. El tercero **no intercepta**: exige backend
loopback explícito distinto de 8080, misma URL de UI/API, contraseña pública de prueba
`integration-test-only` y Bearer ficticio `context-test-only` configurados **solo en esa
instancia desechable vacía**. Crea una fixture sin repositorio, objetivo, nota explícita,
nota excluida y relevo; cierra el cliente emisor, recupera desde cliente Bearer nuevo y
navegador limpio autenticado. Identifica trabajo/punto de parada/comprobaciones sin
implementar el proyecto fixture; verifica que el receptor no escribe y que exportar
conserva las colecciones. Sin entorno explícito falla, no se omite silenciosamente.
