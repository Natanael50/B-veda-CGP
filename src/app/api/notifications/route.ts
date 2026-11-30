import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getAuth, unauthorized } from "@/lib/auth";
import { hasFileVaultAccess, hasFolderVaultAccess } from "@/lib/vault-access";

export async function GET(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const rawNotifications = await db.notification.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 40 });
  const notifications = await Promise.all(rawNotifications.map(async (notification) => {
    if (notification.type !== "invite") return notification;
    const code = notification.body.match(/AEGIS-[A-Z2-9]{4}-[A-Z2-9]{4}/i)?.[0]?.toUpperCase();
    if (!code) return { ...notification, body: "Invitación creada." };
    const invite = await db.inviteCode.findFirst({ where: { userId, code }, select: { targetType: true, targetId: true } });
    if (!invite) return { ...notification, body: "Invitación no disponible." };
    let accessible = false;
    if (invite.targetType === "FILE") {
      const file = await db.fileItem.findFirst({ where: { id: invite.targetId, userId }, select: { vaultId: true, folderId: true } });
      accessible = Boolean(file && await hasFileVaultAccess(auth, file));
    } else {
      const folder = await db.folder.findFirst({ where: { id: invite.targetId, userId }, select: { id: true } });
      accessible = Boolean(folder && await hasFolderVaultAccess(auth, folder.id));
    }
    return accessible ? notification : { ...notification, title: "Invitación", body: "Invitación asociada a una bóveda bloqueada." };
  }));
  const unread = notifications.filter((n) => !n.read).length;
  return Response.json({ notifications, unread });
}

export async function POST(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const body = await req.json().catch(() => ({}));
  const action = String(body.action ?? "");

  if (action === "read") {
    await db.notification.updateMany({ where: { id: String(body.id ?? ""), userId: auth.user.id }, data: { read: true } });
    return Response.json({ ok: true });
  }
  if (action === "read-all") {
    await db.notification.updateMany({ where: { userId: auth.user.id }, data: { read: true } });
    return Response.json({ ok: true });
  }
  if (action === "delete") {
    await db.notification.deleteMany({ where: { id: String(body.id ?? ""), userId: auth.user.id } });
    return Response.json({ ok: true });
  }
  return Response.json({ error: "Acción desconocida" }, { status: 400 });
}
