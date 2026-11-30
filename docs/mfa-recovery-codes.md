# Códigos de recuperación de MFA

## Uso

Con 2FA activada, la persona puede generar 10 códigos de recuperación desde **Ajustes → Seguridad**. Cada código tiene 128 bits de entropía, es de un solo uso y sirve como alternativa al TOTP durante el inicio de sesión. Generar un conjunto nuevo invalida el anterior; desactivar 2FA elimina todos sus códigos.

Para generar o reemplazar el conjunto, la API exige una sesión autenticada, la contraseña actual y un TOTP válido de la app autenticadora. La lista solo se devuelve en la respuesta de esa petición, con `Cache-Control: private, no-store`; la interfaz la mantiene en memoria y no la copia automáticamente al portapapeles. La persona debe guardar sus códigos fuera de AEGIS VAULT.

La base de datos guarda para cada código una sal aleatoria y un digest SHA-256 con separación de dominio. El código original no se conserva. El endpoint de inicio de sesión busca únicamente los registros no consumidos del usuario autenticado por contraseña y marca el código usado mediante una actualización condicional (`consumedAt IS NULL`), de modo que dos solicitudes concurrentes no puedan consumirlo ambas. Los intentos fallidos comparten el bloqueo temporal existente de la cuenta.

## Esquema y cambio aditivo

`prisma/schema.prisma` agrega `MfaRecoveryCode`, con relación en cascada al usuario, sal, hash, fecha de consumo y creación; incluye unicidad de `(userId, codeHash)` e índice `(userId, consumedAt)`. No modifica datos existentes ni depende de que una migración se haya aplicado durante esta tarea.

La carpeta del proyecto no tenía historial de migraciones. El siguiente SQL describe el cambio aditivo equivalente para SQLite, pero **no se ejecutó ni se aplicó a una base real**:

```sql
CREATE TABLE "MfaRecoveryCode" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "userId" TEXT NOT NULL,
  "salt" TEXT NOT NULL,
  "codeHash" TEXT NOT NULL,
  "consumedAt" DATETIME,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MfaRecoveryCode_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User" ("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "MfaRecoveryCode_userId_codeHash_key"
  ON "MfaRecoveryCode" ("userId", "codeHash");
CREATE INDEX "MfaRecoveryCode_userId_consumedAt_idx"
  ON "MfaRecoveryCode" ("userId", "consumedAt");
```

La suite de integración aplica `prisma db push` únicamente a una SQLite temporal aislada y la elimina al terminar. Para cualquier instalación real, revisar primero `DATABASE_URL`, respaldar la base y aplicar el cambio solo mediante el procedimiento de despliegue del proyecto.
