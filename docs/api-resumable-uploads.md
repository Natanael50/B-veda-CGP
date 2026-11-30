# API de cargas reanudables

Este flujo de servidor permite archivos de hasta **512 MiB**, transmitidos en fragmentos de hasta **8 MiB**. El endpoint multipart existente sigue limitado a **100 MiB** y conserva su respuesta para compatibilidad. La interfaz usa `GET/POST /api/uploads` y `HEAD/PATCH/DELETE /api/uploads/{id}` para cargas reanudables; los topes de cuota y de permisos siguen aplicándose en el servidor.

## Consultar la política

`GET /api/uploads` requiere una sesión autenticada y devuelve `protocol: "aegis-offset-v1"`, los topes de carga y el resumen de cuota (`usedBytes`, `reservedBytes`, `limitBytes`, `availableBytes`). Las sesiones invitadas no pueden crear ni consultar cargas.

## Crear una sesión

`POST /api/uploads` recibe JSON:

```json
{
  "name": "video.mp4",
  "size": 73400320,
  "mimeType": "video/mp4",
  "folderId": null,
  "vaultId": null,
  "folderPath": "Proyecto/Especificaciones",
  "sha256": "<opcional: 64 dígitos hexadecimales>",
  "force": false
}
```

`name` y `size` son obligatorios. El servidor valida el dueño de la carpeta y la bóveda y el permiso de acceso a bóvedas con PIN. `folderPath` es opcional y contiene solo directorios relativos al destino; cada segmento se valida en servidor y se rechazan rutas absolutas, `..`, barras invertidas, separadores codificados, controles, más de 32 niveles o nombres de más de 120 caracteres. Las carpetas se crean o reutilizan dentro de la misma transacción que reserva cuota y crea la sesión. Si se proporciona `sha256`, se comprueba al final. La respuesta `201` contiene un ID, offset inicial `0`, tamaño, vencimiento y tamaño de fragmento.

Para subir una carpeta completa, la interfaz usa `File.webkitRelativePath`, separa el nombre del archivo de su ruta de directorios y envía cada archivo mediante una sesión reanudable normal. El nombre superior de la carpeta seleccionada forma parte de `folderPath`, por lo que se conserva toda la jerarquía dentro de `folderId` (o en la raíz del `vaultId`). Cada archivo mantiene el máximo de 512 MiB y la reserva/cuota se valida individualmente en el servidor.

La creación reserva cuota del usuario y capacidad física estimada en una transacción SQLite. Se compara el espacio libre reportado por `statfs` con las reservas activas y se conserva un margen de 64 MiB. Una carrera de base de datos o la falta de capacidad se responde como error controlado, no como carga aceptada.

## Consultar, continuar y cancelar

- `HEAD /api/uploads/{id}` devuelve `Upload-Offset`, `Upload-Length`, `Upload-Status` y `Upload-Expires`. El ID se busca siempre con el usuario autenticado.
- `PATCH /api/uploads/{id}` exige `Upload-Offset` entero. El cuerpo es el binario del fragmento (se recomienda `Content-Type: application/offset+octet-stream`). El servidor acepta como máximo 8 MiB y solo el offset actual; `204` confirma un fragmento intermedio y devuelve el nuevo offset.
- El último fragmento se verifica por SHA-256, se compara para detectar duplicados y se convierte en `FileItem`. La reserva de cuota se libera en la misma transacción que crea el archivo. Si la respuesta final se pierde o la finalización falla, consulta con `HEAD`; para reintentar una sesión marcada `finalizing`, envía `PATCH` vacío con `Upload-Offset` igual a `Upload-Length`.
- `DELETE /api/uploads/{id}` cancela la sesión y elimina su temporal. No permite borrar mientras hay un fragmento o finalización activa (`423`). El borrado de cuenta también limpia sus temporales y reservas; se detiene con `423` si hay una carga activa.

Offsets incorrectos devuelven `409` con el offset confirmado. Una sesión expira tras 24 horas. Las reservas y sesiones se limitan al dueño; cambiar la carpeta o la bóveda durante una sesión obliga a cancelarla y comenzar otra.

## Limpieza operativa

Las rutas de consulta y creación limpian lotes vencidos de forma oportunista. Para mantener limpia una instancia sin tráfico, el entorno de ejecución debe programar periódicamente:

```bash
bun run uploads:cleanup
```

El comando es idempotente y elimina hasta 100 sesiones vencidas por ejecución; puede invocarse nuevamente para continuar con lotes posteriores.

## Límites que dependen del hosting

La cuota de cuenta no garantiza que el hosting acepte una petición de 512 MiB ni que una función serverless viva el tiempo necesario. El servidor local solo puede medir el espacio libre visible en el filesystem con `statfs`; este código no revela el límite configurado por el proveedor, la duración máxima de una petición, el límite del proxy ni la persistencia del disco entre despliegues. La ruta temporal y el archivo final deben estar en el mismo filesystem para que el renombrado sea atómico. La solución usa SQLite y filesystem local, por lo que no es almacenamiento multi-instancia/distribuido.

El esquema se amplió de forma aditiva (`UploadSession` y `User.storageReservedBytes`). No se aplicó `db push` ni migración sobre ninguna base real; el test usa una SQLite desechable.
