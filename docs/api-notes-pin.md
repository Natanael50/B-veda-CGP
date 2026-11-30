# Contrato de API para notas protegidas con PIN

## Lectura y desbloqueo

- `GET /api/notes` devuelve `hasPin` y nunca devuelve `pinHash`. Para una nota protegida, `content` es `""`; títulos y metadatos siguen disponibles. La búsqueda por texto solo considera contenido de notas sin PIN.
- `POST /api/notes/{id}/unlock` recibe `{ "pin": "4826" }`. Con un PIN correcto responde `{ "note": { ...metadatos, "content": "…", "hasPin": true } }` y `Cache-Control: private, no-store`. La respuesta no crea una concesión persistente: la app conserva ese contenido solo en memoria y lo limpia al cerrar la nota o la sesión.
- Un PIN incorrecto devuelve `423` con `error: "pin_incorrect"` y `attemptsRemaining`. Tras cinco fallos, el resultado es `423` con `error: "pin_locked"` y `lockedUntil`; el bloqueo persiste en SQLite durante 15 minutos. Después del vencimiento, empieza una nueva ventana. El PIN correcto restablece el contador.

## Crear, editar y quitar el PIN

- Un PIN nuevo debe ser una cadena de 4–12 dígitos ASCII. El PIN mal formado o fuera del rango devuelve `400`; no suma un intento.
- `POST /api/notes` acepta `pin` opcional.
- `PATCH /api/notes` para una nota protegida requiere `unlockPin` con el PIN actual. Para reemplazar el PIN incluye también `pin` con el nuevo valor; para quitarlo, incluye `pin: null` junto con `unlockPin`. La respuesta de PATCH vuelve a ocultar el contenido.
- `DELETE /api/notes` exige el PIN de una nota protegida en el cuerpo `{ "id": "…", "pin": "…" }`. Para eliminar permanentemente una nota protegida desde la papelera, `/api/trash` también exige `pin`.
- Los datos de notas pertenecientes a bóvedas protegidas requieren además una concesión vigente de la bóveda en la sesión actual.

## Integración UI pendiente

La UI actual aún consume el contenido desde `GET /api/notes` y no llama a `/unlock`. Además, al quitar el PIN envía `pin: null` sin `unlockPin`; el backend ahora rechaza esa petición correctamente. Rodrigo debe integrar el diálogo de PIN al abrir una nota protegida, llamar a `/unlock`, guardar el contenido en memoria, adjuntar `unlockPin` al guardar/quitar el PIN y pedir el PIN antes de borrar. No se cambió UI en esta fase.

## Límite de seguridad

El PIN es una barrera de acceso de API, no cifrado en reposo ni cifrado de extremo a extremo: el contenido de las notas permanece sin cifrar en SQLite. Las copias generales omiten el contenido de notas protegidas.
