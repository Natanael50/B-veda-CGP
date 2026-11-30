import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getAuth, unauthorized, logActivity } from "@/lib/auth";
import { fileVaultScopeWhere, getVaultScope, vaultScopeWhere } from "@/lib/vault-access";

/* Centro de seguridad: sesiones activas, dispositivos, alertas, estado */
export async function GET(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const scope = await getVaultScope(userId, auth.session.id);

  const [sessions, failedLogins, invites, credentials, files, notes, backups, user, mfaRecoveryCodesRemaining] = await Promise.all([
    db.session.findMany({ where: { userId, revoked: false, expiresAt: { gt: new Date() } }, orderBy: { lastSeen: "desc" } }),
    db.activity.findMany({ where: { userId, type: { in: ["security_2fa"] } }, orderBy: { createdAt: "desc" }, take: 5 }),
    db.inviteCode.findMany({ where: { userId, revoked: false, expiresAt: { gt: new Date() } } }),
    db.credential.findMany({ where: { userId, deletedAt: null, AND: [vaultScopeWhere(scope)] }, select: { id: true, serviceName: true, updatedAt: true } }),
    db.fileItem.count({ where: { userId, deletedAt: null, AND: [fileVaultScopeWhere(scope)] } }),
    db.note.count({ where: { userId, deletedAt: null, AND: [vaultScopeWhere(scope)] } }),
    db.activity.findMany({ where: { userId, type: "backup_create" }, orderBy: { createdAt: "desc" }, take: 1 }),
    db.user.findUnique({ where: { id: userId }, select: { twoFactorEnabled: true, recoveryPhrase: true, passwordHash: true, createdAt: true } }),
    db.mfaRecoveryCode.count({ where: { userId, consumedAt: null } }),
  ]);

  const securityScore =
    (user?.twoFactorEnabled ? 40 : 0) +
    (user?.recoveryPhrase ? 20 : 0) +
    (invites.length <= 3 ? 10 : 5) +
    (sessions.length <= 3 ? 10 : 6) +
    (files > 0 || notes > 0 ? 10 : 0) +
    (credentials.length > 0 ? 10 : 0);

  return Response.json({
    sessions: sessions.map((s) => ({ id: s.id, device: s.device, location: s.location, createdAt: s.createdAt, lastSeen: s.lastSeen, current: s.id === auth.session.id, kind: s.kind })),
    alerts: failedLogins,
    activeInvites: invites.length,
    credentials: credentials.length,
    twoFactorEnabled: user?.twoFactorEnabled ?? false,
    mfaRecoveryCodesRemaining: user?.twoFactorEnabled ? mfaRecoveryCodesRemaining : 0,
    hasRecoveryPhrase: Boolean(user?.recoveryPhrase),
    lastBackup: backups[0]?.createdAt ?? null,
    securityScore: Math.min(100, securityScore),
  });
}

export async function POST(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));
  const action = String(body.action ?? "");

  if (action === "revoke-session") {
    const id = String(body.id ?? "");
    await db.session.updateMany({ where: { id, userId }, data: { revoked: true } });
    await logActivity(userId, "session_revoke", "Cerraste una sesión remotamente");
    return Response.json({ ok: true });
  }
  if (action === "revoke-others") {
    await db.session.updateMany({ where: { userId, revoked: false, id: { not: auth.session.id } }, data: { revoked: true } });
    await logActivity(userId, "session_revoke", "Cerraste todas las demás sesiones");
    return Response.json({ ok: true });
  }
  return Response.json({ error: "Acción desconocida" }, { status: 400 });
}
