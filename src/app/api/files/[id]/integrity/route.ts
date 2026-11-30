import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { forbidden, getAuth, unauthorized } from "@/lib/auth";
import { resolveUploadPath } from "@/lib/file-storage";
import { hasFileVaultAccess, lockedVaultResponse } from "@/lib/vault-access";

const SHA256_PATTERN = /^[a-f0-9]{64}$/i;

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/* Compara los bytes almacenados con la huella creada por el servidor al finalizar la carga. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await getAuth(req);
  if (!auth) return unauthorized();
  if (auth.session.kind !== "AUTH") return forbidden("Solo la persona propietaria puede verificar la integridad");

  const { id } = await ctx.params;
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return Response.json({ error: "ID de archivo no válido" }, { status: 400 });

  const file = await db.fileItem.findFirst({
    where: { id, userId: auth.user.id, deletedAt: null },
    include: { folder: { select: { vaultId: true } } },
  });
  if (!file) return Response.json({ error: "Archivo no encontrado" }, { status: 404 });
  if (!await hasFileVaultAccess(auth, file)) return lockedVaultResponse();

  const filePath = resolveUploadPath(file.storagePath);
  if (!filePath) return Response.json({ error: "La ruta del archivo no es válida" }, { status: 500 });

  let currentSha256: string;
  try {
    currentSha256 = await sha256File(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return Response.json({ status: "missing", error: "El contenido del archivo no está disponible" }, { status: 404, headers: { "Cache-Control": "private, no-store" } });
    }
    return Response.json({ error: "No se pudo leer el archivo para verificarlo" }, { status: 500 });
  }

  const referenceSha256 = SHA256_PATTERN.test(file.sha256) ? file.sha256.toLowerCase() : null;
  const status = referenceSha256 === null
    ? "unverified"
    : currentSha256 === referenceSha256
      ? "verified"
      : "mismatch";

  return Response.json({
    status,
    currentSha256,
    referenceSha256,
    message: status === "verified"
      ? "El contenido coincide con la huella SHA-256 registrada al subirlo."
      : status === "mismatch"
        ? "El contenido actual no coincide con la huella SHA-256 registrada al subirlo."
        : "No existe una huella de referencia confiable; la huella actual no demuestra que el archivo no haya cambiado.",
  }, { headers: { "Cache-Control": "private, no-store" } });
}
