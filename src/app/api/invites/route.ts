import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getAuth, unauthorized, forbidden, logActivity, generateInviteCode } from "@/lib/auth";
import { hasFileVaultAccess, hasFolderVaultAccess } from "@/lib/vault-access";

/* Códigos de invitación: listar, crear, revocar */
export async function GET(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const candidates = await db.inviteCode.findMany({ where: { userId }, orderBy: { createdAt: "desc" } });
  const invites = [] as typeof candidates;
  for (const invite of candidates) {
    if (invite.targetType === "FILE") {
      const target = await db.fileItem.findFirst({ where: { id: invite.targetId, userId }, include: { folder: { select: { vaultId: true } } } });
      if (target && !await hasFileVaultAccess(auth, target)) continue;
    } else {
      const target = await db.folder.findFirst({ where: { id: invite.targetId, userId } });
      if (target && !await hasFolderVaultAccess(auth, target.id)) continue;
    }
    invites.push(invite);
  }
  const now = new Date();
  return Response.json({
    invites: invites.map((i) => ({
      ...i,
      active: !i.revoked && i.expiresAt > now,
    })),
  });
}

export async function POST(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return forbidden("Los invitados no pueden crear códigos");
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));

  const targetType = body.targetType === "FOLDER" ? "FOLDER" : "FILE";
  const targetId = String(body.targetId ?? "");
  if (!targetId) return Response.json({ error: "Elige un archivo o carpeta" }, { status: 400 });
  if (body.permission === "EDIT") {
    return Response.json({ error: "El permiso de edición aún no está implementado; crea una invitación de solo lectura." }, { status: 400 });
  }

  let targetName = "";
  if (targetType === "FILE") {
    const file = await db.fileItem.findFirst({ where: { id: targetId, userId, deletedAt: null }, include: { folder: { select: { vaultId: true } } } });
    if (!file) return Response.json({ error: "Archivo no encontrado" }, { status: 404 });
    if (!await hasFileVaultAccess(auth, file)) return Response.json({ error: "Desbloquea primero la bóveda que contiene el archivo" }, { status: 423 });
    targetName = file.name;
  } else {
    const folder = await db.folder.findFirst({ where: { id: targetId, userId, deletedAt: null } });
    if (!folder) return Response.json({ error: "Carpeta no encontrada" }, { status: 404 });
    if (!await hasFolderVaultAccess(auth, folder.id)) return Response.json({ error: "Desbloquea primero la bóveda que contiene la carpeta" }, { status: 423 });
    targetName = folder.name;
  }

  const days = [1, 7, 30, 365].includes(Number(body.days)) ? Number(body.days) : 7;
  const permission = body.permission === "EDIT" ? "EDIT" : "READ";
  const code = generateInviteCode();

  const invite = await db.inviteCode.create({
    data: { userId, code, targetType, targetId, targetName, permission, expiresAt: new Date(Date.now() + days * 24 * 3600 * 1000) },
  });
  await logActivity(userId, "invite_create", `Creaste una invitación de solo lectura para "${targetName}" (${days} días)`);
  await db.notification.create({ data: { userId, type: "invite", title: "Código de invitación creado", body: `Comparte ${code} para dar acceso ${permission === "READ" ? "de solo lectura" : "de edición"} a "${targetName}". Caduca en ${days} días.` } });
  return Response.json({ invite });
}

export async function PATCH(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const body = await req.json().catch(() => ({}));
  const id = String(body.id ?? "");
  const invite = await db.inviteCode.findFirst({ where: { id, userId: auth.user.id } });
  if (!invite) return Response.json({ error: "Código no encontrado" }, { status: 404 });
  if (body.action === "revoke") {
    await db.inviteCode.update({ where: { id }, data: { revoked: true } });
    await logActivity(auth.user.id, "invite_revoke", `Revocaste una invitación de "${invite.targetName}"`);
    return Response.json({ ok: true });
  }
  if (body.action === "extend") {
    const days = [1, 7, 30, 365].includes(Number(body.days)) ? Number(body.days) : 7;
    const expiresAt = new Date(Date.now() + days * 24 * 3600 * 1000);
    await db.inviteCode.update({ where: { id }, data: { expiresAt, revoked: false } });
    return Response.json({ ok: true, expiresAt });
  }
  return Response.json({ error: "Acción desconocida" }, { status: 400 });
}
