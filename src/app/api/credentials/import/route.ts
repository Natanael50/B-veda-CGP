import { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { forbidden, getAuth, logActivity, unauthorized } from "@/lib/auth";
import { getVaultScope, vaultScopeWhere } from "@/lib/vault-access";
import { makeCredentialImportDuplicateKey, MAX_CREDENTIAL_IMPORT_ROWS } from "@/lib/credential-import";

const MAX_IMPORT_REQUEST_BYTES = 8 * 1024 * 1024;
const CATEGORIES = ["general", "redes", "bancos", "trabajo", "correo", "entretenimiento"] as const;

function isCanonicalBase64(value: string): boolean {
  return /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value);
}

const encryptedPasswordSchema = z.string().min(41).max(12_000).superRefine((value, ctx) => {
  const parts = value.split(":");
  if (parts.length !== 2 || !isCanonicalBase64(parts[0]) || !isCanonicalBase64(parts[1])) {
    ctx.addIssue({ code: "custom", message: "Formato cifrado inválido" });
    return;
  }
  const iv = Buffer.from(parts[0], "base64");
  const ciphertext = Buffer.from(parts[1], "base64");
  if (iv.length !== 12 || ciphertext.length < 17 || ciphertext.length > 9_016) {
    ctx.addIssue({ code: "custom", message: "Tamaño de contraseña cifrada inválido" });
  }
});

const importRowSchema = z.object({
  serviceName: z.string().trim().min(1).max(100),
  username: z.string().max(160).optional().default(""),
  passwordEnc: encryptedPasswordSchema,
  url: z.string().max(400).optional().default(""),
  category: z.enum(CATEGORIES).optional().default("general"),
  notes: z.string().max(2_000).optional().default(""),
  isFavorite: z.boolean().optional().default(false),
}).strict();

const importSchema = z.object({
  credentials: z.array(importRowSchema).min(1).max(MAX_CREDENTIAL_IMPORT_ROWS),
}).strict();

/* El endpoint recibe únicamente ciphertext generado por el cliente; nunca recibe el archivo fuente ni contraseñas en claro. */
export async function POST(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth) return unauthorized();
  if (auth.session.kind !== "AUTH") return forbidden("Los invitados no pueden importar credenciales");

  const declaredLength = Number(req.headers.get("content-length") ?? 0);
  if (declaredLength > MAX_IMPORT_REQUEST_BYTES) {
    return Response.json({ error: "La solicitud de importación supera el límite permitido." }, { status: 413 });
  }
  const rawBody = await req.text().catch(() => "");
  if (Buffer.byteLength(rawBody, "utf8") > MAX_IMPORT_REQUEST_BYTES) {
    return Response.json({ error: "La solicitud de importación supera el límite permitido." }, { status: 413 });
  }
  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return Response.json({ error: "La solicitud de importación no es válida." }, { status: 400 });
  }
  const parsed = importSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json({ error: "Hay datos de importación inválidos o fuera de los límites permitidos." }, { status: 400 });
  }

  const scope = await getVaultScope(auth.user.id, auth.session.id);
  const result = await db.$transaction(async (tx) => {
    const existing = await tx.credential.findMany({
      where: { userId: auth.user.id, deletedAt: null, AND: [vaultScopeWhere(scope)] },
      select: { serviceName: true, username: true },
    });
    const existingKeys = new Set(existing.map((credential) => makeCredentialImportDuplicateKey(credential.serviceName, credential.username)));
    const seenKeys = new Set<string>();
    const duplicateIndexes: number[] = [];
    let importedCount = 0;

    for (let index = 0; index < parsed.data.credentials.length; index += 1) {
      const credential = parsed.data.credentials[index];
      const duplicateKey = makeCredentialImportDuplicateKey(credential.serviceName, credential.username);
      if (seenKeys.has(duplicateKey) || existingKeys.has(duplicateKey)) {
        duplicateIndexes.push(index);
        continue;
      }
      seenKeys.add(duplicateKey);
      await tx.credential.create({
        data: {
          userId: auth.user.id,
          vaultId: null,
          serviceName: credential.serviceName,
          username: credential.username,
          passwordEnc: credential.passwordEnc,
          url: credential.url,
          category: credential.category,
          notes: credential.notes,
          isFavorite: credential.isFavorite,
        },
        select: { id: true },
      });
      importedCount += 1;
    }
    return { importedCount, duplicateIndexes };
  });

  if (result.importedCount > 0) {
    await logActivity(auth.user.id, "credential_import", `Importaste ${result.importedCount} credencial(es)`);
  }
  return Response.json({ imported: result.importedCount, duplicates: result.duplicateIndexes.length, duplicateIndexes: result.duplicateIndexes }, {
    status: result.importedCount > 0 ? 201 : 200,
    headers: { "Cache-Control": "private, no-store" },
  });
}
