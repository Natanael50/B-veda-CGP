import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getAuth, unauthorized, forbidden, logActivity } from "@/lib/auth";
import { removeUpload } from "@/lib/file-storage";
import { NORMAL_UPLOAD_MAX_BYTES, normalizeUploadMimeType } from "@/lib/upload-policy";
import { acquireUploadLease, cancelUploadSession, createUploadSession, finalizeUpload, markLegacyUploadReady, releaseUploadLease, UploadDatabaseBusyError, UploadDiskCapacityError, UploadQuotaError, validateUploadDestination, writeLegacyBuffer } from "@/lib/upload-sessions";
import { fileVaultScopeWhere, getEffectiveFolderVaultId, getVaultScope, hasFileVaultAccess, hasFolderVaultAccess, hasVaultAccess, lockedVaultResponse } from "@/lib/vault-access";

const MAX_FILE_SIZE = NORMAL_UPLOAD_MAX_BYTES;

/* Verifica si una sesión de invitado puede acceder a la carpeta pedida (árbol completo). */
async function folderInInviteTree(folderId: string, rootId: string, userId: string, depth = 0): Promise<boolean> {
  if (depth > 6) return false;
  const folder = await db.folder.findFirst({ where: { id: folderId, userId, deletedAt: null } });
  if (!folder) return false;
  if (folder.id === rootId) return true;
  if (!folder.parentId) return false;
  return folderInInviteTree(folder.parentId, rootId, userId, depth + 1);
}

/* GET: listar archivos con filtros */
export async function GET(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth) return unauthorized();
  const userId = auth.user.id;
  const sp = req.nextUrl.searchParams;
  const isGuest = auth.session.kind === "INVITE";
  const where: Record<string, unknown> = { userId, deletedAt: null };

  if (isGuest && auth.invite) {
    // La invitación autoriza únicamente su archivo o árbol; no concede acceso global a la bóveda.
    if (auth.invite.targetType === "FILE") {
      where.id = auth.invite.targetId;
    } else {
      const rootFolder = await db.folder.findFirst({ where: { id: auth.invite.targetId, userId, deletedAt: null }, select: { id: true } });
      if (!rootFolder) return Response.json({ error: "La carpeta compartida ya no está disponible" }, { status: 404 });
      const folderId = sp.get("folderId") || "";
      if (!folderId || folderId === "root") where.folderId = auth.invite.targetId;
      else {
        if (!await folderInInviteTree(folderId, auth.invite.targetId, userId)) return forbidden("El código de invitación solo da acceso a la carpeta compartida");
        where.folderId = folderId;
      }
    }
  } else {
    const scope = await getVaultScope(userId, auth.session.id);
    const requestedVault = sp.get("vaultId");
    if (requestedVault && !await hasVaultAccess(auth, requestedVault)) {
      const exists = await db.vault.findFirst({ where: { id: requestedVault, userId }, select: { id: true } });
      return exists ? lockedVaultResponse() : Response.json({ error: "Bóveda no encontrada" }, { status: 404 });
    }
    where.AND = [fileVaultScopeWhere(scope)];
    if (sp.get("folderId")) where.folderId = sp.get("folderId") === "root" ? null : sp.get("folderId");
    if (requestedVault) where.vaultId = requestedVault;
    if (sp.get("category")) where.category = sp.get("category");
    if (sp.get("favorite") === "1") where.isFavorite = true;
    if (sp.get("search")) where.name = { contains: sp.get("search") };
    if (sp.get("media") === "1") where.category = { in: ["imagen", "video"] };
    if (sp.get("documents") === "1") where.category = { in: ["pdf", "documento", "hoja_calculo", "presentacion", "texto"] };
  }

  const sort = sp.get("sort") || "recent";
  const orderBy = sort === "name" ? { name: "asc" as const } : sort === "size" ? { size: "desc" as const } : sort === "type" ? { category: "asc" as const } : { updatedAt: "desc" as const };
  const files = await db.fileItem.findMany({ where, orderBy, take: 300 });
  return Response.json({ files: files.map((file) => ({ ...file, sha256: undefined, storagePath: undefined })) }, { headers: { "Cache-Control": "private, no-store" } });
}

/* POST: subir archivo */
export async function POST(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return forbidden("Los invitados no pueden subir archivos");
  const userId = auth.user.id;
  const form = await req.formData().catch(() => null);
  if (!form) return Response.json({ error: "Petición inválida" }, { status: 400 });
  const file = form.get("file") as File | null;
  if (!file) return Response.json({ error: "No se recibió ningún archivo" }, { status: 400 });
  if (file.size > MAX_FILE_SIZE) return Response.json({ error: "El archivo supera el límite de 100 MB" }, { status: 413 });
  const folderId = (form.get("folderId") as string) || null;
  const requestedVaultId = (form.get("vaultId") as string) || null;
  const destination = await validateUploadDestination(auth, folderId, requestedVaultId);
  if ("response" in destination) return destination.response;
  const force = form.get("force") === "1";
  const name = file.name.trim().slice(0, 180) || "archivo";
  const mimeType = normalizeUploadMimeType(file.type || undefined);
  let sessionId: string | null = null;
  let leaseToken: string | null = null;
  try {
    const session = await createUploadSession(userId, {
      name,
      mimeType,
      size: file.size,
      folderId: destination.destination.folderId,
      vaultId: destination.destination.vaultId,
      force,
    }, "LEGACY");
    sessionId = session.id;
    const lease = await acquireUploadLease(userId, session.id, BigInt(0), "OPEN");
    if (!lease) {
      await cancelUploadSession(userId, session.id);
      return Response.json({ error: "No se pudo reservar la carga" }, { status: 503 });
    }
    leaseToken = lease.leaseToken;
    const bytes = Buffer.from(await file.arrayBuffer());
    if (bytes.length !== file.size) throw new Error("El tamaño recibido no coincide con el declarado");
    await writeLegacyBuffer(session.id, bytes);
    const ready = await markLegacyUploadReady(userId, session.id, lease.leaseToken);
    if (!ready) throw new Error("La carga cambió antes de finalizar");
    const result = await finalizeUpload(auth, session.id, lease.leaseToken);
    if (result.status >= 500) await cancelUploadSession(userId, session.id);
    return result;
  } catch (error) {
    if (sessionId && leaseToken) {
      await releaseUploadLease(userId, sessionId, leaseToken);
      await cancelUploadSession(userId, sessionId).catch(() => {});
    }
    if (error instanceof UploadQuotaError) return Response.json({ error: error.message }, { status: 507 });
    if (error instanceof UploadDiskCapacityError) return Response.json({ error: error.message }, { status: 507 });
    if (error instanceof UploadDatabaseBusyError) return Response.json({ error: "La base de datos está ocupada; vuelve a intentarlo" }, { status: 503 });
    return Response.json({ error: "No se pudo guardar el archivo; no se creó el registro." }, { status: 500 });
  }
}

