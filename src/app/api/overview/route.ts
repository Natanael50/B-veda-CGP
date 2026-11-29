import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getAuth, unauthorized, storageUsed } from "@/lib/auth";

export async function GET(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth) return unauthorized();
  if (auth.session.kind !== "AUTH") return Response.json({ error: "Sesión de invitado" }, { status: 403 });
  const userId = auth.user.id;

  const [used, recentFiles, favoriteFiles, foldersCount, vaultsCount, notesCount, credCount, activity, mediaCount, docCount, invites, notifications] = await Promise.all([
    storageUsed(userId),
    db.fileItem.findMany({ where: { userId, deletedAt: null }, orderBy: { updatedAt: "desc" }, take: 6, select: { id: true, name: true, size: true, category: true, mimeType: true, updatedAt: true, isFavorite: true } }),
    db.fileItem.findMany({ where: { userId, deletedAt: null, isFavorite: true }, orderBy: { updatedAt: "desc" }, take: 5, select: { id: true, name: true, size: true, category: true, updatedAt: true } }),
    db.folder.count({ where: { userId, deletedAt: null } }),
    db.vault.count({ where: { userId } }),
    db.note.count({ where: { userId, deletedAt: null } }),
    db.credential.count({ where: { userId, deletedAt: null } }),
    db.activity.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 8 }),
    db.fileItem.count({ where: { userId, deletedAt: null, category: { in: ["imagen", "video"] } } }),
    db.fileItem.count({ where: { userId, deletedAt: null, category: { in: ["pdf", "documento", "hoja_calculo", "presentacion", "texto"] } } }),
    db.inviteCode.findMany({ where: { userId, revoked: false, expiresAt: { gt: new Date() } }, orderBy: { createdAt: "desc" }, take: 3 }),
    db.notification.findMany({ where: { userId, read: false }, orderBy: { createdAt: "desc" }, take: 6 }),
  ]);

  const unreadNotifications = notifications.length;

  return Response.json({
    storage: { used, limit: auth.user.storageLimit },
    counts: { folders: foldersCount, vaults: vaultsCount, notes: notesCount, credentials: credCount, media: mediaCount, documents: docCount },
    recentFiles,
    favoriteFiles,
    activity,
    invitesExpiring: invites,
    unreadNotifications,
  });
}
