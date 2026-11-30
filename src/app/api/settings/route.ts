import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getAuth, unauthorized, logActivity, hashPassword, verifyPassword } from "@/lib/auth";
import { removeUploads } from "@/lib/file-storage";
import { cancelUserUploadSessions } from "@/lib/upload-sessions";
import { prepareUserUploadRequestsForDeletion } from "@/lib/upload-requests";
import { normalizeStorageAlertThresholds, parseStoredStorageAlertThresholds } from "@/lib/storage-alerts";

export async function GET(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const u = await db.user.findUnique({
    where: { id: auth.user.id },
    select: { id: true, email: true, name: true, avatarColor: true, plan: true, storageLimitMb: true, storageAlertThresholds: true, themePalette: true, themeMode: true, themeAccent: true, density: true, fontSize: true, animations: true, language: true, twoFactorEnabled: true, recoveryPhrase: true, createdAt: true },
  });
  if (!u) return Response.json({ error: "Usuario no encontrado" }, { status: 404 });
  const mfaRecoveryCodesRemaining = u.twoFactorEnabled
    ? await db.mfaRecoveryCode.count({ where: { userId: u.id, consumedAt: null } })
    : 0;
  const { recoveryPhrase, storageAlertThresholds, ...safeUser } = u;
  const user = { ...safeUser, storageAlertThresholds: parseStoredStorageAlertThresholds(storageAlertThresholds), hasRecoveryPhrase: Boolean(recoveryPhrase), mfaRecoveryCodesRemaining, storageLimit: u.storageLimitMb * 1024 * 1024 };
  return Response.json({ user }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function PATCH(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const parsedBody = await req.json().catch(() => null);
  if (!parsedBody || typeof parsedBody !== "object" || Array.isArray(parsedBody)) {
    return Response.json({ error: "Cuerpo de solicitud inválido" }, { status: 400 });
  }
  const body = parsedBody as Record<string, unknown>;

  const data: Record<string, unknown> = {};
  if (typeof body.name === "string" && body.name.trim().length >= 2) data.name = body.name.trim();
  if (typeof body.avatarColor === "string" && /^#[0-9A-Fa-f]{6}$/.test(body.avatarColor)) data.avatarColor = body.avatarColor;
  if (typeof body.language === "string") data.language = body.language;
  if (typeof body.themePalette === "string" && ["blue", "graphite", "emerald", "violet", "sand", "midnight"].includes(body.themePalette)) data.themePalette = body.themePalette;
  if (typeof body.themeMode === "string" && ["light", "dark", "auto"].includes(body.themeMode)) data.themeMode = body.themeMode;
  if (typeof body.themeAccent === "string" && (body.themeAccent === "" || /^#[0-9A-Fa-f]{6}$/.test(body.themeAccent))) data.themeAccent = body.themeAccent;
  if (typeof body.density === "string" && ["comoda", "compacta"].includes(body.density)) data.density = body.density;
  if (typeof body.fontSize === "string" && ["normal", "grande", "xgrande"].includes(body.fontSize)) data.fontSize = body.fontSize;
  if (typeof body.animations === "boolean") data.animations = body.animations;
  if (Object.hasOwn(body, "storageAlertThresholds")) {
    const thresholds = normalizeStorageAlertThresholds(body.storageAlertThresholds);
    if (!thresholds) return Response.json({ error: "Elige uno o más umbrales permitidos, sin repetirlos" }, { status: 400 });
    data.storageAlertThresholds = JSON.stringify(thresholds);
  }

  if (Object.keys(data).length === 0) return Response.json({ error: "Nada que actualizar" }, { status: 400 });

  const user = await db.user.update({ where: { id: userId }, data, select: { id: true, name: true, avatarColor: true, storageAlertThresholds: true, themePalette: true, themeMode: true, themeAccent: true, density: true, fontSize: true, animations: true, language: true } });
  await logActivity(userId, "settings_update", "Ajustes y apariencia actualizados");
  return Response.json({ ok: true, user: { ...user, storageAlertThresholds: parseStoredStorageAlertThresholds(user.storageAlertThresholds) } });
}

/* Eliminar cuenta (borra todo en cascada) */
export async function DELETE(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const body = await req.json().catch(() => ({}));
  const password = String(body.password ?? "");
  const user = await db.user.findUnique({ where: { id: auth.user.id } });
  if (!user || !verifyPassword(password, user.passwordHash)) return Response.json({ error: "Contraseña incorrecta" }, { status: 403 });
  let uploadCleanup: { cancelled: number; busy: number };
  try {
    uploadCleanup = await cancelUserUploadSessions(user.id);
  } catch {
    return Response.json({ error: "No se pudieron limpiar las cargas temporales; inténtalo de nuevo" }, { status: 503 });
  }
  if (uploadCleanup.busy > 0) return Response.json({ error: "Hay una carga en curso; inténtalo de nuevo cuando termine" }, { status: 423 });
  let requestUploads: { busy: boolean; paths: string[] };
  try {
    requestUploads = await prepareUserUploadRequestsForDeletion(user.id);
  } catch {
    return Response.json({ error: "No se pudieron limpiar las recepciones temporales; inténtalo de nuevo" }, { status: 503 });
  }
  if (requestUploads.busy) return Response.json({ error: "Hay una recepción escribiéndose; inténtalo de nuevo cuando termine" }, { status: 423 });
  const files = await db.fileItem.findMany({ where: { userId: user.id }, select: { storagePath: true } });
  const deleted = await db.$transaction(async (tx) => {
    const remainingSessions = await tx.uploadSession.count({ where: { userId: user.id } });
    const activeRequestItems = await tx.uploadRequestItem.count({
      where: { status: "UPLOADING", leaseExpiresAt: { gt: new Date() }, uploadRequest: { is: { ownerId: user.id } } },
    });
    if (remainingSessions > 0 || activeRequestItems > 0) return false;
    const result = await tx.user.deleteMany({ where: { id: user.id } });
    return result.count > 0;
  });
  if (!deleted) return Response.json({ error: "Una carga todavía está activa; inténtalo de nuevo" }, { status: 423 });
  const cleanupWarnings = await removeUploads([...files.map((file) => file.storagePath), ...requestUploads.paths]);
  const res = Response.json({ ok: true, cleanupWarnings });
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.headers.append("Set-Cookie", `aegis_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}`);
  return res;
}
