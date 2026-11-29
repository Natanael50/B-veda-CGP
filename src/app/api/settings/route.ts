import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getAuth, unauthorized, logActivity, hashPassword, verifyPassword } from "@/lib/auth";

export async function GET(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const u = await db.user.findUnique({
    where: { id: auth.user.id },
    select: { id: true, email: true, name: true, avatarColor: true, plan: true, storageLimitMb: true, themePalette: true, themeMode: true, themeAccent: true, density: true, fontSize: true, animations: true, language: true, twoFactorEnabled: true, recoveryPhrase: true, createdAt: true },
  });
  if (!u) return Response.json({ error: "Usuario no encontrado" }, { status: 404 });
  const user = { ...u, storageLimit: u.storageLimitMb * 1024 * 1024 };
  return Response.json({ user });
}

export async function PATCH(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));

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

  if (Object.keys(data).length === 0) return Response.json({ error: "Nada que actualizar" }, { status: 400 });

  const user = await db.user.update({ where: { id: userId }, data, select: { id: true, name: true, avatarColor: true, themePalette: true, themeMode: true, themeAccent: true, density: true, fontSize: true, animations: true, language: true } });
  await logActivity(userId, "settings_update", "Ajustes y apariencia actualizados");
  return Response.json({ ok: true, user });
}

/* Eliminar cuenta (borra todo en cascada) */
export async function DELETE(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const body = await req.json().catch(() => ({}));
  const password = String(body.password ?? "");
  const user = await db.user.findUnique({ where: { id: auth.user.id } });
  if (!user || !verifyPassword(password, user.passwordHash)) return Response.json({ error: "Contraseña incorrecta" }, { status: 403 });
  await db.user.delete({ where: { id: user.id } });
  const res = Response.json({ ok: true });
  res.headers.append("Set-Cookie", `aegis_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`);
  return res;
}
