# AEGIS VAULT — Tu espacio digital. Bajo tu control.

Plataforma integral de privacidad, almacenamiento y organización digital construida con Next.js 16, TypeScript, Prisma (SQLite) y Tailwind CSS 4 + shadcn/ui.

## Qué incluye (implementado y funcional)

### Fase 1 — Base y seguridad
- **Registro e inicio de sesión** con hash de contraseña (scrypt), cookies HttpOnly/SameSite, bloqueo temporal tras 5 intentos fallidos (10 min) y mensajes de error claros.
- **2FA real (TOTP RFC 6238)**: configuración con código QR (app autenticadora: Google Authenticator, Authy, 1Password…), verificación con ventana ±1 paso, activación/desactivación con confirmación de contraseña.
- **Panel principal** con uso de almacenamiento, estado de seguridad, accesos rápidos, archivos recientes, actividad y aviso de códigos por caducar.
- **Gestor de archivos**: subida con barra de progreso (multi-archivo, cancelación, arrastrar y soltar), detección de duplicados con SHA-256, descarga, previsualización (imagen, vídeo, audio, PDF, texto), renombrar, mover, favoritos, carpetas y subcarpetas, orden y filtro por categoría, vistas de cuadrícula/lista, acciones por lotes, vencimiento de documentos.
- **Bóvedas** con icono, color, descripción y bloqueo por PIN individual.
- **Temas y personalización**: 6 paletas (Minimal Blue, Graphite, Emerald, Violet, Sand, Midnight), modo claro/oscuro/automático, color de acento (presets + HEX + selector), densidad cómoda/compacta, 3 tamaños de fuente, animaciones on/off, exportar/importar tema como archivo.

### Fase 2 — Organización y privacidad
- **Notas privadas**: editor con autoguardado, etiquetas, favoritos, búsqueda y bloqueo por PIN.
- **Gestor de contraseñas**: cifrado **AES-256-GCM en el cliente** (WebCrypto, clave derivada con PBKDF2-SHA256, 150 000 iteraciones; la clave nunca sale del dispositivo ni se guarda en localStorage), generador criptográficamente seguro con longitud/letras/números/símbolos, medidor de fortaleza, categorías, favoritos, copia al portapapeles con auto-limpieza (20 s) y auditoría local de contraseñas repetidas.
- **Fotos y vídeos**: galería con miniaturas, favoritos y papelera.
- **Búsqueda global (Ctrl+K)**: archivos, carpetas, notas, credenciales y bóvedas.
- **Papelera**: restaurar, eliminar permanentemente, vaciar (con confirmación).
- **Copias de seguridad**: exportación JSON (metadatos + notas + credenciales cifradas) descargable.
- **Centro de seguridad**: puntuación orientativa, recomendaciones accionables, sesiones activas con revocación remota, alertas.
- **Historial de actividad**: filtrable por tipo y exportable como JSON.

### Fase 3 — Compartir y funciones nuevas
- **Códigos de invitación (3.1)**: comparte un archivo o carpeta sin que la otra persona cree cuenta; permiso *Solo lectura* o *Puede editar*, caducidad (1/7/30/365 días), revocación, contador de usos. El invitado accede desde la pantalla de login y **solo** ve ese recurso (validado en el servidor, incluida la API).
- **Compartidos**: panel de códigos activos/caducados, copiar, extender, revocar.
- **Modo pánico**: cierra todas las demás sesiones y bloquea la app al instante.
- **Bloqueo automático** por inactividad (15 min) con reautenticación.
- **Centro de ayuda** con guías y preguntas frecuentes.
- **Notificaciones** internas (nuevo login, códigos, bóvedas, seguridad) con centro en la campana.
- **Atajos de teclado**: Ctrl+K (buscar), Ctrl+U (subir archivo).
- **Exportación de datos** y eliminación de cuenta con confirmación por contraseña.

## Cómo ejecutar

```bash
bun install          # instalar dependencias
bun run db:push      # crear/actualizar la base de datos SQLite
bun run dev          # arrancar en http://localhost:3000
bun run lint         # calidad de código
```

La base de datos vive en `db/custom.db` (definido en `.env` → `DATABASE_URL`). Los archivos subidos se guardan en `storage/uploads/{usuario}/{id}` y solo se sirven vía API con verificación de sesión y permisos.

## Cuenta de demostración

