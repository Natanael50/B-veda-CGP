import { createHash, createHmac, randomBytes, randomInt, scryptSync, timingSafeEqual } from "crypto";
import { db } from "@/lib/db";
import { NextRequest } from "next/server";

export const SESSION_COOKIE = "aegis_session";
export const SESSION_DAYS = 14;
export const MAX_FAILED_ATTEMPTS = 5;
export const LOCK_MINUTES = 10;

/* ---------- Password hashing (scrypt) ---------- */
export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  try {
    const [algo, salt, hash] = stored.split("$");
    if (algo !== "scrypt" || !salt || !hash) return false;
    const candidate = scryptSync(password, salt, 64);
    const expected = Buffer.from(hash, "hex");
    if (candidate.length !== expected.length) return false;
    return timingSafeEqual(candidate, expected);
  } catch {
    return false;
  }
}

export function hashPin(pin: string): string {
  return createHash("sha256").update(`aegis-pin:${pin}`).digest("hex");
}

/* ---------- Secure tokens / codes ---------- */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // sin caracteres ambiguos
export function generateInviteCode(): string {
  const block = (n: number) => {
    let out = "";
    for (let i = 0; i < n; i++) out += CODE_ALPHABET[randomInt(0, CODE_ALPHABET.length)];
    return out;
  };
  return `AEGIS-${block(4)}-${block(4)}`;
}

/* ---------- TOTP (RFC 6238, HMAC-SHA1, 6 dígitos, 30s) ---------- */
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function generateTotpSecret(length = 20): string {
  const buf = randomBytes(length);
  let out = "";
  let bits = 0;
  let value = 0;
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(input: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of input.toUpperCase().replace(/=+$/, "")) {
    const idx = BASE32.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function totpCode(secret: string, timeStepOffset = 0): string {
  const counter = Math.floor(Date.now() / 30000) + timeStepOffset;
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 2 ** 32), 0);
  buf.writeUInt32BE(counter % 2 ** 32, 4);
  const hmac = createHmac("sha1", base32Decode(secret)).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  const bin =
    ((hmac[offset] & 0x7f) << 24) |
    (hmac[offset + 1] << 16) |
    (hmac[offset + 2] << 8) |
    hmac[offset + 3];
  return String(bin % 1_000_000).padStart(6, "0");
}

export function verifyTotp(secret: string, code: string): boolean {
  const clean = (code || "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(clean)) return false;
  for (const drift of [-1, 0, 1]) {
    if (totpCode(secret, drift) === clean) return true;
  }
  return false;
}

export function otpauthUri(email: string, secret: string): string {
  return `otpauth://totp/AEGIS%20VAULT:${encodeURIComponent(email)}?secret=${secret}&issuer=AEGIS%20VAULT&algorithm=SHA1&digits=6&period=30`;
}

/* ---------- Sessions ---------- */
function parseDevice(ua: string): string {
  if (/iphone|ipad/i.test(ua)) return "iOS";
  if (/android/i.test(ua)) return "Android";
  if (/mac os/i.test(ua)) return "macOS";
  if (/windows/i.test(ua)) return "Windows";
  if (/linux/i.test(ua)) return "Linux";
  return "Dispositivo";
}
function parseBrowser(ua: string): string {
  if (/edg/i.test(ua)) return "Edge";
  if (/chrome/i.test(ua)) return "Chrome";
  if (/safari/i.test(ua)) return "Safari";
  if (/firefox/i.test(ua)) return "Firefox";
  return "Navegador";
}

export async function createSession(userId: string, ua: string, kind = "AUTH", inviteId: string | null = null) {
  const token = randomToken();
  const session = await db.session.create({
    data: {
      token,
      userId,
      kind,
      inviteId,
      userAgent: ua.slice(0, 200),
      device: `${parseBrowser(ua)} en ${parseDevice(ua)}`,
      expiresAt: new Date(Date.now() + SESSION_DAYS * 24 * 3600 * 1000),
    },
  });
  return session;
}

export function sessionCookieOptions(maxAgeSeconds: number) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: maxAgeSeconds,
  };
}

export type AuthContext = {
  user: {
    id: string;
    email: string;
    name: string;
    avatarColor: string;
    plan: string;
    storageLimit: number;
    themePalette: string;
    themeMode: string;
    themeAccent: string;
    density: string;
    fontSize: string;
    animations: boolean;
    language: string;
    twoFactorEnabled: boolean;
  };
  session: {
    id: string;
    kind: string;
    inviteId: string | null;
    device: string;
  };
  invite: null | {
    id: string;
    code: string;
    permission: string;
    targetType: string;
    targetId: string;
    targetName: string;
    expiresAt: string;
  };
};

export async function getAuth(req: NextRequest): Promise<AuthContext | null> {
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const session = await db.session.findUnique({
    where: { token },
    include: { user: true, invite: true },
  });
  if (!session || session.revoked || session.expiresAt < new Date()) return null;
  // Refresh lastSeen (best-effort)
  await db.session.update({ where: { id: session.id }, data: { lastSeen: new Date() } }).catch(() => {});
  const u = session.user;
  return {
    user: {
      id: u.id,
      email: u.email,
      name: u.name,
      avatarColor: u.avatarColor,
      plan: u.plan,
      storageLimit: u.storageLimitMb * 1024 * 1024,
      themePalette: u.themePalette,
      themeMode: u.themeMode,
      themeAccent: u.themeAccent,
      density: u.density,
      fontSize: u.fontSize,
      animations: u.animations,
      language: u.language,
      twoFactorEnabled: u.twoFactorEnabled,
    },
    session: {
      id: session.id,
      kind: session.kind,
      inviteId: session.inviteId,
      device: session.device,
    },
    invite: session.invite
      ? {
          id: session.invite.id,
          code: session.invite.code,
          permission: session.invite.permission,
          targetType: session.invite.targetType,
          targetId: session.invite.targetId,
          targetName: session.invite.targetName,
          expiresAt: session.invite.expiresAt.toISOString(),
        }
      : null,
  };
}

export function unauthorized() {
  return Response.json({ error: "No autenticado" }, { status: 401 });
}

export function forbidden(msg = "Sin permiso") {
  return Response.json({ error: msg }, { status: 403 });
}

/* ---------- Helper: log activity + notification ---------- */
export async function logActivity(userId: string, type: string, detail: string, meta: Record<string, unknown> = {}) {
  await db.activity.create({ data: { userId, type, detail, meta: JSON.stringify(meta) } });
}

export async function notify(userId: string, type: string, title: string, body = "") {
  await db.notification.create({ data: { userId, type, title, body } });
}

/* ---------- Data helpers ---------- */
export async function storageUsed(userId: string): Promise<number> {
  const agg = await db.fileItem.aggregate({
    where: { userId, deletedAt: null },
    _sum: { size: true },
  });
  return agg._sum.size ?? 0;
}

export function sha256Hex(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}
