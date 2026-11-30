import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getAuth, unauthorized, logActivity, hashPin } from "@/lib/auth";
import { isValidPinFormat, verifyPinWithLockout } from "@/lib/pin-attempts";
import { getVaultScope, grantVaultAccess, hasVaultAccess, lockedVaultResponse, revokeVaultGrants } from "@/lib/vault-access";

function pinError(result: Awaited<ReturnType<typeof verifyPinWithLockout>>) {
  if (result.status === "locked") {
    return Response.json({ error: "pin_locked", message: "Demasiados intentos. Espera antes de volver a probar.", lockedUntil: result.lockedUntil.toISOString() }, { status: 423, headers: { "Cache-Control": "private, no-store" } });
  }
  if (result.status === "invalid") {
    return Response.json({ error: "pin_incorrect", message: "El PIN de la bóveda es incorrecto.", attemptsRemaining: result.attemptsRemaining }, { status: 423, headers: { "Cache-Control": "private, no-store" } });
  }
  return Response.json({ error: "pin_unavailable" }, { status: 409, headers: { "Cache-Control": "private, no-store" } });
}

/* Bóvedas: el PIN abre una concesión temporal ligada a la sesión autenticada. */
export async function GET(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const [scope, vaults, fileAgg, noteAgg] = await Promise.all([
    getVaultScope(userId, auth.session.id),
    db.vault.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
    db.fileItem.groupBy({ by: ["vaultId"], where: { userId, deletedAt: null }, _count: { _all: true }, _sum: { size: true } }),
    db.note.groupBy({ by: ["vaultId"], where: { userId, deletedAt: null }, _count: { _all: true } }),
  ]);
  const result = vaults.map((v) => {
    const locked = Boolean(v.pinHash) && scope.lockedVaultIds.includes(v.id);
    const f = fileAgg.find((x) => x.vaultId === v.id);
    const n = noteAgg.find((x) => x.vaultId === v.id);
    return {
      id: v.id,
      userId: v.userId,
      name: v.name,
      description: v.description,
      icon: v.icon,
      color: v.color,
      createdAt: v.createdAt,
      updatedAt: v.updatedAt,
      hasPin: Boolean(v.pinHash),
      locked,
      fileCount: locked ? 0 : (f?._count._all ?? 0),
      usedBytes: locked ? 0 : (f?._sum.size ?? 0),
      noteCount: locked ? 0 : (n?._count._all ?? 0),
    };
  });
  return Response.json({ vaults: result }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));
  const name = String(body.name ?? "").trim().slice(0, 80);
  if (!name) return Response.json({ error: "Escribe un nombre para la bóveda" }, { status: 400 });
  if (body.pin !== undefined && body.pin !== null && body.pin !== "" && !isValidPinFormat(body.pin)) {
    return Response.json({ error: "El PIN debe tener entre 4 y 12 dígitos" }, { status: 400 });
  }
  const vault = await db.vault.create({
    data: {
      userId,
      name,
      description: String(body.description ?? "").slice(0, 200),
      icon: String(body.icon ?? "vault"),
      color: /^#[0-9A-Fa-f]{6}$/.test(body.color ?? "") ? body.color : "#315EFB",
      pinHash: typeof body.pin === "string" && body.pin ? hashPin(body.pin) : "",
    },
  });
  await logActivity(userId, "vault_create", `Creaste la bóveda "${name}"`);
  await db.notification.create({ data: { userId, type: "vault", title: "Nueva bóveda creada", body: `"${name}" está lista para guardar tus archivos.` } });
  return Response.json({ vault: { id: vault.id, name: vault.name, description: vault.description, icon: vault.icon, color: vault.color, createdAt: vault.createdAt, updatedAt: vault.updatedAt, hasPin: Boolean(vault.pinHash), locked: Boolean(vault.pinHash), fileCount: 0, usedBytes: 0, noteCount: 0 } });
}

export async function PATCH(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));
  const id = String(body.id ?? "");
  const vault = await db.vault.findFirst({ where: { id, userId } });
  if (!vault) return Response.json({ error: "Bóveda no encontrada" }, { status: 404 });

  if (body.action === "unlock") {
    if (!vault.pinHash) return Response.json({ ok: true, expiresAt: null });
    const pin = typeof body.pin === "string" ? body.pin : "";
    if (!isValidPinFormat(pin)) return Response.json({ error: "El PIN debe tener entre 4 y 12 dígitos" }, { status: 400 });
    const checked = await verifyPinWithLockout("vault", id, userId, pin);
    if (checked.status !== "ok") return pinError(checked);
    const expiresAt = await grantVaultAccess(id, auth.session.id);
    await logActivity(userId, "vault_unlock", `Desbloqueaste la bóveda "${vault.name}"`);
    return Response.json({ ok: true, expiresAt: expiresAt.toISOString() }, { headers: { "Cache-Control": "private, no-store" } });
  }

  if (vault.pinHash && !await hasVaultAccess(auth, id)) {
    const unlockPin = typeof body.unlockPin === "string" ? body.unlockPin : "";
    if (!isValidPinFormat(unlockPin)) return Response.json({ error: "Se requiere unlockPin válido para modificar una bóveda protegida" }, { status: 400 });
    const checked = await verifyPinWithLockout("vault", id, userId, unlockPin);
    if (checked.status !== "ok") return pinError(checked);
  }

  if (body.pin !== undefined && body.pin !== null && body.pin !== "" && !isValidPinFormat(body.pin)) {
    return Response.json({ error: "El PIN debe tener entre 4 y 12 dígitos" }, { status: 400 });
  }
  const data: Record<string, unknown> = {};
  if (typeof body.name === "string" && body.name.trim()) data.name = body.name.trim().slice(0, 80);
  if (typeof body.description === "string") data.description = body.description.slice(0, 200);
  if (typeof body.icon === "string") data.icon = body.icon;
  if (/^#[0-9A-Fa-f]{6}$/.test(body.color ?? "")) data.color = body.color;
  if (body.pin === null) {
    data.pinHash = "";
    data.pinFailedAttempts = 0;
    data.pinLockedUntil = null;
  } else if (typeof body.pin === "string" && body.pin) {
    data.pinHash = hashPin(body.pin);
    data.pinFailedAttempts = 0;
    data.pinLockedUntil = null;
  }

  const updated = await db.vault.update({ where: { id }, data });
  if (data.pinHash !== undefined) await revokeVaultGrants(id);
  await logActivity(userId, "vault_update", `Modificaste la bóveda "${updated.name}"`);
  return Response.json({ vault: { id: updated.id, name: updated.name, description: updated.description, icon: updated.icon, color: updated.color, createdAt: updated.createdAt, updatedAt: updated.updatedAt, hasPin: Boolean(updated.pinHash) } });
}

export async function DELETE(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));
  const id = String(body.id ?? "");
  const vault = await db.vault.findFirst({ where: { id, userId } });
  if (!vault) return Response.json({ error: "Bóveda no encontrada" }, { status: 404 });
  if (vault.pinHash && !await hasVaultAccess(auth, id)) {
    const pin = typeof body.pin === "string" ? body.pin : "";
    if (!isValidPinFormat(pin)) return Response.json({ error: "Se requiere el PIN de la bóveda para eliminarla" }, { status: 400 });
    const checked = await verifyPinWithLockout("vault", id, userId, pin);
    if (checked.status !== "ok") return pinError(checked);
  }
  await db.vault.delete({ where: { id } });
  await logActivity(userId, "vault_delete", `Eliminaste la bóveda "${vault.name}"`);
  return Response.json({ ok: true });
}