/* PATCH: renombrar, favorito, mover, vencimiento */
export async function PATCH(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));
  const id = String(body.id ?? "");
  const file = await db.fileItem.findFirst({ where: { id, userId, deletedAt: null }, include: { folder: { select: { vaultId: true } } } });
  if (!file) return Response.json({ error: "Archivo no encontrado" }, { status: 404 });
  if (!await hasFileVaultAccess(auth, file)) return lockedVaultResponse();

  const data: Record<string, unknown> = {};
  if (typeof body.name === "string" && body.name.trim()) data.name = body.name.trim().slice(0, 180);
  if (typeof body.isFavorite === "boolean") data.isFavorite = body.isFavorite;
  if (body.folderId === null || typeof body.folderId === "string") {
    const nextFolderId = body.folderId || null;
    if (nextFolderId && !await db.folder.findFirst({ where: { id: nextFolderId, userId, deletedAt: null } })) return Response.json({ error: "La carpeta no existe o no te pertenece" }, { status: 404 });
    data.folderId = nextFolderId;
  }
  if (body.vaultId === null || typeof body.vaultId === "string") {
    const nextVaultId = body.vaultId || null;
    if (nextVaultId && !await db.vault.findFirst({ where: { id: nextVaultId, userId } })) return Response.json({ error: "La bóveda no existe o no te pertenece" }, { status: 404 });
    data.vaultId = nextVaultId;
  }
  const finalFolderId = data.folderId !== undefined ? data.folderId as string | null : file.folderId;
  const finalVaultId = data.vaultId !== undefined ? data.vaultId as string | null : file.vaultId;
  let finalFolderVaultId: string | null = null;
  if (finalFolderId) {
    const folder = await db.folder.findFirst({ where: { id: finalFolderId, userId, deletedAt: null }, select: { id: true } });
    if (!folder) return Response.json({ error: "La carpeta no existe o no te pertenece" }, { status: 404 });
    finalFolderVaultId = await getEffectiveFolderVaultId(userId, folder.id);
    if (finalFolderVaultId && finalFolderVaultId !== finalVaultId) return Response.json({ error: "La carpeta pertenece a otra bóveda" }, { status: 400 });
  }
  if (!await hasVaultAccess(auth, finalVaultId) || (finalFolderId && !await hasFolderVaultAccess(auth, finalFolderId))) return lockedVaultResponse();
  if (body.expiresAt === null) data.expiresAt = null;
  else if (typeof body.expiresAt === "string") {
    const expiresAt = new Date(body.expiresAt);
    if (Number.isNaN(expiresAt.getTime())) return Response.json({ error: "La fecha de vencimiento no es válida" }, { status: 400 });
    data.expiresAt = expiresAt;
  }
  const updated = await db.fileItem.update({ where: { id }, data });
  if (data.name) await logActivity(userId, "file_rename", `Renombraste "${file.name}" a "${updated.name}"`);
  return Response.json({ file: { ...updated, sha256: undefined, storagePath: undefined } });
}

/* DELETE: eliminar (papelera) o permanente */
export async function DELETE(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));
  const id = String(body.id ?? "");
  const permanent = body.permanent === true;
  const file = await db.fileItem.findFirst({ where: { id, userId, deletedAt: permanent ? { not: null } : null }, include: { folder: { select: { vaultId: true } } } });
  if (!file) return Response.json({ error: permanent ? "Archivo no encontrado en la papelera" : "Archivo no encontrado" }, { status: 404 });
  if (!await hasFileVaultAccess(auth, file)) return lockedVaultResponse();
  if (permanent) {
    const deleted = await db.fileItem.deleteMany({ where: { id, userId, deletedAt: { not: null } } });
    if (!deleted.count) return Response.json({ error: "El archivo ya no está en la papelera" }, { status: 409 });
    await removeUpload(file.storagePath).catch(() => {});
    await logActivity(userId, "file_delete", `Eliminaste permanentemente "${file.name}"`);
  } else {
    await db.fileItem.update({ where: { id }, data: { deletedAt: new Date() } });
    await logActivity(userId, "file_delete", `Enviaste "${file.name}" a la papelera`);
  }
  return Response.json({ ok: true });
}
