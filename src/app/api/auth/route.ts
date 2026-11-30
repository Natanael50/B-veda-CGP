import { NextRequest, NextResponse } from "next/server";
import { randomInt } from "node:crypto";
import { db } from "@/lib/db";
import {
  SESSION_COOKIE, MAX_FAILED_ATTEMPTS, LOCK_MINUTES,
  hashPassword, verifyPassword, createSession, sessionCookieOptions, digestSessionToken,
  getAuth, logActivity, notify, generateTotpSecret, verifyTotp, otpauthUri,
} from "@/lib/auth";
import { failedAttemptIncrementData, shouldLockAfterAttempts } from "@/lib/auth-security";
import { consumeMfaRecoveryCode, generateMfaRecoveryCode, MFA_RECOVERY_CODE_COUNT } from "@/lib/mfa-recovery-codes";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function recordFailedAttempt(userId: string, method: "password" | "totp"): Promise<boolean> {
  const now = new Date();
  const incremented = await db.user.updateMany({
    where: { id: userId, OR: [{ lockedUntil: null }, { lockedUntil: { lte: now } }] },
    data: failedAttemptIncrementData(),
  });
  if (!incremented.count) return true;

  const current = await db.user.findUnique({ where: { id: userId }, select: { failedAttempts: true, lockedUntil: true } });
  if (!current) return false;
  if (current.lockedUntil && current.lockedUntil > now) return true;
  if (!shouldLockAfterAttempts(current.failedAttempts, MAX_FAILED_ATTEMPTS)) return false;

  const lockedUntil = new Date(Date.now() + LOCK_MINUTES * 60000);
  const locked = await db.user.updateMany({
    where: {
      id: userId,
      failedAttempts: { gte: MAX_FAILED_ATTEMPTS },
      OR: [{ lockedUntil: null }, { lockedUntil: { lte: now } }],
    },
    data: { failedAttempts: 0, lockedUntil },
  });
  if (locked.count) {
    const description = method === "totp" ? "de verificación" : "de inicio de sesión";
    await Promise.allSettled([
      notify(userId, "security", "Cuenta bloqueada temporalmente", `Se detectaron ${MAX_FAILED_ATTEMPTS} intentos fallidos ${description}. La cuenta se bloqueó ${LOCK_MINUTES} minutos.`),
      logActivity(userId, "security_2fa", `Cuenta bloqueada temporalmente por intentos fallidos ${description}`),
    ]);
    return true;
  }

  const latest = await db.user.findUnique({ where: { id: userId }, select: { lockedUntil: true } });
  return Boolean(latest?.lockedUntil && latest.lockedUntil > new Date());
}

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
      const lock = await recordFailedAttempt(user.id, "password");
      return Response.json({ error: lock ? "Demasiados intentos fallidos. Cuenta bloqueada temporalmente." : "Correo o contraseña incorrectos" }, { status: lock ? 423 : 401 });
    }
    if (user.twoFactorEnabled && user.twoFactorSecret) {
      const totp = String(body.totp ?? "").trim();
      const recoveryCode = String(body.recoveryCode ?? "").trim();
      if (!totp && !recoveryCode) return Response.json({ error: "required_2fa" }, { status: 401 });
      const validFactor = Boolean(totp) !== Boolean(recoveryCode)
        ? (totp ? verifyTotp(user.twoFactorSecret, totp) : await consumeMfaRecoveryCode(user.id, recoveryCode))
        : false;
      if (!validFactor) {
        const lock = await recordFailedAttempt(user.id, "totp");
        return Response.json({ error: lock ? "Demasiados intentos fallidos. Cuenta bloqueada temporalmente." : "Código de verificación incorrecto o ya utilizado" }, { status: lock ? 423 : 401 });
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
    await logActivity(invite.userId, "invite_used", `Un invitado accedió a "${invite.targetName}"`);
    const res = NextResponse.json({ ok: true });
    const cookieAge = Math.max(1, Math.floor((session.expiresAt.getTime() - Date.now()) / 1000));
    res.cookies.set(SESSION_COOKIE, session.token, sessionCookieOptions(cookieAge));
    return res;
  }

  /* ---------- LOGOUT ---------- */
  if (action === "logout") {
    const token = req.cookies.get(SESSION_COOKIE)?.value;
    if (token) {
      const selector = { OR: [{ token: digestSessionToken(token) }, { token }] };
      const s = await db.session.findFirst({ where: selector });
      if (s) await logActivity(s.userId, "logout", "Sesión cerrada");
      await db.session.updateMany({ where: selector, data: { revoked: true } });
    }
    const res = NextResponse.json({ ok: true });
    res.cookies.set(SESSION_COOKIE, "", { ...sessionCookieOptions(0), maxAge: 0 });
    return res;
  }

  /* Las siguientes acciones requieren sesión AUTH completa */
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return Response.json({ error: "No autenticado" }, { status: 401 });
  const userId = auth.user.id;

  /* ---------- GENERAR O REEMPLAZAR CÓDIGOS DE RECUPERACIÓN 2FA ---------- */
  if (action === "generate-mfa-recovery-codes") {
    const password = String(body.password ?? "");
    const totp = String(body.totp ?? "").trim();
    if (!password || !totp) return Response.json({ error: "Confirma tu contraseña y el código actual de tu app autenticadora" }, { status: 400 });

    const user = await db.user.findUnique({
      where: { id: userId },
      select: { passwordHash: true, twoFactorEnabled: true, twoFactorSecret: true, lockedUntil: true },
    });
    if (!user || !user.twoFactorEnabled || !user.twoFactorSecret) {
      return Response.json({ error: "Activa 2FA antes de generar códigos de recuperación" }, { status: 409 });
    }
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      return Response.json({ error: "Cuenta bloqueada temporalmente. Inténtalo más tarde." }, { status: 423 });
    }
    if (!verifyPassword(password, user.passwordHash)) {
      const lock = await recordFailedAttempt(userId, "password");
      return Response.json({ error: lock ? "Cuenta bloqueada temporalmente. Inténtalo más tarde." : "Reautenticación incorrecta" }, { status: lock ? 423 : 403 });
    }
    if (!verifyTotp(user.twoFactorSecret, totp)) {
      const lock = await recordFailedAttempt(userId, "totp");
      return Response.json({ error: lock ? "Cuenta bloqueada temporalmente. Inténtalo más tarde." : "Reautenticación incorrecta" }, { status: lock ? 423 : 403 });
    }

    const generated = Array.from({ length: MFA_RECOVERY_CODE_COUNT }, () => generateMfaRecoveryCode());
    await db.$transaction(async (tx) => {
      await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
      await tx.mfaRecoveryCode.createMany({
        data: generated.map(({ salt, codeHash }) => ({ userId, salt, codeHash })),
      });
      await tx.user.update({ where: { id: userId }, data: { failedAttempts: 0, lockedUntil: null } });
    });
    await logActivity(userId, "security_2fa", "Códigos de recuperación de 2FA generados o reemplazados");

    return Response.json(
      { codes: generated.map(({ code }) => code) },
      { headers: { "Cache-Control": "private, no-store", Pragma: "no-cache" } },
    );
  }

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
    await db.$transaction(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { twoFactorEnabled: false, twoFactorSecret: "" } });
      await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
    });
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
    const encryptedCredentials = await db.credential.count({ where: { userId, deletedAt: null } });
    if (encryptedCredentials > 0) {
      return Response.json({ error: "No se puede cambiar la contraseña mientras existan credenciales cifradas: primero se necesita migrar su clave de cifrado para evitar perder acceso a ellas.", code: "CREDENTIAL_REKEY_REQUIRED" }, { status: 409 });
    }
    await db.user.update({ where: { id: userId }, data: { passwordHash: hashPassword(next) } });
    await db.session.updateMany({ where: { userId, revoked: false, id: { not: auth.session.id } }, data: { revoked: true } });
    await logActivity(userId, "password_change", "Contraseña de la cuenta actualizada");
    await notify(userId, "security", "Contraseña actualizada", "La contraseña de tu cuenta cambió correctamente.");
    return Response.json({ ok: true });
  }

  /* ---------- GENERAR FRASE DE RECUPERACIÓN (12 palabras) ---------- */
  if (action === "generate-recovery") {
    const words = ["acero", "bahia", "cobre", "delta", "eco", "faro", "gema", "hilo", "isla", "jade", "kilo", "luna", "mar", "nido", "oso", "pino", "queso", "rana", "sal", "tango", "uva", "vela", "yema", "zorro"];
    const phrase: string[] = [];
    for (let i = 0; i < 12; i++) phrase.push(words[randomInt(words.length)]);
    await db.user.update({ where: { id: userId }, data: { recoveryPhrase: phrase.join(" ") } });
    return Response.json({ phrase: phrase.join(" ") });
  }

  return Response.json({ error: "Acción desconocida" }, { status: 400 });
}
