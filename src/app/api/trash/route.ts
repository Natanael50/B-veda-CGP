import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getAuth, unauthorized, logActivity } from "@/lib/auth";
import { collectFolderTreeIds, getFolderTreeIds } from "@/lib/folder-tree";
import { removeUploads } from "@/lib/file-storage";
import { canPermanentlyDeleteFolder } from "@/lib/trash-policy";
import { fileVaultScopeWhere, folderVaultScopeWhere, getVaultScope, hasFileVaultAccess, hasFolderVaultAccess, hasVaultAccess, lockedVaultResponse, vaultScopeWhere } from "@/lib/vault-access";
import { isValidPinFormat, verifyPinWithLockout } from "@/lib/pin-attempts";

async function folderTreeAccessible(userId: string, rootId: string, auth: NonNullable<Awaited<ReturnType<typeof getAuth>>>) {
  const ids = await getFolderTreeIds(userId, rootId);
  const [folders, files] = await Promise.all([
    db.folder.findMany({ where: { userId, id: { in: ids } }, select: { id: true, vaultId: true } }),
    db.fileItem.findMany({ where: { userId, folderId: { in: ids } }, select: { folderId: true, vaultId: true } }),
  ]);
  for (const folder of folders) if (!await hasFolderVaultAccess(auth, folder.id)) return false;
  for (const file of files) if (!await hasFileVaultAccess(auth, file)) return false;
  return true;
}