| Correo | Contraseña | Contenido |
|---|---|---|
| `alex@aegis.test` | `MiClave2024!segura` | 2 archivos, 1 carpeta, 1 bóveda "Estudios", 1 nota, 1 credencial, 1 código de invitación activo y actividad de ejemplo |

También puedes registrarte con cualquier correo: el registro crea automáticamente la bóveda "Personal".

## Guía rápida para el usuario

1. **Crea tu cuenta** → "Crear cuenta" en la pantalla de acceso (nombre, correo, contraseña y aceptación de términos).
2. **Sube tu primer archivo** → botón "Subir archivo" (o Ctrl+U). Podrás ver el progreso y detectará duplicados.
3. **Crea tu primera bóveda** → sección "Bóvedas" → "Nueva bóveda" (nombre, icono, color y PIN opcional).
4. **Comparte con un código de invitación** → Mis archivos → menú ⋮ del archivo/carpeta → "Compartir / invitación" → elige permiso y caducidad → comparte el código `AEGIS-XXXX-XXXX`. Quien lo reciba lo introduce en la pantalla de acceso ("Tengo un código de invitación") y solo verá ese recurso.
5. **Guarda una contraseña** → sección "Contraseñas" → confirma tu identidad una vez por dispositivo (la clave de cifrado se deriva en tu navegador) → añade la credencial: se cifra con AES-256-GCM antes de salir de tu equipo.
6. **Refuerza tu seguridad** → Ajustes → Seguridad: activa 2FA con tu app autenticadora y genera tu frase de recuperación de 12 palabras (guárdala fuera de línea).
7. **Personaliza** → Ajustes → Apariencia: 6 temas, modo oscuro, acento HEX, densidad y tamaño de fuente; exporta tu tema para otro dispositivo.

## Nota sobre cifrado y modelo de privacidad

- Las **contraseñas de credenciales** se cifran en el dispositivo (AES-256-GCM); el servidor solo almacena texto cifrado y jamás recibe la clave.
- La **frase de recuperación** (12 palabras) se genera en el servidor a petición explícita y se muestra una vez; permite regenerar el acceso. Perder la contraseña *sin* frase de recuperación implica no poder descifrar credenciales nuevas con la clave anterior.
- Las notas se almacenan en el servidor con **bloqueo por PIN** individual; el cifrado a nivel de contenido de notas (Zero-Knowledge completo) está documentado como pendiente.
- El indicador de seguridad del centro es **orientativo**: no es una auditoría profesional ni garantiza protección absoluta.

## Pendiente (con motivo)

- **Zero-Knowledge completo para notas y metadatos de archivos**: requiere arquitectura de claves por elemento y sincronización de claves; se priorizó el cifrado de credenciales (el dato más sensible) para asegurar una base sólida y verificable.
- **Passkeys/WebAuthn**: el diseño de la API está preparado (sesiones y acciones de seguridad), pero el flujo de registro de credenciales biométricas quedó fuera de esta entrega para no incluir un botón sin funcionalidad real.
- **Escáner de documentos, OCR local, notas de voz, sincronización selectiva offline y búsqueda por voz**: requieren capacidades del dispositivo (cámara/micrófono/Service Worker) que no se pueden garantizar en el entorno actual; el modo sin conexión completo necesita una cola de cambios persistente.
- **Planes de pago**: el sistema distingue planes y límites validados en el servidor (Gratuito 5 GB; Personal y Avanzado definidos en `src/lib/aegis.ts`), pero no se implementan pasarelas de pago reales porque no hay proveedor configurado.
- **Panel administrativo**: separable de la app actual (roles + rutas protegidas); se dejó fuera para mantener el alcance de la fase funcional de usuario.
- **Álbumes inteligentes y línea de tiempo por meses**: la galería actual filtra por fecha/categoría; los álbumes automáticos requieren indexación de metadatos EXIF pendiente.

## Estructura del proyecto

```
prisma/schema.prisma          # Modelo de datos (usuarios, sesiones, bóvedas, archivos…)
src/lib/auth.ts               # Sesiones, scrypt, TOTP, invitaciones, actividad
src/lib/aegis.ts              # Utilidades compartidas (categorías, temas, planes)
src/app/api/                  # auth, overview, files, folders, vaults, notes,
                              # credentials, invites, trash, security, activity,
                              # settings, notifications, search, backup
src/components/aegis/         # login, shell, vistas, cripto cliente, temas, logo
src/app/page.tsx              # Punto de entrada (login / invitado / app)
storage/uploads/              # Contenido de archivos por usuario
```
