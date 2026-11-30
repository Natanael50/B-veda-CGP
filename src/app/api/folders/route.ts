import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getAuth, unauthorized, forbidden, logActivity } from "@/lib/auth";
import { collectFolderTreeIds, getFolderTreeIds } from "@/lib/folder-tree";
import { removeUploads } from "@/lib/file-storage";
import { canPermanentlyDeleteFolder } from "@/lib/trash-policy";
import { folderVaultScopeWhere, getEffectiveFolderVaultId, getVaultScope, hasFolderVaultAccess, hasFileVaultAccess, hasVaultAccess, lockedVaultResponse } from "@/lib/vault-access";

async function folderTreeAccessible(userId: string, rootId: string, auth: NonNullable<Awaited<ReturnType<typeof getAuth>>>) {
  const ids = await getFolderTreeIds(userId, rootId);
  const [folders, files] = await Promise.all([
    db.folder.findMany({ where: { userId, id: { in: ids } }, select: { id: true, vaultId: true } }),
    db.fileItem.findMany({ where: { userId, folderId: { in: ids } }, select: { vaultId: true, folderId: true } }),
  ]);
  for (const folder of folders) if (!await hasFolderVaultAccess(auth, folder.id)) return false;
  for (const file of files) if (!await hasFileVaultAccess(auth, file)) return false;
  return true;
}

/* Carpetas: crear, listar, renombrar, eliminar (papelera) */
export async function GET(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth) return unauthorized();
  const userId = auth.user.id;
  const sp = req.nextUrl.searchParams;
  const isGuest = auth.session.kind === "INVITE";

  if (isGuest && auth.invite) {
    if (auth.invite.targetType !== "FOLDER") return forbidden("El código solo da acceso a un archivo");
    // Solo la carpeta compartida y sus subcarpetas
    const folders = await db.folder.findMany({ where: { userId, deletedAt: null, id: auth.invite.targetId } });
    return Response.json({ folders });
  }

  if (sp.get("deleted") === "1") {
    const scope = await getVaultScope(userId, auth.session.id);
    const folders = await db.folder.findMany({ where: { userId, deletedAt: { not: null }, AND: [folderVaultScopeWhere(scope)] }, orderBy: { deletedAt: "desc" } });
    return Response.json({ folders });
  }
  const parentId = sp.get("parentId") || null;
  const vaultId = sp.get("vaultId");
  if (vaultId && !await hasVaultAccess(auth, vaultId)) {
    const exists = await db.vault.findFirst({ where: { id: vaultId, userId }, select: { id: true } });
    return exists ? lockedVaultResponse() : Response.json({ error: "Bóveda no encontrada" }, { status: 404 });
  }
  if (sp.get("all") === "1") {
    const scope = await getVaultScope(userId, auth.session.id);
    const where: Record<string, unknown> = { userId, deletedAt: null, AND: [folderVaultScopeWhere(scope)] };
    if (vaultId) where.vaultId = vaultId;
    const folders = await db.folder.findMany({ where, orderBy: { name: "asc" }, take: 500 });
    return Response.json({ folders }, { headers: { "Cache-Control": "private, no-store" } });
  }
  if (parentId && parentId !== "root") {
    const parent = await db.folder.findFirst({ where: { id: parentId, userId, deletedAt: null } });
    if (parent && !await hasFolderVaultAccess(auth, parent.id)) return lockedVaultResponse();
  }
  const scope = await getVaultScope(userId, auth.session.id);
  const where: Record<string, unknown> = { userId, deletedAt: null, parentId: parentId === "root" ? null : parentId, AND: [folderVaultScopeWhere(scope)] };
  if (vaultId) where.vaultId = vaultId;
  const folders = await db.folder.findMany({ where, orderBy: { name: "asc" } });
  return Response.json({ folders });
}

export async function POST(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return forbidden("Los invitados no pueden crear carpetas");
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));
  const name = String(body.name ?? "").trim().slice(0, 120);
  if (!name) return Response.json({ error: "Escribe un nombre para la carpeta" }, { status: 400 });
  const parentId = String(body.parentId ?? "") || null;
  const requestedVaultId = String(body.vaultId ?? "") || null;
  const [parent, requestedVault] = await Promise.all([
    parentId ? db.folder.findFirst({ where: { id: parentId, userId, deletedAt: null } }) : null,
    requestedVaultId ? db.vault.findFirst({ where: { id: requestedVaultId, userId } }) : null,
  ]);
  if (parentId && !parent) return Response.json({ error: "La carpeta superior no existe o no te pertenece" }, { status: 404 });
  if (requestedVaultId && !requestedVault) return Response.json({ error: "La bóveda no existe o no te pertenece" }, { status: 404 });
  const parentVaultId = parent ? await getEffectiveFolderVaultId(userId, parent.id) : null;
  if (parentVaultId && requestedVaultId && parentVaultId !== requestedVaultId) {
    return Response.json({ error: "La carpeta superior pertenece a otra bóveda" }, { status: 400 });
  }
  const vaultId = requestedVaultId || parentVaultId || null;
  if (!await hasVaultAccess(auth, vaultId) || (parent && !await hasFolderVaultAccess(auth, parent.id))) return lockedVaultResponse();
  const folder = await db.folder.create({
    data: { userId, name, parentId, vaultId, color: body.color || "#315EFB" },
  });
  await logActivity(userId, "folder_create", `Creaste la carpeta "${name}"`);
  return Response.json({ folder });
}