/* Papelera: filtrar y mutar solo elementos de bóvedas accesibles en esta sesión. */
export async function GET(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const scope = await getVaultScope(userId, auth.session.id);
  const [files, folders, notes] = await Promise.all([
    db.fileItem.findMany({ where: { userId, deletedAt: { not: null }, AND: [fileVaultScopeWhere(scope)] }, orderBy: { deletedAt: "desc" }, select: { id: true, name: true, size: true, category: true, deletedAt: true } }),
    db.folder.findMany({ where: { userId, deletedAt: { not: null }, AND: [folderVaultScopeWhere(scope)] }, orderBy: { deletedAt: "desc" }, select: { id: true, name: true, deletedAt: true } }),
    db.note.findMany({ where: { userId, deletedAt: { not: null }, AND: [vaultScopeWhere(scope)] }, orderBy: { deletedAt: "desc" }, select: { id: true, title: true, deletedAt: true } }),
  ]);
  return Response.json({ files, folders, notes }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));
  const action = String(body.action ?? "");

  if (action === "restore") {
    const id = String(body.id ?? "");
    const kind = String(body.kind ?? "");
    if (kind === "file") {
      const file = await db.fileItem.findFirst({ where: { id, userId, deletedAt: { not: null } }, include: { folder: { select: { vaultId: true } } } });
      if (!file) return Response.json({ error: "Archivo no encontrado en la papelera" }, { status: 404 });
      if (!await hasFileVaultAccess(auth, file)) return lockedVaultResponse();
      await db.fileItem.update({ where: { id }, data: { deletedAt: null } });
      await logActivity(userId, "file_restore", `Restauraste "${file.name}" desde la papelera`);
    } else if (kind === "folder") {
      const folder = await db.folder.findFirst({ where: { id, userId, deletedAt: { not: null } } });
      if (!folder) return Response.json({ error: "Carpeta no encontrada en la papelera" }, { status: 404 });
      if (!await folderTreeAccessible(userId, id, auth)) return lockedVaultResponse();
      if (folder.parentId) {
        const parent = await db.folder.findFirst({ where: { id: folder.parentId, userId }, select: { deletedAt: true } });
        if (parent?.deletedAt) return Response.json({ error: "Restaura primero la carpeta superior" }, { status: 409 });
      }
      const ids = await getFolderTreeIds(userId, id);
      await db.$transaction([
        db.folder.updateMany({ where: { userId, id: { in: ids }, deletedAt: folder.deletedAt }, data: { deletedAt: null } }),
        db.fileItem.updateMany({ where: { userId, folderId: { in: ids }, deletedAt: folder.deletedAt }, data: { deletedAt: null } }),
      ]);
      await logActivity(userId, "file_restore", `Restauraste la carpeta "${folder.name}" desde la papelera`);
    } else if (kind === "note") {
      const note = await db.note.findFirst({ where: { id, userId, deletedAt: { not: null } } });
      if (!note) return Response.json({ error: "Nota no encontrada en la papelera" }, { status: 404 });
      if (!await hasVaultAccess(auth, note.vaultId)) return lockedVaultResponse();
      await db.note.update({ where: { id }, data: { deletedAt: null } });
      await logActivity(userId, "file_restore", `Restauraste la nota "${note.title}" desde la papelera`);
    } else return Response.json({ error: "Tipo de elemento inválido" }, { status: 400 });
    return Response.json({ ok: true });
  }

  if (action === "delete-permanent") {
    const id = String(body.id ?? "");
    const kind = String(body.kind ?? "");
    if (kind === "file") {
      const file = await db.fileItem.findFirst({ where: { id, userId, deletedAt: { not: null } }, include: { folder: { select: { vaultId: true } } } });
      if (!file) return Response.json({ error: "Archivo no encontrado en la papelera" }, { status: 404 });
      if (!await hasFileVaultAccess(auth, file)) return lockedVaultResponse();
      const deleted = await db.fileItem.deleteMany({ where: { id, userId, deletedAt: { not: null } } });
      if (!deleted.count) return Response.json({ error: "El archivo ya no está en la papelera" }, { status: 409 });
      const cleanupFailures = await removeUploads([file.storagePath]);
      if (cleanupFailures) return Response.json({ ok: true, cleanupWarnings: cleanupFailures });
    } else if (kind === "folder") {
      const folder = await db.folder.findFirst({ where: { id, userId, deletedAt: { not: null } } });
      if (!folder) return Response.json({ error: "Carpeta no encontrada en la papelera" }, { status: 404 });
      if (!await folderTreeAccessible(userId, id, auth)) return lockedVaultResponse();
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
        if (!canPermanentlyDeleteFolder(Boolean(current.deletedAt), activeFolders > 0 || activeFiles > 0)) return { status: "active" as const, files: [] as { storagePath: string }[] };
        const files = await tx.fileItem.findMany({ where: { userId, folderId: { in: ids }, deletedAt: { not: null } }, select: { storagePath: true } });
        await tx.fileItem.deleteMany({ where: { userId, folderId: { in: ids }, deletedAt: { not: null } } });
        await tx.folder.deleteMany({ where: { userId, id: { in: ids }, deletedAt: { not: null } } });
        return { status: "deleted" as const, files };
      });
      if (deletion.status === "missing") return Response.json({ error: "La carpeta ya no está en la papelera" }, { status: 409 });
      if (deletion.status === "active") return Response.json({ error: "La carpeta contiene elementos activos; restáurala y organiza esos elementos antes de borrarla." }, { status: 409 });
      const cleanupFailures = await removeUploads(deletion.files.map((file) => file.storagePath));
      if (cleanupFailures) return Response.json({ ok: true, cleanupWarnings: cleanupFailures });
    } else if (kind === "note") {
      const note = await db.note.findFirst({ where: { id, userId, deletedAt: { not: null } } });
      if (!note) return Response.json({ error: "Nota no encontrada en la papelera" }, { status: 404 });
      if (!await hasVaultAccess(auth, note.vaultId)) return lockedVaultResponse();
      if (note.pinHash) {
        const pin = typeof body.pin === "string" ? body.pin : "";
        if (!isValidPinFormat(pin)) return Response.json({ error: "Se requiere el PIN de la nota (4 a 12 dígitos)" }, { status: 400 });
        const checked = await verifyPinWithLockout("note", id, userId, pin);
        if (checked.status === "locked") return Response.json({ error: "pin_locked", lockedUntil: checked.lockedUntil.toISOString() }, { status: 423 });
        if (checked.status !== "ok") return Response.json({ error: "pin_incorrect", attemptsRemaining: checked.status === "invalid" ? checked.attemptsRemaining : 0 }, { status: 423 });
      }
      const result = await db.note.deleteMany({ where: { id, userId, deletedAt: { not: null } } });
      if (!result.count) return Response.json({ error: "Nota no encontrada en la papelera" }, { status: 404 });
    } else return Response.json({ error: "Tipo de elemento inválido" }, { status: 400 });
    return Response.json({ ok: true });
  }

  if (action === "empty") {
    const scope = await getVaultScope(userId, auth.session.id);
    if (scope.lockedVaultIds.length) {
      const [lockedFiles, lockedFolders, lockedNotes] = await Promise.all([
        db.fileItem.count({ where: { userId, deletedAt: { not: null }, OR: [{ vaultId: { in: scope.lockedVaultIds } }, { folderId: { in: scope.lockedFolderIds } }] } }),
        db.folder.count({ where: { userId, deletedAt: { not: null }, OR: [{ vaultId: { in: scope.lockedVaultIds } }, { id: { in: scope.lockedFolderIds } }] } }),
        db.note.count({ where: { userId, deletedAt: { not: null }, vaultId: { in: scope.lockedVaultIds } } }),
      ]);
      if (lockedFiles + lockedFolders + lockedNotes > 0) return lockedVaultResponse();
    }
    const deletion = await db.$transaction(async (tx) => {
      const deletedFolders = await tx.folder.findMany({ where: { userId, deletedAt: { not: null } }, select: { id: true, parentId: true } });
      const deletedIds = new Set(deletedFolders.map((folder) => folder.id));
      const roots = deletedFolders.filter((folder) => !folder.parentId || !deletedIds.has(folder.parentId));
      const traversalRoots = roots.length ? roots : deletedFolders;
      const folderIds = new Set<string>();
      for (const folder of traversalRoots) {
        const branch = await collectFolderTreeIds(
          folder.id,
          async (folderId) => Boolean(await tx.folder.findFirst({ where: { id: folderId, userId }, select: { id: true } })),
          async (parentIds) => (await tx.folder.findMany({ where: { userId, parentId: { in: parentIds } }, select: { id: true } })).map((child) => child.id),
        );
        for (const id of branch) folderIds.add(id);
      }
      const ids = [...folderIds];
      const [activeFolders, activeFiles] = await Promise.all([
        ids.length ? tx.folder.count({ where: { userId, id: { in: ids }, deletedAt: null } }) : 0,
        ids.length ? tx.fileItem.count({ where: { userId, folderId: { in: ids }, deletedAt: null } }) : 0,
      ]);
      if (activeFolders > 0 || activeFiles > 0) return { blocked: true, files: [] as { storagePath: string }[] };
      const files = await tx.fileItem.findMany({ where: { userId, deletedAt: { not: null } }, select: { storagePath: true } });
      await tx.fileItem.deleteMany({ where: { userId, deletedAt: { not: null } } });
      await tx.folder.deleteMany({ where: { userId, id: { in: ids }, deletedAt: { not: null } } });
      await tx.note.deleteMany({ where: { userId, deletedAt: { not: null } } });
      return { blocked: false, files };
    });
    if (deletion.blocked) return Response.json({ error: "No se puede vaciar la papelera: hay elementos activos dentro de carpetas eliminadas." }, { status: 409 });
    const cleanupFailures = await removeUploads(deletion.files.map((file) => file.storagePath));
    await logActivity(userId, "trash_empty", "Vaciaste la papelera permanentemente");
    return Response.json({ ok: true, cleanupWarnings: cleanupFailures });
  }
  return Response.json({ error: "Acción desconocida" }, { status: 400 });
}
