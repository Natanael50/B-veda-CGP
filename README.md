# AEGIS VAULT

Aplicación web para organizar archivos y datos personales, construida con Next.js 16, TypeScript, Prisma/SQLite y Tailwind CSS 4.

> **Estado:** esta rama consolida código de la copia basada en el TAR oficial. No se ha desplegado a producción. Los límites efectivos del hosting y del proxy no se han medido; en particular, el límite configurado en el código no demuestra que un usuario pueda transferir archivos de ese tamaño en un despliegue real.

## Funciones integradas en el código

- **Autenticación y seguridad de cuenta:** registro e inicio de sesión; sesiones; protección ante intentos repetidos; segundo factor TOTP; y códigos de recuperación de un solo uso almacenados como hashes.
- **Archivos y carpetas:** vistas y operaciones de archivos, carga multipart y flujo de carga reanudable por fragmentos, manejo de duplicados, revisión de archivos duplicados, validación de permisos y almacenamiento servido mediante la API.
- **Búsqueda local en el contenido de documentos:** búsqueda desde la vista de archivos para TXT, Markdown y CSV UTF-8. El contenido se procesa en el navegador; la consulta y sus fragmentos no se envían ni se persisten. No procesa PDF, Office ni formatos activos como HTML o SVG, y aplica límites de cantidad y tamaño.
- **Exportación opcional con marca de agua:** crea en el navegador una copia de imágenes JPEG, PNG o WebP con el texto elegido. No modifica el archivo original; la copia tiene un límite de tamaño y puede no conservar los metadatos originales.
- **Notas y credenciales:** notas con bloqueo por PIN; credenciales cifradas en el cliente antes de enviarse al servidor; auditoría local de contraseñas repetidas.
- **Acceso y transferencias compartidas:** invitaciones con expiración/revocación y permisos acotados; solicitudes temporales de carga con controles de acceso y revisión del propietario.
- **Controles adicionales probados:** protección de contenido activo al servir archivos, validaciones de propietario y bóveda, límites de carga/cuota y limpieza de transferencias incompletas.

Las funciones anteriores describen lo presente en el código y sus pruebas; no equivalen a una certificación de seguridad ni a una disponibilidad en producción.

## Límites y trabajo no incluido

- El flujo reanudable tiene un límite de aplicación configurado de **512 MiB por archivo** y fragmentos de hasta **8 MiB**. El multipart heredado conserva un máximo de **100 MiB**. **No se afirma que cargas de 512 MiB sean utilizables por usuarios:** falta medir el límite de cuerpo del hosting/proxy y probar una transferencia completa en el entorno de despliegue.
- Las notas y los metadatos de archivos no tienen cifrado Zero-Knowledge completo; el PIN de nota no equivale a cifrado de contenido.
- No están integrados Passkeys/WebAuthn, OCR/escaneo de documentos, sincronización offline completa, búsqueda por voz, pasarela de pagos ni panel administrativo.
- La aplicación y el almacenamiento persistente no se han desplegado ni validado en un proveedor de hosting.

## Ejecución local

Se requiere Bun y una versión compatible de Node.js. En una copia local:

```bash
bun install
cp .env.example .env
bun run db:push
bun run dev
```

La aplicación inicia en `http://localhost:3000`. Para comprobaciones de desarrollo:

```bash
./node_modules/.bin/tsc --noEmit
bun run lint
bun test
bun run build
```

Las pruebas de integración configuran una base SQLite temporal y un directorio temporal de cargas, y los eliminan al terminar.

## Datos locales

`.env.example` usa `DATABASE_URL=file:./db/custom.db`. La base de datos y los archivos subidos son datos locales/runtime y no deben versionarse. El contenido de archivos solo se sirve a través de endpoints que comprueban sesión y permisos.