export async function PATCH(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));
  const id = String(body.id ?? "");
  const folder = await db.folder.findFirst({ where: { id, userId, deletedAt: null } });
  if (!folder) return Response.json({ error: "Carpeta no encontrada" }, { status: 404 });
  const currentVaultId = await getEffectiveFolderVaultId(userId, folder.id);
  if (!await hasFolderVaultAccess(auth, folder.id)) return lockedVaultResponse();
  const data: Record<string, unknown> = {};
  if (typeof body.name === "string" && body.name.trim()) data.name = body.name.trim().slice(0, 120);
  if (body.parentId !== undefined) {
    const nextParentId = String(body.parentId ?? "") || null;
    if (nextParentId) {
      const parent = await db.folder.findFirst({ where: { id: nextParentId, userId, deletedAt: null } });
      if (!parent) return Response.json({ error: "La carpeta superior no existe o no te pertenece" }, { status: 404 });
      const nextParentVaultId = await getEffectiveFolderVaultId(userId, parent.id);
      if (!await hasFolderVaultAccess(auth, parent.id)) return lockedVaultResponse();
      if (nextParentId === id || (await getFolderTreeIds(userId, id)).includes(nextParentId)) {
        return Response.json({ error: "No puedes mover una carpeta dentro de sí misma o de una subcarpeta" }, { status: 400 });
      }
      if (currentVaultId && nextParentVaultId && currentVaultId !== nextParentVaultId) {
        return Response.json({ error: "No puedes combinar carpetas de bóvedas distintas" }, { status: 400 });
      }
    }
    data.parentId = nextParentId;
  }
  if (typeof body.vaultId === "string") {
    const nextVaultId = body.vaultId || null;
    if (nextVaultId && !await db.vault.findFirst({ where: { id: nextVaultId, userId } })) {
      return Response.json({ error: "La bóveda no existe o no te pertenece" }, { status: 404 });
    }
    if (!await hasVaultAccess(auth, nextVaultId)) return lockedVaultResponse();
    data.vaultId = nextVaultId;
  }
  if (typeof body.color === "string") data.color = body.color;
  const updated = await db.folder.update({ where: { id }, data });
  if (data.name) await logActivity(userId, "folder_create", `Renombraste la carpeta "${folder.name}" a "${updated.name}"`);
  return Response.json({ folder: updated });
}

export async function DELETE(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));
  const id = String(body.id ?? "");
  const permanent = body.permanent === true;
  const folder = await db.folder.findFirst({ where: { id, userId, deletedAt: permanent ? { not: null } : null } });
  if (!folder) return Response.json({ error: "Carpeta no encontrada" }, { status: 404 });
  if (!await folderTreeAccessible(userId, id, auth)) return lockedVaultResponse();

  if (permanent) {
    const deletion = await db.$transaction(async (tx) => {
      const current = await tx.folder.findFirst({ where: { id, userId, deletedAt: { not: null } } });
      if (!current) return { status: "missing" as const, files: [] as { storagePath: string }[] };
      const ids = await collectFolderTreeIds(
        id,
        async (folderId) => Boolean(await tx.folder.findFirst({ where: { id: folderId, userId }, select: { id: true } })),
        async (parentIds) => (await tx.folder.findMany({ where: { userId, parentId: { in: parentIds } }, select: { id: true } })).map((child) => child.id),
      );
      const [activeFolders, activeFiles] = await Promise.all([
        tx.folder.count({ where: { userId, id: { in: ids }, deletedAt: null } }),
        tx.fileItem.count({ where: { userId, folderId: { in: ids }, deletedAt: null } }),
      ]);
      if (!canPermanentlyDeleteFolder(Boolean(current.deletedAt), activeFolders > 0 || activeFiles > 0)) {
        return { status: "active" as const, files: [] as { storagePath: string }[] };
      }
      const files = await tx.fileItem.findMany({ where: { userId, folderId: { in: ids }, deletedAt: { not: null } }, select: { storagePath: true } });
      await tx.fileItem.deleteMany({ where: { userId, folderId: { in: ids }, deletedAt: { not: null } } });
      await tx.folder.deleteMany({ where: { userId, id: { in: ids }, deletedAt: { not: null } } });
      return { status: "deleted" as const, files };
    });
    if (deletion.status === "missing") return Response.json({ error: "La carpeta ya no está en la papelera" }, { status: 409 });
    if (deletion.status === "active") return Response.json({ error: "La carpeta contiene elementos activos; restáurala y organiza esos elementos antes de borrarla." }, { status: 409 });
    const cleanupFailures = await removeUploads(deletion.files.map((file) => file.storagePath));
    if (cleanupFailures) console.error(`AEGIS: ${cleanupFailures} archivo(s) no pudieron eliminarse del almacenamiento tras borrar una carpeta.`);
  } else {
    const ids = await getFolderTreeIds(userId, id);
    const deletedAt = new Date();
    await db.$transaction([
      db.folder.updateMany({ where: { userId, id: { in: ids }, deletedAt: null }, data: { deletedAt } }),
      db.fileItem.updateMany({ where: { userId, folderId: { in: ids }, deletedAt: null }, data: { deletedAt } }),
    ]);
    await logActivity(userId, "folder_delete", `Envaste la carpeta "${folder.name}" a la papelera`);
  }
  return Response.json({ ok: true });
}
