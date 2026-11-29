import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  SESSION_COOKIE, MAX_FAILED_ATTEMPTS, LOCK_MINUTES,
  hashPassword, verifyPassword, createSession, sessionCookieOptions,
  getAuth, logActivity, notify, generateTotpSecret, verifyTotp, otpauthUri,
} from "@/lib/auth";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function GET(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth) return Response.json({ authenticated: false }, { status: 200 });
  return Response.json({ authenticated: true, ...auth });
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const action = body.action;
  const ua = req.headers.get("user-agent") || "";

  /* ---------- REGISTRO ---------- */
  if (action === "register") {
    const name = String(body.name ?? "").trim();
    const email = String(body.email ?? "").trim().toLowerCase();
    const password = String(body.password ?? "");
    const confirm = String(body.confirm ?? "");
    const terms = Boolean(body.terms);
    if (!name || name.length < 2) return Response.json({ error: "Escribe tu nombre completo" }, { status: 400 });
    if (!EMAIL_RE.test(email)) return Response.json({ error: "El correo electrónico no es válido" }, { status: 400 });
    if (password.length < 8) return Response.json({ error: "La contraseña debe tener al menos 8 caracteres" }, { status: 400 });
    if (password !== confirm) return Response.json({ error: "Las contraseñas no coinciden" }, { status: 400 });
    if (!terms) return Response.json({ error: "Debes aceptar los términos de servicio" }, { status: 400 });
    const exists = await db.user.findUnique({ where: { email } });
    if (exists) return Response.json({ error: "Ya existe una cuenta con este correo" }, { status: 409 });

    const user = await db.user.create({
      data: { name, email, passwordHash: hashPassword(password), avatarColor: "#315EFB" },
    });
    await db.vault.create({ data: { userId: user.id, name: "Personal", description: "Archivos personales y documentos privados", icon: "user", color: "#315EFB" } });
    const session = await createSession(user.id, ua);
    await logActivity(user.id, "register", `Se creó la cuenta ${email}`);
    await notify(user.id, "account", "¡Bienvenido a AEGIS VAULT!", "Tu espacio digital está listo. Crea tu primera bóveda o sube un archivo.");
    const res = NextResponse.json({ ok: true });
    res.cookies.set(SESSION_COOKIE, session.token, sessionCookieOptions(14 * 24 * 3600));
    return res;
  }

  /* ---------- LOGIN ---------- */
  if (action === "login") {
    const email = String(body.email ?? "").trim().toLowerCase();
    const password = String(body.password ?? "");
    const user = await db.user.findUnique({ where: { email } });
    if (!user) return Response.json({ error: "Correo o contraseña incorrectos" }, { status: 401 });
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      const mins = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60000);
      return Response.json({ error: `Cuenta bloqueada temporalmente por intentos fallidos. Intenta en ${mins} min.` }, { status: 423 });
    }
    if (!verifyPassword(password, user.passwordHash)) {
      const failed = user.failedAttempts + 1;
      const lock = failed >= MAX_FAILED_ATTEMPTS;
      await db.user.update({
        where: { id: user.id },
        data: { failedAttempts: lock ? 0 : failed, lockedUntil: lock ? new Date(Date.now() + LOCK_MINUTES * 60000) : null },
      });
      if (lock) {
        await notify(user.id, "security", "Cuenta bloqueada temporalmente", `Se detectaron ${MAX_FAILED_ATTEMPTS} intentos fallidos de inicio de sesión. La cuenta se bloqueó ${LOCK_MINUTES} minutos.`);
        await logActivity(user.id, "security_2fa", "Cuenta bloqueada temporalmente por intentos fallidos");
      }
      return Response.json({ error: lock ? "Demasiados intentos fallidos. Cuenta bloqueada temporalmente." : "Correo o contraseña incorrectos" }, { status: lock ? 423 : 401 });
    }
    if (user.twoFactorEnabled && user.twoFactorSecret) {
      const code = String(body.totp ?? "").trim();
      if (!code) return Response.json({ error: "required_2fa" }, { status: 401 });
      if (!verifyTotp(user.twoFactorSecret, code)) {
        await db.user.update({ where: { id: user.id }, data: { failedAttempts: user.failedAttempts + 1 } });
        return Response.json({ error: "Código de verificación incorrecto" }, { status: 401 });
      }
    }
    await db.user.update({ where: { id: user.id }, data: { failedAttempts: 0, lockedUntil: null } });
    const session = await createSession(user.id, ua);
    await logActivity(user.id, "login", `Sesión iniciada desde ${session.device}`);
    await notify(user.id, "security", "Nuevo inicio de sesión", `Se inició sesión desde ${session.device}. Si no fuiste tú, revisa el centro de seguridad.`);
    const res = NextResponse.json({ ok: true });
    res.cookies.set(SESSION_COOKIE, session.token, sessionCookieOptions(14 * 24 * 3600));
    return res;
  }

  /* ---------- CÓDIGO DE INVITACIÓN (acceso sin cuenta) ---------- */
  if (action === "redeem-invite") {
    const code = String(body.code ?? "").trim().toUpperCase();
    if (!code) return Response.json({ error: "Escribe el código de invitación" }, { status: 400 });
    const invite = await db.inviteCode.findUnique({ where: { code } });
    if (!invite || invite.revoked) return Response.json({ error: "El código de invitación no es válido" }, { status: 404 });
    if (invite.expiresAt < new Date()) return Response.json({ error: "El código de invitación ha caducado" }, { status: 410 });
    const session = await createSession(invite.userId, ua, "INVITE", invite.id);
    await db.inviteCode.update({ where: { id: invite.id }, data: { uses: { increment: 1 } } });
    await logActivity(invite.userId, "invite_used", `Alguien accedió con el código ${code} a "${invite.targetName}"`);
    const res = NextResponse.json({ ok: true });
    res.cookies.set(SESSION_COOKIE, session.token, sessionCookieOptions(24 * 3600));
    return res;
  }

  /* ---------- LOGOUT ---------- */
  if (action === "logout") {
    const token = req.cookies.get(SESSION_COOKIE)?.value;
    if (token) {
      const s = await db.session.findUnique({ where: { token } });
      if (s) await logActivity(s.userId, "logout", "Sesión cerrada");
      await db.session.updateMany({ where: { token }, data: { revoked: true } });
    }
    const res = NextResponse.json({ ok: true });
    res.cookies.set(SESSION_COOKIE, "", { ...sessionCookieOptions(0), maxAge: 0 });
    return res;
  }

  /* Las siguientes acciones requieren sesión AUTH completa */
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return Response.json({ error: "No autenticado" }, { status: 401 });
  const userId = auth.user.id;

  /* ---------- CONFIGURAR 2FA (paso 1: generar secreto) ---------- */
  if (action === "2fa-setup") {
    const secret = generateTotpSecret();
    await db.user.update({ where: { id: userId }, data: { twoFactorSecret: secret } });
    return Response.json({ secret, uri: otpauthUri(auth.user.email, secret) });
  }

  /* ---------- ACTIVAR 2FA (paso 2: verificar código) ---------- */
  if (action === "2fa-enable") {
    const user = await db.user.findUnique({ where: { id: userId } });
    const code = String(body.code ?? "").trim();
    if (!user?.twoFactorSecret) return Response.json({ error: "Primero genera el secreto" }, { status: 400 });
    if (!verifyTotp(user.twoFactorSecret, code)) return Response.json({ error: "Código incorrecto. Verifica tu app autenticadora." }, { status: 400 });
    await db.user.update({ where: { id: userId }, data: { twoFactorEnabled: true } });
    await logActivity(userId, "security_2fa", "Autenticación de dos factores activada");
    await notify(userId, "security", "2FA activada", "Tu cuenta ahora requiere un código de la app autenticadora al iniciar sesión.");
    return Response.json({ ok: true });
  }

  /* ---------- DESACTIVAR 2FA ---------- */
  if (action === "2fa-disable") {
    const password = String(body.password ?? "");
    const user = await db.user.findUnique({ where: { id: userId } });
    if (!user || !verifyPassword(password, user.passwordHash)) return Response.json({ error: "Contraseña incorrecta" }, { status: 403 });
    await db.user.update({ where: { id: userId }, data: { twoFactorEnabled: false, twoFactorSecret: "" } });
    await logActivity(userId, "security_2fa", "Autenticación de dos factores desactivada");
    return Response.json({ ok: true });
  }

  /* ---------- CAMBIAR CONTRASEÑA ---------- */
  if (action === "change-password") {
    const current = String(body.current ?? "");
    const next = String(body.next ?? "");
    if (next.length < 8) return Response.json({ error: "La nueva contraseña debe tener al menos 8 caracteres" }, { status: 400 });
    const user = await db.user.findUnique({ where: { id: userId } });
    if (!user || !verifyPassword(current, user.passwordHash)) return Response.json({ error: "La contraseña actual no es correcta" }, { status: 403 });
    await db.user.update({ where: { id: userId }, data: { passwordHash: hashPassword(next) } });
    await logActivity(userId, "password_change", "Contraseña de la cuenta actualizada");
    await notify(userId, "security", "Contraseña actualizada", "La contraseña de tu cuenta cambió correctamente.");
    return Response.json({ ok: true });
  }

  /* ---------- GENERAR FRASE DE RECUPERACIÓN (12 palabras) ---------- */
  if (action === "generate-recovery") {
    const words = ["acero", "bahia", "cobre", "delta", "eco", "faro", "gema", "hilo", "isla", "jade", "kilo", "luna", "mar", "nido", "oso", "pino", "queso", "rana", "sal", "tango", "uva", "vela", "yema", "zorro"];
    const phrase: string[] = [];
    const seen = new Set<number>();
    while (seen.size < 12) {
      const i = Math.floor(Math.random() * words.length);
      if (!seen.has(i)) { seen.add(i); phrase.push(words[i]); }
    }
    await db.user.update({ where: { id: userId }, data: { recoveryPhrase: phrase.join(" ") } });
    return Response.json({ phrase: phrase.join(" ") });
  }

  return Response.json({ error: "Acción desconocida" }, { status: 400 });
}
