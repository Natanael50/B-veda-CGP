# Contrato API de seguridad para Fase 1

## PIN y acceso a bóvedas

Un PIN nuevo debe ser una cadena de **4 a 12 dígitos ASCII**. La interfaz actual acepta de 4 a 8; puede conservar ese límite visual. PIN mal formado devuelve `400` y no consume un intento. El quinto PIN incorrecto bloquea ese PIN durante 15 minutos; el contador y la fecha de bloqueo se guardan en SQLite, el fallo incorrecto devuelve `423` con `error: "pin_incorrect"` y `attemptsRemaining`, y el bloqueo devuelve `423` con `error: "pin_locked"` y `lockedUntil`. Cuando vence el bloqueo, el próximo PIN inicia una nueva ventana. Un PIN correcto reinicia el contador.

`PATCH /api/vaults` con `{ "id": "…", "action": "unlock", "pin": "2468" }` verifica el PIN y crea una concesión de acceso de **15 minutos ligada a `sessionId`**. La respuesta es `{ "ok": true, "expiresAt": "…" }`; un PIN incorrecto o bloqueado usa el contrato anterior. No se concede acceso general a otras sesiones del mismo usuario.

`GET /api/vaults` conserva nombre/estilo y devuelve `hasPin` y `locked`. Si está cerrada, `fileCount`, `usedBytes` y `noteCount` son `0` para no filtrar los conteos. Un listado general de archivos, notas o credenciales omite bóvedas cerradas; pedir un `vaultId` cerrado devuelve `423` (`error: "vault_locked"`). Al vencer una concesión, el backend vuelve a aplicar ese filtro aunque el estado local de la app aún diga “desbloqueado”. Para editar una bóveda protegida se requiere una concesión vigente o `unlockPin`; para eliminarla, una concesión vigente o `pin`.

El permiso también se resuelve por la cadena de bóvedas declaradas por cada carpeta y sus ancestros, incluso en carpetas antiguas cuyo `vaultId` quedó nulo o en registros inconsistentes. Los listados, búsqueda, resumen, backup/exportación, papelera, lectura binaria, cambios de archivos/carpetas e invitaciones del propietario omiten o bloquean esa rama si la sesión no tiene concesión; el historial oculta eventos de invitación y las notificaciones redactan códigos/nombres de destinos bloqueados. Compartir explícitamente un archivo o árbol de carpetas sigue autorizando solo ese objetivo al invitado; no abre la bóveda al resto.

## Notas con PIN

- `GET /api/notes` siempre oculta `pinHash`; para una nota protegida devuelve `content: ""` y `hasPin: true`. La búsqueda no busca dentro del contenido de notas protegidas.
- `POST /api/notes` acepta `pin` opcional de 4–12 dígitos; un PIN inválido devuelve `400`.
- `POST /api/notes/{id}/unlock` recibe `{ "pin": "…" }`. Tras verificarlo devuelve el DTO de la nota con contenido y `hasPin`, con `Cache-Control: private, no-store`. El contenido se entrega solo en esa respuesta; no crea una sesión de desbloqueo para la nota.
- `PATCH /api/notes` para una nota protegida requiere `unlockPin` (el PIN actual) para guardar. Para cambiarlo, además envía `pin` con el nuevo PIN; para quitarlo, envía `pin: null` junto con `unlockPin`. La respuesta vuelve a ocultar el contenido.
- `DELETE /api/notes` para una nota protegida requiere `{ "id": "…", "pin": "…" }`. El endpoint de papelera también requiere el PIN para borrar permanentemente una nota protegida.
- Cinco fallos persistentes bloquean temporalmente el PIN durante 15 minutos. El límite es por nota; el estado no se pierde al reiniciar el proceso.

El PIN es una barrera de acceso de API, **no cifrado en reposo**: el contenido de las notas aún está en SQLite sin cifrar. La app debe mantener el contenido obtenido por `unlock` solo en memoria y borrarlo al cerrar la nota, salir de la sesión o bloquear la app.

## Contrato que debe integrar la UI (sin cambios en esta fase)

La UI actual de notas todavía no consume `/api/notes/{id}/unlock`: carga `GET /api/notes`, que ahora devuelve contenido vacío para notas protegidas, y su acción de “quitar bloqueo” envía `pin: null` sin `unlockPin`. Para integrar debe pedir el PIN al abrir la nota protegida, llamar al endpoint `unlock`, cargar su respuesta solo en memoria, incluir `unlockPin` al guardar/cambiar o quitar el PIN y pedir PIN al borrar. Mientras no se integre, esas acciones de la UI sobre notas protegidas pueden fallar o mostrar contenido vacío; el backend falla cerrado.

La UI de bóvedas puede seguir usando `PATCH action: "unlock"`, pero debe sincronizar su indicador visual con `expiresAt` o manejar `423` y solicitar el PIN de nuevo. Un cambio o eliminación de bóveda también necesita una concesión reciente o un PIN.

## Invitaciones

Las invitaciones siguen siendo de alcance explícito `FILE` o `FOLDER`; no otorgan acceso a otras entradas de la bóveda. Una sesión invitada solo puede leer el archivo compartido o la rama compartida de carpetas. Si el propietario comparte explícitamente un elemento dentro de una bóveda con PIN, la invitación autoriza ese objetivo, no el resto de la bóveda. Las demás rutas de propietario rechazan sesiones invitadas.

## Settings y frase de recuperación

`GET /api/settings` ya no devuelve `recoveryPhrase`; devuelve `user.hasRecoveryPhrase: boolean`. El valor que ya estaba en SQLite se conserva sin modificación. La frase recién generada se entrega únicamente en la respuesta de `POST /api/auth` con `action: "generate-recovery"`; la UI debe mostrarla en ese momento y no intentar volver a leerla desde settings.

## Sesiones y CSRF/Origin

Las sesiones nuevas guardan `sha256$<hex>` del token bearer en `Session.token`; la cookie conserva el token aleatorio original. Una sesión heredada con token en claro se acepta y se migra a digest al primer `getAuth` válido. La revocación y logout reconocen ambas formas durante la transición.

Todos los métodos mutables bajo `/api` requieren `Origin` exactamente igual al origen público. Un origen ajeno o ausente responde `403` (`csrf_origin_rejected`). En despliegues tras proxy, fijar `AEGIS_PUBLIC_ORIGIN` al origen canónico (por ejemplo `https://vault.example.com`) para evitar depender de encabezados internos. Los clientes no-browser también deben enviar `Origin`.

## Esquema y pruebas

El esquema agrega contadores/fechas de bloqueo a `Note` y `Vault`, y `VaultAccessGrant` con relación a sesión y vencimiento. Son cambios aditivos; aquí no se aplicó esquema a datos del usuario ni a producción. Ejecutar `bun run test` usa una SQLite temporal aislada, hace `prisma db push` solo sobre ella y elimina esa base temporal al terminar. Para sincronizar una instalación real, hacer primero una copia de seguridad, revisar `DATABASE_URL` y ejecutar el push seguro fuera de este entorno; no se usa `--accept-data-loss`.
