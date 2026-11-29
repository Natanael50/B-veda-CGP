import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getAuth, unauthorized, logActivity } from "@/lib/auth";

/* Exportación de datos del usuario: metadatos + notas + credenciales (contraseñas cifradas) */
export async function GET(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const mode = req.nextUrl.searchParams.get("mode") || "backup";

  const [user, vaults, folders, files, notes, credentials, invites] = await Promise.all([
    db.user.findUnique({ where: { id: userId }, select: { email: true, name: true, plan: true, createdAt: true } }),
    db.vault.findMany({ where: { userId } }),
    db.folder.findMany({ where: { userId, deletedAt: null } }),
    db.fileItem.findMany({ where: { userId, deletedAt: null }, select: { name: true, size: true, mimeType: true, category: true, createdAt: true, folderId: true, vaultId: true } }),
    db.note.findMany({ where: { userId, deletedAt: null } }),
    db.credential.findMany({ where: { userId, deletedAt: null }, select: { serviceName: true, username: true, passwordEnc: true, url: true, category: true, createdAt: true } }),
    db.inviteCode.findMany({ where: { userId, revoked: false } }),
  ]);

  if (mode === "backup") {
    await logActivity(userId, "backup_create", "Copia de seguridad creada y descargada");
  } else {
    await logActivity(userId, "export_data", "Exportación de datos solicitada");
  }

  const payload = {
    product: "AEGIS VAULT",
    kind: mode === "backup" ? "copia-de-seguridad" : "exportacion-de-datos",
    exportedAt: new Date().toISOString(),
    account: user,
    vaults,
    folders,
    fileIndex: files,
    notes,
    credentials, // las contraseñas van cifradas (passwordEnc) — requieren tu clave para descifrar
    invites,
  };

  return new Response(JSON.stringify(payload, null, 2), {
    headers: {
      "Content-Type": "application/json",
      "Content-Disposition": `attachment; filename="aegis-${mode}-${new Date().toISOString().slice(0, 10)}.json"`,
    },
  });
}
