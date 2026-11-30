import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getAuth, unauthorized } from "@/lib/auth";
import { fileVaultScopeWhere, folderVaultScopeWhere, getFolderVaultIds, getVaultScope, vaultScopeWhere } from "@/lib/vault-access";

const RESOURCE_ACTIVITY_TYPES = ["file_upload", "file_download", "file_rename", "file_delete", "file_restore", "note_create", "note_update", "note_delete", "folder_create", "credential_create", "credential_update", "credential_delete", "backup_create", "export_data", "vault_create", "vault_update", "vault_delete", "vault_unlock", "invite_create", "invite_revoke"];

export async function GET(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth) return unauthorized();
  if (auth.session.kind !== "AUTH") return Response.json({ error: "Sesión de invitado" }, { status: 403 });
  const userId = auth.user.id;
  const scope = await getVaultScope(userId, auth.session.id);
  const fileWhere = { userId, deletedAt: null, AND: [fileVaultScopeWhere(scope)] };
  const folderWhere = { userId, deletedAt: null, AND: [folderVaultScopeWhere(scope)] };
  const [fileAgg, recentFiles, favoriteFiles, foldersCount, vaultsCount, notesCount, credCount, activities, mediaCount, docCount, rawInvites, notifications] = await Promise.all([
    db.fileItem.aggregate({ where: fileWhere, _sum: { size: true } }),
    db.fileItem.findMany({ where: fileWhere, orderBy: { updatedAt: "desc" }, take: 6, select: { id: true, name: true, size: true, category: true, mimeType: true, updatedAt: true, isFavorite: true } }),
    db.fileItem.findMany({ where: { ...fileWhere, isFavorite: true }, orderBy: { updatedAt: "desc" }, take: 5, select: { id: true, name: true, size: true, category: true, updatedAt: true } }),
    db.folder.count({ where: folderWhere }),
    db.vault.count({ where: { userId } }),
    db.note.count({ where: { userId, deletedAt: null, AND: [vaultScopeWhere(scope)] } }),
    db.credential.count({ where: { userId, deletedAt: null, AND: [vaultScopeWhere(scope)] } }),
    db.activity.findMany({ where: { userId, ...(scope.lockedVaultIds.length ? { type: { notIn: RESOURCE_ACTIVITY_TYPES } } : {}) }, orderBy: { createdAt: "desc" }, take: 12 }),
    db.fileItem.count({ where: { ...fileWhere, category: { in: ["imagen", "video"] } } }),
    db.fileItem.count({ where: { ...fileWhere, category: { in: ["pdf", "documento", "hoja_calculo", "presentacion", "texto"] } } }),
    db.inviteCode.findMany({ where: { userId, revoked: false, expiresAt: { gt: new Date() } }, orderBy: { createdAt: "desc" }, take: 12, select: { id: true, targetType: true, targetId: true, targetName: true, permission: true, expiresAt: true, uses: true, createdAt: true } }),
    db.notification.findMany({ where: { userId, read: false }, orderBy: { createdAt: "desc" }, take: 6, select: { id: true } }),
  ]);
  const visibleInvites = [] as typeof rawInvites;
  for (const invite of rawInvites) {
    let targetVaultIds: string[];
    if (invite.targetType === "FILE") {
      const target = await db.fileItem.findFirst({ where: { id: invite.targetId, userId }, select: { vaultId: true, folderId: true } });
      if (!target) continue;
      targetVaultIds = [...(target.vaultId ? [target.vaultId] : []), ...await getFolderVaultIds(userId, target.folderId)];
    } else {
      const target = await db.folder.findFirst({ where: { id: invite.targetId, userId }, select: { id: true } });
      if (!target) continue;
      targetVaultIds = await getFolderVaultIds(userId, target.id);
    }
    if (targetVaultIds.some((vaultId) => !scope.visibleVaultIds.includes(vaultId))) continue;
    visibleInvites.push(invite);
    if (visibleInvites.length === 3) break;
  }
  return Response.json({
    storage: { used: fileAgg._sum.size ?? 0, limit: auth.user.storageLimit },
    counts: { folders: foldersCount, vaults: vaultsCount, notes: notesCount, credentials: credCount, media: mediaCount, documents: docCount },
    recentFiles,
    favoriteFiles,
    activity: activities.slice(0, 8),
    invitesExpiring: visibleInvites.map((invite) => ({ ...invite, code: "AEGIS-••••-••••" })),
    unreadNotifications: notifications.length,
  }, { headers: { "Cache-Control": "private, no-store" } });
}
